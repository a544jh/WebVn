import { confirmDestroyingProject, confirmOverwritingProject } from "../chrome/dialog"
import { downloadBlob } from "../chrome/download"
import { icon, IconName } from "../chrome/icons"
import { deleteSaveData } from "../core/save"
import { ArchiveRefusal, exportProject, importArchive } from "../storage/archive"
import { isPersisted } from "../storage/persistence"
import { takeProjectLock } from "../storage/projectLock"
import {
  deleteProject,
  EditorState,
  forgetProject,
  listProjects,
  mintProject,
  projectFolder,
  ProjectSummary,
  readEditorState,
  readSummary,
} from "../storage/projectStore"
import { recoverProjects } from "../storage/recoverProjects"
import { importFromUrl } from "../storage/urlImport"
import { askForNewProject } from "./newProjectDialog"
import { askForPublishedFolder } from "./urlImportDialog"
import "../chrome/chrome.css"
import "./picker.css"

// The page shown before any project is open. Every render walks projects/ afresh: there is no index.

// Resolves with why the project would not open, or null when it did, in which case this picker has
// already been stopped.
export type OpenProject = (directory: string) => Promise<RefusalNotice | null>

// The host's queue, for the jobs that hold a project lock while they write. A job must never call
// `openProject`, which queues as well: waiting for a turn from inside a turn never ends.
export type InTurn = <T>(job: () => Promise<T>) => Promise<T>

export interface PickerOptions {
  readonly demoFolder: string
  readonly refusal?: RefusalNotice | null
}

type Tone = "refusal" | "result"

interface Announcement extends RefusalNotice {
  readonly tone: Tone
}

interface Working {
  readonly control: string
  readonly saying: string
}

interface ListedProject extends ProjectSummary {
  readonly openedAt: Date | undefined
  readonly createdAt: Date | undefined
  readonly exportedAt: Date | undefined
}

export class ProjectPicker {
  // The drag listeners are on the host's element, which outlives this picker, so `stop()` has to take
  // them off.
  private listeners = new AbortController()

  private dropping = false

  // Bumped by every render and by `stop()`, so that a store walk resolving late paints nothing.
  private generation = 0

  private stopped = false

  constructor(
    private root: HTMLElement,
    private openProject: OpenProject,
    private inTurn: InTurn,
    options: PickerOptions
  ) {
    this.demoFolder = options.demoFolder
    const refusal = options.refusal ?? null
    this.announcement = refusal === null ? null : { ...refusal, tone: "refusal" }
    this.watchForDrops()
  }

  private demoFolder: string

  private announcement: Announcement | null

  // Every draw reads this, because a state set on a button would be lost to the next render.
  private working: Working | null = null

  private refuse(lead: string, detail: string): void {
    this.announcement = { lead, detail, tone: "refusal" }
  }

  private report(lead: string, detail: string): void {
    this.announcement = { lead, detail, tone: "result" }
  }

  public async render(): Promise<void> {
    if (this.stopped) return
    const generation = ++this.generation

    // Before the walk, so that the list never shows a row the recovery sweep is about to remove.
    await recoverProjects()

    const [projects, editorState, persisted] = await Promise.all([listProjects(), readEditorState(), isPersisted()])
    if (generation !== this.generation) return

    this.root.replaceChildren(this.draw(order(projects, editorState), persisted))
  }

  public stop(): void {
    this.stopped = true
    this.generation++
    this.listeners.abort()
    this.root.replaceChildren()
  }

  private draw(projects: ListedProject[], persisted: boolean): HTMLElement {
    const page = document.createElement("div")
    page.classList.add("vn-picker")

    page.appendChild(header())

    const panel = document.createElement("div")
    panel.classList.add("vn-picker-panel")
    panel.classList.toggle("vn-picker-dropping", this.dropping)
    panel.appendChild(this.drawPanelBar())
    if (this.announcement !== null) panel.appendChild(banner(this.announcement))
    panel.appendChild(this.drawList(projects))
    page.appendChild(panel)

    page.appendChild(storageLine(persisted))
    this.markWorking(page)
    return page
  }

  private markWorking(page: HTMLElement): void {
    const working = this.working
    if (working === null) return
    for (const control of page.querySelectorAll("button")) (control as HTMLButtonElement).disabled = true

    const shown = page.querySelector<HTMLButtonElement>(working.control)
    if (shown === null) return
    shown.title = working.saying
    if (shown.classList.contains("vn-picker-action")) shown.replaceChildren(document.createTextNode(working.saying))
  }

  private async work<T>(control: string, saying: string, job: () => Promise<T>): Promise<T | null> {
    if (this.working !== null) return null
    this.working = { control, saying }
    await this.render()
    try {
      return await this.inTurn(job)
    } finally {
      this.working = null
      await this.render()
    }
  }

  private drawPanelBar(): HTMLElement {
    const bar = document.createElement("div")
    bar.classList.add("vn-picker-bar")

    const caption = document.createElement("span")
    caption.classList.add("vn-picker-caption")
    caption.textContent = "Projects"
    bar.appendChild(caption)

    bar.appendChild(this.action("vn-picker-demo", null, "Add demo project", () => void this.addDemo()))
    bar.appendChild(this.action("vn-picker-import-url", "link", "Import from URL", () => void this.importUrl()))
    this.drawImport(bar)
    bar.appendChild(this.action("vn-picker-new", "plus", "New project", () => void this.create()))
    return bar
  }

  // The input is the button's sibling: as its child, its click would bubble back to the button's handler
  // and click the input again, without end.
  private drawImport(bar: HTMLElement): void {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = ".zip"
    input.classList.add("vn-picker-file")
    input.hidden = true
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0]
        if (file !== undefined) void this.importFile(file)
      },
      { signal: this.listeners.signal }
    )

    bar.appendChild(input)
    bar.appendChild(this.action("vn-picker-import", "download", "Import ZIP", () => input.click()))
  }

  private drawList(projects: ListedProject[]): HTMLElement {
    const list = document.createElement("ul")
    list.classList.add("vn-picker-projects")
    list.appendChild(dropInvitation())
    if (projects.length === 0) {
      list.appendChild(emptyLibrary())
      return list
    }
    for (const project of projects) list.appendChild(this.drawRow(project))
    return list
  }

  private drawRow(project: ListedProject): HTMLElement {
    const row = document.createElement("li")
    row.classList.add("vn-picker-project")

    const open = document.createElement("button")
    open.type = "button"
    open.classList.add("vn-picker-open")
    open.dataset.vnProject = project.directory

    const name = document.createElement("span")
    name.classList.add("vn-picker-title")
    name.textContent = project.title ?? project.directory
    if (project.title === null) name.classList.add("vn-picker-identifier")
    open.appendChild(name)

    if (project.id !== null) {
      const id = document.createElement("span")
      id.classList.add("vn-picker-id")
      id.textContent = project.id
      open.appendChild(id)
    }

    if (project.title === null) {
      const problem = document.createElement("span")
      problem.classList.add("vn-picker-unparsed")
      problem.textContent = project.unreadable
        ? "manifest.yaml could not be read - reload the page to try again"
        : "manifest.yaml does not parse - opens anyway, and cannot be exported until it does"
      open.appendChild(problem)
    }

    const meta = document.createElement("span")
    meta.classList.add("vn-picker-opened")
    meta.textContent = metaLine(project)
    open.appendChild(meta)

    open.addEventListener("click", () => void this.choose(project.directory), { signal: this.listeners.signal })
    row.appendChild(open)

    const controls = document.createElement("div")
    controls.classList.add("vn-picker-controls")
    controls.appendChild(this.drawExport(project))
    controls.appendChild(this.drawDelete(project))
    row.appendChild(controls)

    return row
  }

  private drawExport(project: ListedProject): HTMLButtonElement {
    const button = this.control(project, "upload", `Export ${project.title ?? project.directory}`)
    button.classList.add("vn-picker-export")
    button.disabled = project.id === null
    const problem = project.unreadable ? "could not be read" : "does not parse"
    button.title = button.disabled
      ? `manifest.yaml ${problem}, so there is no id to name an archive after`
      : "Export this project as a .webvn.zip"
    button.addEventListener("click", () => void this.exportRow(project), { signal: this.listeners.signal })
    return button
  }

  private drawDelete(project: ListedProject): HTMLButtonElement {
    const button = this.control(project, "trash-2", `Delete ${project.title ?? project.directory}`)
    button.classList.add("vn-picker-delete")
    button.title = "Delete this project"
    button.addEventListener("click", () => void this.remove(project), { signal: this.listeners.signal })
    return button
  }

  private control(project: ListedProject, name: IconName, label: string): HTMLButtonElement {
    const button = document.createElement("button")
    button.type = "button"
    button.classList.add("vn-picker-control")
    button.dataset.vnProject = project.directory
    button.setAttribute("aria-label", label)
    button.appendChild(icon(name, 15))
    return button
  }

  private action(className: string, name: IconName | null, label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button")
    button.type = "button"
    button.classList.add("vn-picker-action", className)
    if (name !== null) button.appendChild(icon(name, 14))
    button.appendChild(document.createTextNode(label))
    button.addEventListener("click", onClick, { signal: this.listeners.signal })
    return button
  }

  private async choose(directory: string): Promise<void> {
    const refusal = await this.openProject(directory)
    if (refusal === null) return
    this.announcement = { ...refusal, tone: "refusal" }
    await this.render()
  }

  private addDemo(): Promise<unknown> {
    return this.work(".vn-picker-demo", "Adding\u2026", async () => {
      const result = await importFromUrl(this.demoFolder).catch(broke("imported", TIDIED))
      if (result.kind === "taken") {
        this.refuse(
          `The demo was not added: ${result.title} is already in your library, under ${result.directory}.`,
          "To add it, delete or rename the existing project."
        )
      } else if (result.kind === "refused") this.refuse(`The demo was not added: ${result.problem}.`, result.advice)
      else if (result.kind === "imported") this.report("The demo was added.", `"${result.title}" is in your library.`)
      else this.announcement = null
    })
  }

  private async create(): Promise<void> {
    // Asked again inside the job below: another tab may take the id while the dialog is up, and
    // `createProject` writes into an existing directory without asking.
    const taken = async (): Promise<Set<string>> => new Set((await listProjects()).map((p) => p.directory))
    const before = await taken()

    const asked = await askForNewProject((id) => before.has(id))
    if (asked === null) return

    const chosen = await this.work(".vn-picker-new", "Creating\u2026", async () => {
      if ((await taken()).has(asked.id)) {
        this.refuse(`"${asked.id}" already names a project.`, "Nothing was created.")
        return null
      }
      await mintProject(asked.id, asked.title)
      return asked
    })
    if (chosen === null || chosen === undefined) return

    const refusal = await this.openProject(chosen.id)
    if (refusal === null) return
    this.announcement = { ...refusal, detail: `"${chosen.id}" was created, but not opened.`, tone: "refusal" }
    await this.render()
  }

  private async remove(project: ListedProject): Promise<void> {
    const name = project.title ?? project.directory
    const confirmed = await confirmDestroyingProject(
      `Delete "${name}"?`,
      `This removes ${projectFolder(
        project.directory
      )} and everything in it - the script, the manifest and every asset.`,
      "Delete"
    )
    if (!confirmed) return

    await this.work(
      `.vn-picker-delete[data-vn-project="${cssValue(project.directory)}"]`,
      "Deleting\u2026",
      async () => {
        const lock = await takeProjectLock(project.directory)
        if (lock === null) return this.refuse(`${name} is open in another tab.`, "It was not deleted.")
        try {
          this.announcement = null
          // Read now, because the row may have been drawn while the manifest could not be. Without an id the
          // saves are under the directory, which is what the editor opens such a project as.
          const { id } = await readSummary(project.directory)
          await deleteProject(project.directory)
          // An id can be reused, and the next project to claim it would inherit whatever is left behind here.
          await forgetProject(project.directory)
          deleteSaveData(id ?? project.id ?? project.directory)
        } finally {
          await lock.release()
        }
      }
    )
  }

  private async importFile(file: File): Promise<void> {
    await this.work(".vn-picker-import", `Importing ${file.name}\u2026`, () => this.readArchive(file))
  }

  private async readArchive(file: File): Promise<void> {
    const result = await importArchive(file, {
      confirmOverwrite: (plan) =>
        confirmOverwritingProject(
          plan.id,
          projectFolder(plan.id),
          "importing",
          "The archive you are importing is untouched, and can be imported again.",
          "To keep both, cancel, rename the project you have, and import again."
        ),
    }).catch(broke("imported", TIDIED))

    if (result.kind === "refused") this.refuse(`${file.name} was not imported: ${result.problem}.`, result.advice)
    else if (result.kind === "imported") {
      this.report(
        `${file.name} was imported.`,
        result.overwrote
          ? `"${result.title}" replaced what was filed under ${projectFolder(result.directory)}.`
          : `"${result.title}" is in your library.`
      )
    } else this.announcement = null
  }

  private async importUrl(): Promise<void> {
    const folder = await askForPublishedFolder()
    if (folder === null) return
    const host = new URL(folder).host
    await this.work(".vn-picker-import-url", `Importing from ${host}\u2026`, () => this.readFolder(folder, host))
  }

  private async readFolder(folder: string, host: string): Promise<void> {
    const result = await importFromUrl(folder).catch(broke("imported", TIDIED))

    if (result.kind === "refused") this.refuse(`${host} was not imported: ${result.problem}.`, result.advice)
    else if (result.kind === "taken") {
      this.refuse(
        `${host} was not imported: "${result.title}" is already in your library, under ${result.directory}.`,
        "To import it, delete or rename the existing project."
      )
    } else if (result.kind === "imported") this.report(`${host} was imported.`, `"${result.title}" is in your library.`)
    else this.announcement = null
  }

  private async exportRow(project: ListedProject): Promise<void> {
    const name = project.title ?? project.directory
    const selector = `.vn-picker-export[data-vn-project="${cssValue(project.directory)}"]`

    await this.work(selector, "Exporting\u2026", async () => {
      const lock = await takeProjectLock(project.directory)
      if (lock === null) return this.refuse(`${name} is open in another tab.`, "It was not exported. Close it there.")
      try {
        const result = await exportProject(project.directory).catch(
          broke("exported", "See the console for what went wrong.")
        )
        if (result.kind === "refused") {
          this.refuse(`${name} was not exported: ${result.problem}.`, result.advice)
        } else {
          this.report(`${name} was exported.`, `Your browser is saving ${result.filename}.`)
          downloadBlob(result.blob, result.filename)
        }
      } finally {
        await lock.release()
      }
    })
  }

  private watchForDrops(): void {
    const { signal } = this.listeners
    // Counted rather than flagged, because dragleave also fires when the pointer crosses into a child.
    let depth = 0
    const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes("Files") ?? false

    this.root.addEventListener(
      "dragenter",
      (event) => {
        if (!carriesFiles(event)) return
        depth += 1
        this.setDropping(true)
      },
      { signal }
    )
    this.root.addEventListener(
      "dragover",
      (event) => {
        if (!carriesFiles(event)) return
        event.preventDefault()
        if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "copy"
      },
      { signal }
    )
    this.root.addEventListener(
      "dragleave",
      (event) => {
        if (!carriesFiles(event)) return
        depth = Math.max(0, depth - 1)
        if (depth === 0) this.setDropping(false)
      },
      { signal }
    )
    this.root.addEventListener(
      "drop",
      (event) => {
        if (!carriesFiles(event)) return
        event.preventDefault()
        depth = 0
        this.setDropping(false)
        void this.dropped([...(event.dataTransfer?.files ?? [])])
      },
      { signal }
    )
  }

  private setDropping(dropping: boolean): void {
    if (this.working !== null) return
    this.dropping = dropping
    this.root.querySelector(".vn-picker-panel")?.classList.toggle("vn-picker-dropping", dropping)
  }

  private async dropped(files: File[]): Promise<void> {
    if (files.length === 0) return
    if (files.length > 1) {
      this.refuse(`${files.length} files were dropped.`, "Import takes one archive at a time. Nothing was written.")
      await this.render()
      return
    }
    await this.importFile(files[0])
  }
}

const TIDIED = "Whatever was written is not a project, and the library tidies it away."

const broke =
  (verb: string, advice: string) =>
  (e: unknown): ArchiveRefusal => {
    console.error(`The project could not be ${verb}`, e)
    return { kind: "refused", problem: "could not be read to the end", advice }
  }

const cssValue = (value: string): string => (typeof CSS?.escape === "function" ? CSS.escape(value) : value)

const header = (): HTMLElement => {
  const elem = document.createElement("div")
  elem.classList.add("vn-picker-header")

  const name = document.createElement("span")
  name.classList.add("vn-picker-app")
  name.textContent = "WebVn"
  elem.appendChild(name)

  const what = document.createElement("span")
  what.classList.add("vn-picker-subtitle")
  what.textContent = "pick a project to open"
  elem.appendChild(what)
  return elem
}

// By creation, oldest first, so that no row ever moves. A project with no recorded date predates the
// record and sorts first. None is filled in here, because two tabs can list at once and would race.
const order = (projects: ProjectSummary[], state: EditorState): ListedProject[] =>
  projects
    .map((project) => ({
      ...project,
      openedAt: parseDate(state.lastOpened?.[project.directory]),
      createdAt: parseDate(state.created?.[project.directory]),
      exportedAt: parseDate(state.exported?.[project.directory]),
    }))
    .sort((a, b) => {
      if (a.createdAt !== undefined && b.createdAt !== undefined) return a.createdAt.getTime() - b.createdAt.getTime()
      if (a.createdAt !== undefined) return 1
      if (b.createdAt !== undefined) return -1
      return a.directory.localeCompare(b.directory)
    })

const parseDate = (at: string | undefined): Date | undefined => {
  if (at === undefined) return undefined
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? undefined : date
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const metaLine = (project: ListedProject): string =>
  project.id === null
    ? openedLabel(project.openedAt)
    : `${openedLabel(project.openedAt)} \u00b7 ${exportedLabel(project.exportedAt)}`

const agoLabel = (verb: string, at: Date): string => {
  const elapsed = Date.now() - at.getTime()
  if (elapsed < MINUTE) return `${verb} just now`

  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })
  if (elapsed < HOUR) return `${verb} ${relative.format(-Math.round(elapsed / MINUTE), "minute")}`
  if (elapsed < DAY) return `${verb} ${relative.format(-Math.round(elapsed / HOUR), "hour")}`
  return `${verb} ${relative.format(-Math.round(elapsed / DAY), "day")}`
}

const openedLabel = (at: Date | undefined): string => (at === undefined ? "not opened yet" : agoLabel("opened", at))

const exportedLabel = (at: Date | undefined): string => (at === undefined ? "never exported" : agoLabel("exported", at))

export interface RefusalNotice {
  readonly lead: string
  readonly detail: string
}

const banner = (announcement: Announcement): HTMLElement => {
  const elem = document.createElement("p")
  elem.classList.add("vn-picker-banner")
  elem.classList.add(announcement.tone === "refusal" ? "vn-picker-refusal" : "vn-picker-result")
  elem.setAttribute("role", "status")

  const lead = document.createElement("span")
  lead.classList.add("vn-picker-banner-lead")
  lead.textContent = announcement.lead
  elem.append(lead, ` ${announcement.detail}`)
  return elem
}

const dropInvitation = (): HTMLElement => {
  const elem = document.createElement("li")
  elem.classList.add("vn-picker-drop")

  const arrow = document.createElement("span")
  arrow.classList.add("vn-picker-drop-icon")
  arrow.appendChild(icon("download", 22))
  elem.appendChild(arrow)

  const lead = document.createElement("span")
  lead.classList.add("vn-picker-drop-lead")
  const extension = document.createElement("span")
  extension.classList.add("vn-picker-identifier")
  extension.textContent = ".webvn.zip"
  lead.append("Drop a ", extension, " to import it")
  elem.appendChild(lead)

  const one = document.createElement("span")
  one.classList.add("vn-picker-drop-note")
  one.textContent = "One at a time"
  elem.appendChild(one)
  return elem
}

const emptyLibrary = (): HTMLElement => {
  const elem = document.createElement("li")
  elem.classList.add("vn-picker-empty")
  elem.textContent = "No projects yet."
  return elem
}

const storageLine = (persisted: boolean): HTMLElement => {
  const elem = document.createElement("p")
  elem.classList.add("vn-picker-storage")
  elem.dataset.vnPersisted = String(persisted)
  elem.textContent = persisted
    ? "This browser has promised to keep your projects."
    : "This browser has not promised to keep your projects - it may clear them if it runs short of space."
  return elem
}
