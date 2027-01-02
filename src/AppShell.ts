import { confirmDialog, confirmOverwritingProject, noticeDialog } from "./chrome/dialog"
import { VnPath } from "./core/vnPath"
import { moveSaveData, saveToLocalStorage } from "./core/save"
import { BootedEditor, bootEditor } from "./editorBoot"
import { InTurn, OpenProject, ProjectPicker, RefusalNotice } from "./picker/ProjectPicker"
import { Navigation } from "./projectUrl"
import { availableBytes, megabytes } from "./storage/persistence"
import { ProjectLock, takeProjectLock } from "./storage/projectLock"
import { listProjects, projectFolder, projectSize, renameProject } from "./storage/projectStore"
import { recoverProjects } from "./storage/recoverProjects"

export interface AppElements {
  readonly pickerDiv: HTMLElement
  readonly sessionDiv: HTMLElement
  readonly vnDiv: HTMLDivElement
  readonly vnEditorDiv: HTMLDivElement
  readonly vnAssetPanelDiv: HTMLElement
  readonly vnLabelPanelDiv: HTMLElement
  readonly vnDivContainer?: HTMLElement
}

export interface AppShellOptions {
  // Called before the project's buffers are filled, so the host hears how its manifest fares.
  readonly onOpen: (booted: BootedEditor) => void
  readonly onClose: () => void
  // Required rather than defaulted: a browser suite that forgot it would change the test runner's own URL.
  readonly navigation: Navigation
  readonly demoFolder: string
}

export class AppShell {
  private session: BootedEditor | null = null
  private picker: ProjectPicker | null = null

  private navigation: Navigation

  private swaps: Promise<void> = Promise.resolve()

  constructor(private elements: AppElements, private options: AppShellOptions) {
    this.navigation = options.navigation
  }

  // Every view swap and every long job runs in its turn. Two overlapping swaps could hide a session before
  // its renderer has measured itself, and a half-done one cannot be dropped, since it holds a lock and a
  // storer. What is stored back must never reject, or every later swap would fail without running.
  private queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.swaps.then(work, work)
    this.swaps = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  public async start(): Promise<void> {
    this.navigation.onNavigate(() => {
      void this.goTo().catch((e) => {
        console.error("The navigation failed partway", e)
        void this.queue(() => this.fallBackToPicker())
      })
    })
    const directory = this.navigation.current()
    // A URL that opens a project skips the picker, which is what normally runs this.
    if (directory !== null) await recoverProjects()
    await this.goTo()
  }

  // Makes the view match the URL, on load and on back and forward. Never pushes: the URL has already moved.
  private goTo(): Promise<void> {
    return this.queue(() => this.navigateTo(this.navigation.current()))
  }

  // Reads the URL when its turn comes, not when the navigation fired: a burst of back and forward collapses,
  // and a rename that lands first wins over a Back queued behind it.
  private async navigateTo(directory: string | null): Promise<void> {
    if (this.session !== null && this.session.directory === directory) return
    await this.closeSession()
    if (directory === null) return await this.showPicker()

    const refusal = await this.openSession(directory)
    if (refusal === null) return
    await this.fallBackToPicker(refusal)
  }

  // Replaces the URL as well, because the URL always has to match the view.
  private fallBackToPicker(refusal: RefusalNotice | null = null): Promise<void> {
    this.navigation.replace(null)
    return this.showPicker(refusal)
  }

  private async showPicker(refusal: RefusalNotice | null = null): Promise<void> {
    this.show("picker")
    this.picker = new ProjectPicker(this.elements.pickerDiv, this.openProject, this.inTurn, {
      demoFolder: this.options.demoFolder,
      refusal,
    })
    await this.picker.render()
  }

  // Queued with the swaps, so an import cannot outlive the picker that started it. A job must not call
  // `openProject`, which would wait for a turn behind itself.
  public inTurn: InTurn = (job) => this.queue(job)

  public openProject: OpenProject = async (directory) => {
    const refusal = await this.queue(() => this.openSession(directory))
    if (refusal === null) this.navigation.push(directory)
    return refusal
  }

  private async openSession(directory: string): Promise<RefusalNotice | null> {
    this.reveal()

    const booted = await bootEditor(this.elements, directory)
    if (booted.kind === "refused") {
      this.show("picker")
      return { lead: booted.reason, detail: booted.advice }
    }

    this.picker?.stop()
    this.picker = null
    await this.take(booted)
    return null
  }

  private async take(booted: BootedEditor): Promise<void> {
    this.session = booted
    booted.editor.onManifestAdoptedCallbacks.push((manifest) => {
      if (manifest.id === booted.directory) return
      void this.queue(() => this.rename(booted, manifest.id)).catch((e) => {
        console.error("The rename failed partway", e)
        // Closed, not just forgotten: a dropped session keeps its lock, its page listeners and its renderer.
        void this.queue(async () => {
          await this.closeSession()
          await this.fallBackToPicker()
        })
      })
    })
    this.options.onOpen(booted)
    await booted.openProject()
  }

  public async backToProjects(): Promise<void> {
    const left = await this.queue(async () => {
      if (this.session === null) return false
      await this.closeSession()
      await this.showPicker()
      return true
    })
    if (left) this.navigation.push(null)
  }

  private async closeSession(): Promise<void> {
    const closing = this.session
    if (closing === null) return
    this.session = null
    this.options.onClose()
    await closing.close()
  }

  public getSession(): BootedEditor | null {
    return this.session
  }

  // For tests: resolves once every queued swap has finished.
  public settled(): Promise<void> {
    return this.swaps
  }

  // The project's directory follows the manifest's id. The order matters: flush the storer so the size walk
  // overlaps no write, take every refusal and the destination's lock, and only then close the old session, so
  // that a refusal strands nobody. Close before the copy, which would miss a live storer's next write.
  private async rename(session: BootedEditor, to: string): Promise<void> {
    const from = session.directory
    const revert = () => session.editor.revertManifestId(from)

    if (!(await confirmRename(from, to))) return await revert()

    await session.storing.flush()

    const room = await roomProblem(from)
    if (room !== null) {
      await refuseRename(room)
      return await revert()
    }

    const taken = (await listProjects()).some((project) => project.directory === to)
    if (taken && !(await confirmOverwritingProject(to, projectFolder(to), "renaming"))) return await revert()

    const lock = await takeProjectLock(to)
    if (lock === null) {
      await refuseRename(`"${to}" is open in another tab, so nothing was renamed.`)
      return await revert()
    }

    try {
      const manifestText = session.editor.getManifestText()
      const playhead = session.player.path
      // Closing flushes the buffers but not the player's save data, so that is written here for the move.
      saveToLocalStorage(from, session.player.getGlobalSaveData())

      this.session = null
      this.options.onClose()
      await session.close()

      await renameProject(from, to, manifestText)
      moveSaveData(from, to)
      await this.openRenamed(to, lock, playhead)
    } catch (e) {
      if (this.session?.lock !== lock) await lock.release()
      throw e
    }
  }

  private async openRenamed(directory: string, lock: ProjectLock, playhead: VnPath): Promise<void> {
    this.reveal()
    const booted = await bootEditor(this.elements, directory, lock)
    if (booted.kind === "refused") {
      await lock.release()
      await this.fallBackToPicker()
      return
    }
    await this.take(booted)
    // Replaced, not pushed: the project moved, the author did not.
    this.navigation.replace(directory)

    booted.player.restorePath(playhead)
    booted.renderer.render(false)
  }

  // Must run before the renderer is built: the sub-renderers measure the root in their constructors, and in a
  // hidden subtree it measures zero, which gives a blank stage and no error.
  private reveal(): void {
    this.show("session")
  }

  private show(view: "picker" | "session"): void {
    this.elements.pickerDiv.hidden = view !== "picker"
    this.elements.sessionDiv.hidden = view !== "session"
  }
}

const confirmRename = (from: string, to: string): Promise<boolean> =>
  confirmDialog(
    "Rename this project?",
    [
      `Its folder moves from ${projectFolder(from)} to ${projectFolder(
        to
      )}, and everything in it goes along - the script, the manifest, every asset, and your saves.`,
      `Anyone already playing a build published under "${from}" will not find their saves after you republish.`,
    ],
    "Rename",
    false
  )

const roomProblem = async (directory: string): Promise<string | null> => {
  const available = await availableBytes()
  if (available === null) return null

  const size = await projectSize(directory)
  if (available >= size * 2) return null
  return `This project is ${megabytes(size)} and there is ${megabytes(
    available
  )} free. A rename copies it before removing the original, so it needs about ${megabytes(
    size * 2
  )}. Nothing has been changed.`
}

const refuseRename = (reason: string): Promise<boolean> => noticeDialog("The project was not renamed", [reason])
