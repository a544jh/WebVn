import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AppShell } from "../../src/AppShell"
import { fakeNavigation, FakeNavigation } from "../helpers/navigation"
import { NO_DEMO } from "../helpers/picker"
import { readBlob, writeFile } from "../../src/storage/opfs"
import { takeProjectLock } from "../../src/storage/projectLock"
import {
  createProject,
  listProjects,
  readEditorState,
  readProject,
  renameProject,
  writeEditorState,
} from "../../src/storage/projectStore"
import { manifestNaming } from "../helpers/testManifest"
import { clearOpfsStore, failLookups, storeRoot } from "../helpers/opfs"
import {
  SCENE_HEIGHT,
  SCENE_WIDTH,
  releaseStoredEditorLock,
  clearSaves,
  settle,
  sleep,
  textBoxText,
  waitFor,
} from "../helpers/vnHarness"

const SCRATCH = "test-scratch-rename"

const FROM = "rename-old-name"
const TO = "rename-new-name"

const SCRIPT = "story:\n  - A line\n  - Another line\n  - A third line\n  - A fourth line\n"

const makeProject = async (id: string): Promise<void> => {
  await createProject(id, { manifestText: manifestNaming(id, "A Story"), scriptText: SCRIPT })
  await writeFile(await storeRoot(SCRATCH), `projects/${id}/assets/backgrounds/a.png`, new Blob(["pretend-png"]))
}

// Flushed first, because listProjects reads a manifest whose write is still open as "not a project".
const directories = async (): Promise<string[]> => {
  await shell?.getSession()?.storing.flush()
  return (await listProjects()).map((p) => p.directory).sort()
}

beforeEach(async () => {
  await releaseStoredEditorLock()
  await clearOpfsStore(SCRATCH)
  await makeProject(FROM)
})

describe("the store's half of a rename", () => {
  it("leaves exactly one project, under the new directory, with everything intact", async () => {
    await renameProject(FROM, TO, manifestNaming(TO, "A Story"))

    expect(await directories()).toEqual([TO])
    const files = await readProject(TO)
    expect(files.manifestText).toContain(`id: ${TO}`)
    expect(files.scriptText).toBe(SCRIPT)
    const asset = await readBlob(await storeRoot(SCRATCH), `projects/${TO}/assets/backgrounds/a.png`)
    expect(await asset.text()).toBe("pretend-png")
  })

  it("writes the marker before the copy and clears it after the delete", async () => {
    const markers: Array<string | undefined> = []
    const watch = setInterval(() => void readEditorState().then((s) => markers.push(s.pendingRename?.to)), 1)

    await renameProject(FROM, TO, manifestNaming(TO, "A Story"))
    clearInterval(watch)
    await sleep(30)

    expect(markers).toContain(TO)
    expect((await readEditorState()).pendingRename).toBeUndefined()
  })

  it("gives the destination no manifest until the copy is otherwise complete", async () => {
    const root = await storeRoot(SCRATCH)
    const last = "assets/backgrounds/b23.png"
    for (let n = 0; n < 24; n++) {
      await writeFile(root, `projects/${FROM}/assets/backgrounds/b${n}.png`, new Blob([`bytes-${n}`]))
    }

    const has = (path: string): Promise<boolean> =>
      readBlob(root, `projects/${TO}/${path}`).then(
        () => true,
        () => false
      )
    const committedEarly: boolean[] = []
    const watch = setInterval(() => {
      void Promise.all([has("manifest.yaml"), has(last)]).then(([manifest, complete]) =>
        committedEarly.push(manifest && !complete)
      )
    }, 3)

    await renameProject(FROM, TO, manifestNaming(TO, "A Story"))
    clearInterval(watch)
    await sleep(40)

    // The samples are worth nothing if the copy finished before any were taken.
    expect(committedEarly.length).toBeGreaterThan(3)
    expect(committedEarly).not.toContain(true)
    expect((await readProject(TO)).manifestText).toContain(`id: ${TO}`)
  })

  it("carries the bookkeeping to the new directory and forgets the old one", async () => {
    await writeEditorState({
      created: { [FROM]: "2026-01-01T00:00:00.000Z" },
      lastOpened: { [FROM]: "2026-02-02T00:00:00.000Z" },
    })

    await renameProject(FROM, TO, manifestNaming(TO, "A Story"))

    const { created, lastOpened } = await readEditorState()
    expect(created).toEqual({ [TO]: "2026-01-01T00:00:00.000Z" })
    expect(lastOpened).toEqual({ [TO]: "2026-02-02T00:00:00.000Z" })
  })

  it("destroys a destination that already exists, before the marker is written", async () => {
    await makeProject(TO)
    await writeFile(await storeRoot(SCRATCH), `projects/${TO}/assets/backgrounds/gone.png`, new Blob(["doomed"]))

    await renameProject(FROM, TO, manifestNaming(TO, "A Story"))

    expect(await directories()).toEqual([TO])
    await expect(readBlob(await storeRoot(SCRATCH), `projects/${TO}/assets/backgrounds/gone.png`)).rejects.toThrow()
  })

  it("keeps the source when it could not be read to copy it", async () => {
    const restore = failLookups(FROM)
    try {
      await expect(renameProject(FROM, TO, manifestNaming(TO, "A Story"))).rejects.toThrow("The lookup failed")
    } finally {
      restore()
    }

    expect(await directories()).toEqual([FROM])
    expect((await readProject(FROM)).scriptText).toBe(SCRIPT)
  })
})

let elements: {
  pickerDiv: HTMLDivElement
  sessionDiv: HTMLDivElement
  vnDiv: HTMLDivElement
  vnEditorDiv: HTMLDivElement
  vnAssetPanelDiv: HTMLDivElement
  vnLabelPanelDiv: HTMLDivElement
}
let shell: AppShell | null = null
let navigation: FakeNavigation
let closes = 0

const mountPage = (): void => {
  clearSaves(FROM, TO)
  document.body.innerHTML = ""
  const pickerDiv = document.createElement("div")
  const sessionDiv = document.createElement("div")
  sessionDiv.hidden = true
  const vnDiv = document.createElement("div")
  vnDiv.id = "vn-div"
  vnDiv.style.width = `${SCENE_WIDTH}px`
  vnDiv.style.height = `${SCENE_HEIGHT}px`
  const vnEditorDiv = document.createElement("div")
  const vnAssetPanelDiv = document.createElement("div")
  const vnLabelPanelDiv = document.createElement("div")
  sessionDiv.append(vnDiv, vnEditorDiv, vnAssetPanelDiv, vnLabelPanelDiv)
  document.body.append(pickerDiv, sessionDiv)
  elements = { pickerDiv, sessionDiv, vnDiv, vnEditorDiv, vnAssetPanelDiv, vnLabelPanelDiv }
}

const openShell = async (directory: string): Promise<AppShell> => {
  mountPage()
  navigation = fakeNavigation()
  closes = 0
  shell = new AppShell(elements, { onOpen: () => undefined, onClose: () => closes++, navigation, demoFolder: NO_DEMO })
  // start() rather than showPicker(), because it is what registers the shell on the address bar.
  await shell.start()
  await pickRow(directory)
  return shell
}

const pickRow = async (directory: string): Promise<void> => {
  const row = elements.pickerDiv.querySelector(`.vn-picker-open[data-vn-project="${directory}"]`) as HTMLButtonElement
  row.click()
  await waitFor("the story to be loaded", () => (shell?.getSession()?.player.state.commandIndex ?? 0) > 0)
}

const pickerRows = (): HTMLButtonElement[] =>
  [...elements.pickerDiv.querySelectorAll(".vn-picker-open")] as HTMLButtonElement[]

const backOnTheList = (): boolean => !elements.pickerDiv.hidden && pickerRows().length > 0

const dialog = (): HTMLDialogElement | null => document.querySelector("dialog.vn-dialog")
const dialogTitle = (): string => dialog()?.querySelector(".vn-dialog-title")?.textContent ?? ""
const dialogText = (): string =>
  [...(dialog()?.querySelectorAll(".vn-dialog-body") ?? [])].map((e) => e.textContent).join(" ")
const press = (which: "confirm" | "cancel"): void =>
  (dialog()?.querySelector(`.vn-dialog-${which}`) as HTMLButtonElement).click()

const editIdAndBlur = async (id: string): Promise<void> => {
  const cm = (elements.vnEditorDiv.querySelector(".CodeMirror") as unknown as { CodeMirror: CodeMirror.Editor })
    .CodeMirror
  ;(elements.vnEditorDiv.querySelector('.vn-editor-tab[data-vn-buffer="manifest"]') as HTMLButtonElement).click()
  cm.getDoc().setValue(manifestNaming(id, "A Story"))
  cm.focus()
  cm.getInputField().blur()
  await waitFor("the rename dialog", () => dialog() !== null)
}

afterEach(async () => {
  // A rename is still moving files after its test returns, and the next test clears the store.
  await shell?.settled()
  await shell?.getSession()?.close()
  shell = null
})

describe("renaming from the editor", () => {
  it("asks, naming both directories and what a published build's players lose", async () => {
    await openShell(FROM)
    await editIdAndBlur(TO)

    expect(dialogTitle()).toBe("Rename this project?")
    expect(dialogText()).toContain(`projects/${FROM}/`)
    expect(dialogText()).toContain(`projects/${TO}/`)
    expect(dialogText()).toContain("your saves")
    expect(dialogText()).toContain("will not find their saves")
    press("cancel")
    await waitFor("the dialog to close", () => dialog() === null)
  })

  it("moves the project and reopens on it, without passing through the picker", async () => {
    const shell = await openShell(FROM)
    await editIdAndBlur(TO)
    press("confirm")
    await waitFor("the session to reopen renamed", () => shell.getSession()?.directory === TO)

    expect(await directories()).toEqual([TO])
    expect(shell.getSession()?.directory).toBe(TO)
    expect(elements.pickerDiv.hidden).toBe(true)
    expect(elements.sessionDiv.hidden).toBe(false)
    expect(await heldLocks()).toContain(`vn-project-${TO}`)
    expect(await heldLocks()).not.toContain(`vn-project-${FROM}`)
  })

  it("follows the project in the URL, replacing the entry rather than adding one", async () => {
    const shell = await openShell(FROM)
    expect(navigation.current()).toBe(FROM)

    await editIdAndBlur(TO)
    press("confirm")
    await waitFor("the session to reopen renamed", () => shell.getSession()?.directory === TO)

    expect(navigation.current()).toBe(TO)
    expect(navigation.pushed).toEqual([FROM])
  })

  it("wins a race with a Back pressed while it is asking", async () => {
    const shell = await openShell(FROM)
    await editIdAndBlur(TO)

    navigation.go(null)
    press("confirm")
    await waitFor("the session to reopen renamed", () => shell.getSession()?.directory === TO)
    await settle()

    expect(shell.getSession()?.directory).toBe(TO)
    expect(navigation.current()).toBe(TO)
    expect(elements.sessionDiv.hidden).toBe(false)
    expect(elements.pickerDiv.hidden).toBe(true)

    // A Back that ran underneath the rename would close the session twice and still reach the same end state.
    expect(closes).toBe(1)
    expect(elements.pickerDiv.children.length).toBe(0)
  })

  it("reverts the id alone when the author declines, keeping every other edit", async () => {
    const shell = await openShell(FROM)
    const cm = (elements.vnEditorDiv.querySelector(".CodeMirror") as unknown as { CodeMirror: CodeMirror.Editor })
      .CodeMirror
    ;(elements.vnEditorDiv.querySelector('.vn-editor-tab[data-vn-buffer="manifest"]') as HTMLButtonElement).click()
    cm.getDoc().setValue(`formatVersion: 1\nid: ${TO}\ntitle: A Renamed Title\nbackgrounds:\n  sky: sky.png\n`)
    cm.focus()
    cm.getInputField().blur()
    await waitFor("the rename dialog", () => dialog() !== null)

    press("cancel")
    await waitFor("the id to be put back", () =>
      (shell.getSession()?.editor.getManifestText() ?? "").includes(`id: ${FROM}`)
    )

    expect(await directories()).toEqual([FROM])
    const text = shell.getSession()?.editor.getManifestText() ?? ""
    expect(text).toContain(`id: ${FROM}`)
    expect(text).toContain("title: A Renamed Title")
    expect(text).toContain("sky: sky.png")
  })

  it("refuses before tearing anything down when the destination is open in another tab", async () => {
    await makeProject(TO)
    const held = await takeProjectLock(TO)
    if (held === null) throw new Error("the lock was already held before the test started")
    const shell = await openShell(FROM)

    await editIdAndBlur(TO)
    press("confirm")
    await waitFor("the overwrite question", () => dialogTitle() === `Overwrite "${TO}"?`)
    press("confirm")
    await waitFor("the refusal", () => dialogTitle() === "The project was not renamed")

    expect(dialogTitle()).toBe("The project was not renamed")
    expect(dialogText()).toContain("another tab")
    press("confirm")
    await waitFor("the id to be put back", () =>
      (shell.getSession()?.editor.getManifestText() ?? "").includes(`id: ${FROM}`)
    )

    expect(shell.getSession()?.directory).toBe(FROM)
    expect(await directories()).toEqual([FROM, TO].sort())
    expect(shell.getSession()?.editor.getManifestText()).toContain(`id: ${FROM}`)
    await held.release()
  })

  it("refuses up front when the copy would not fit, and changes nothing", async () => {
    const shell = await openShell(FROM)
    await withEstimate({ quota: 1000, usage: 900 }, async () => {
      await editIdAndBlur(TO)
      press("confirm")
      await waitFor("the refusal", () => dialogTitle() === "The project was not renamed")

      expect(dialogTitle()).toBe("The project was not renamed")
      expect(dialogText()).toContain("free")
      expect(dialogText()).toContain("Nothing has been changed")
      press("confirm")
      await waitFor("the dialog to close", () => dialog() === null)
    })

    expect(await directories()).toEqual([FROM])
    expect(shell.getSession()?.directory).toBe(FROM)
    expect(shell.getSession()?.editor.getManifestText()).toContain(`id: ${FROM}`)
  })

  it("sizes the project only after the storer has landed the buffer that started it", async () => {
    // The flush is slowed so that a refusal arriving before the write has landed can be told apart.
    const shell = await openShell(FROM)
    const storing = shell.getSession()?.storing
    if (storing === undefined) throw new Error("no project is open")
    let landed = false
    const flush = storing.flush.bind(storing)
    storing.flush = () =>
      flush()
        .then(() => sleep(150))
        .then(() => void (landed = true))

    let landedBeforeTheRefusal = false
    await withEstimate({ quota: 1000, usage: 900 }, async () => {
      await editIdAndBlur(TO)
      press("confirm")
      await waitFor("the refusal", () => dialogTitle() === "The project was not renamed")
      // Asserted once the dialog is gone: a failure here would leave settled() waiting on a modal.
      landedBeforeTheRefusal = landed
      press("confirm")
      await waitFor("the dialog to close", () => dialog() === null)
    })
    expect(landedBeforeTheRefusal).toBe(true)
  })

  it("puts the project down and lands on the list when it fails before the move", async () => {
    const shell = await openShell(FROM)
    await withEstimate(
      () => {
        throw new Error("the room check broke")
      },
      async () => {
        await editIdAndBlur(TO)
        press("confirm")
        await waitFor("the list", backOnTheList)
      }
    )

    expect(shell.getSession()).toBe(null)
    expect(closes).toBe(1)
    expect(await heldLocks()).not.toContain(`vn-project-${FROM}`)
    expect(navigation.current()).toBe(null)
    expect(await directories()).toEqual([FROM])

    await pickRow(FROM)
    expect(shell.getSession()?.directory).toBe(FROM)
  })

  it("gives the destination's lock back when it fails after the old session is down", async () => {
    await makeProject(TO)
    const held = await holdOpen(`projects/${TO}/assets/backgrounds/stuck.png`)
    try {
      const shell = await openShell(FROM)
      await editIdAndBlur(TO)
      press("confirm")
      await waitFor("the overwrite question", () => dialogTitle() === `Overwrite "${TO}"?`)
      press("confirm")
      await waitFor("the list", backOnTheList)

      expect(shell.getSession()).toBe(null)
      expect(closes).toBe(1)
      expect(await heldLocks()).not.toContain(`vn-project-${TO}`)
      expect(await heldLocks()).not.toContain(`vn-project-${FROM}`)
      expect((await readProject(FROM)).scriptText).toBe(SCRIPT)

      await pickRow(FROM)
      expect(shell.getSession()?.directory).toBe(FROM)
    } finally {
      await held.close()
    }
  })

  it("leaves the author where they were in the story", async () => {
    const shell = await openShell(FROM)
    await advanceThrough(shell, 3)
    const before = shell.getSession()?.player.state.commandIndex
    expect(textBoxText(elements.vnDiv)).toBe("A fourth line")

    await editIdAndBlur(TO)
    press("confirm")
    await waitFor("the session to reopen renamed", () => shell.getSession()?.directory === TO)

    expect(shell.getSession()?.directory).toBe(TO)
    expect(shell.getSession()?.player.state.commandIndex).toBe(before)
    expect(textBoxText(elements.vnDiv)).toBe("A fourth line")
    shell.getSession()?.renderer.undo()
    await sleep(150)
    expect(textBoxText(elements.vnDiv)).toBe("A third line")
  })

  it("keeps what the player has already read, so skip mode still works", async () => {
    const shell = await openShell(FROM)
    await advanceThrough(shell, 3)
    const seen = shell.getSession()?.player.state.seenCommands.toJSON()

    await editIdAndBlur(TO)
    press("confirm")
    await waitFor("the session to reopen renamed", () => shell.getSession()?.directory === TO)

    expect(shell.getSession()?.player.state.seenCommands.toJSON()).toEqual(seen)
  })

  it("takes the author's saves with the project", async () => {
    const shell = await openShell(FROM)
    await advanceThrough(shell, 2)
    shell.getSession()?.renderer.saveToSlot(0)
    const saved = shell.getSession()?.player.saves[0]

    await editIdAndBlur(TO)
    press("confirm")
    await waitFor("the session to reopen renamed", () => shell.getSession()?.directory === TO)

    expect(localStorage.getItem(`vn-save-${FROM}`)).toBe(null)
    expect(shell.getSession()?.player.saves).toEqual([saved])
    expect(JSON.parse(localStorage.getItem(`vn-save-${TO}`) ?? "null")?.saves).toEqual([saved])
  })

  it("destroys the overwritten project's saves rather than handing them to the renamed one", async () => {
    await makeProject(TO)
    const shell = await openShell(FROM)
    localStorage.setItem(
      `vn-save-${TO}`,
      JSON.stringify({ seenCommands: [[0, 99]], saves: [{ timestamp: 9, path: [9] }] })
    )

    await editIdAndBlur(TO)
    press("confirm")
    await waitFor("the overwrite question", () => dialogTitle() === `Overwrite "${TO}"?`)
    press("confirm")
    await waitFor("the session to reopen renamed", () => shell.getSession()?.directory === TO)

    expect(shell.getSession()?.player.saves).toEqual([])
    expect(JSON.parse(localStorage.getItem(`vn-save-${TO}`) ?? "null")?.saves).toEqual([])
    expect(localStorage.getItem(`vn-save-${TO}`)).not.toContain("99")
  })

  it("asks a second question before overwriting, and declining it leaves both projects", async () => {
    await makeProject(TO)
    const shell = await openShell(FROM)

    await editIdAndBlur(TO)
    press("confirm")
    await waitFor("the overwrite question", () => dialogTitle() === `Overwrite "${TO}"?`)

    expect(dialogTitle()).toBe(`Overwrite "${TO}"?`)
    expect(dialogText()).toContain("cannot be recovered")
    press("cancel")
    await waitFor("the id to be put back", () =>
      (shell.getSession()?.editor.getManifestText() ?? "").includes(`id: ${FROM}`)
    )

    expect(await directories()).toEqual([FROM, TO].sort())
    expect(shell.getSession()?.directory).toBe(FROM)
  })
})

const heldLocks = async (): Promise<string[]> =>
  ((await navigator.locks.query()).held ?? []).map((info) => info.name ?? "")

const withEstimate = async (
  estimate: StorageEstimate | (() => Promise<StorageEstimate>),
  run: () => Promise<void>
): Promise<void> => {
  const real = navigator.storage.estimate.bind(navigator.storage)
  navigator.storage.estimate = typeof estimate === "function" ? estimate : () => Promise.resolve(estimate)
  try {
    await run()
  } finally {
    navigator.storage.estimate = real
  }
}

// Chromium refuses to remove a directory while a file inside it is open for writing.
const holdOpen = async (path: string): Promise<FileSystemWritableFileStream> => {
  const root = await storeRoot(SCRATCH)
  const parts = path.split("/")
  let dir = root
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true })
  const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true })
  return handle.createWritable()
}

const advanceThrough = async (shell: AppShell, steps: number): Promise<void> => {
  for (let step = 0; step < steps; step++) {
    const session = shell.getSession()
    if (session === null) throw new Error("no project is open")
    const stopped = new Promise<void>((resolve) => {
      const done = (): void => {
        if (!session.player.state.stopAfterRender) return
        session.renderer.onFinishedCallbacks.splice(session.renderer.onFinishedCallbacks.indexOf(done), 1)
        resolve()
      }
      session.renderer.onFinishedCallbacks.push(done)
    })
    session.renderer.advance()
    await stopped
  }
}
