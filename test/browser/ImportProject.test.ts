import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js/lib/zip-core-custom.js"
import { beforeEach, describe, expect, it } from "vitest"
import { loadFromLocalStorage, saveToLocalStorage } from "../../src/core/save"
import { ProjectPicker } from "../../src/picker/ProjectPicker"
import { ArchiveEntry, importArchive, importProject } from "../../src/storage/archive"
import { exists, readText } from "../../src/storage/opfs"
import { takeProjectLock } from "../../src/storage/projectLock"
import {
  createProject,
  isProject,
  listProjects,
  readEditorState,
  writeEditorState,
  writeProjectFile,
} from "../../src/storage/projectStore"
import { recoverProjects } from "../../src/storage/recoverProjects"
import { clearOpfsStore, failLookups, storeRoot } from "../helpers/opfs"
import { NO_DEMO } from "../helpers/picker"
import { manifestNaming } from "../helpers/testManifest"
import { settle, waitFor } from "../helpers/vnHarness"

const SCRATCH = "test-scratch-import-project"

const IMPORTED = "import-arrival"
const OTHER = "import-bystander"

const SCRIPT = "story:\n  - A line\n"
const PNG = "not really a png, but bytes are bytes"

const zipOf = async (files: Record<string, string>): Promise<Blob> => {
  const writer = new ZipWriter<Blob>(new BlobWriter("application/zip"))
  for (const [path, text] of Object.entries(files)) await writer.add(path, new TextReader(text))
  return writer.close()
}

const archiveOf = (id: string, prefix = ""): Record<string, string> => ({
  [`${prefix}manifest.yaml`]: manifestNaming(id, "An Imported Story"),
  [`${prefix}script.yaml`]: SCRIPT,
  [`${prefix}assets/backgrounds/room.png`]: PNG,
})

const neverAsked = { confirmOverwrite: () => Promise.reject(new Error("the overwrite dialog was not expected")) }

const allow = { confirmOverwrite: () => Promise.resolve(true) }
const refuse = { confirmOverwrite: () => Promise.resolve(false) }

const readImported = (path: string): Promise<string> =>
  storeRoot(SCRATCH).then((root) => readText(root, `projects/${IMPORTED}/${path}`))

beforeEach(async () => {
  await clearOpfsStore(SCRATCH)
  window.localStorage.removeItem(`vn-save-${IMPORTED}`)
})

describe("importing an archive", () => {
  it("writes the whole tree, under the directory the manifest's id names", async () => {
    const result = await importArchive(await zipOf(archiveOf(IMPORTED)), neverAsked)

    expect(result.kind).toEqual("imported")
    expect(await listProjects()).toEqual([{ directory: IMPORTED, id: IMPORTED, title: "An Imported Story" }])
    expect(await readImported("script.yaml")).toEqual(SCRIPT)
    expect(await readImported("assets/backgrounds/room.png")).toEqual(PNG)
  })

  it("takes the identity from the manifest rather than from a wrapping directory", async () => {
    await importArchive(await zipOf(archiveOf(IMPORTED, "some-other-folder/")), neverAsked)

    expect(await readImported("assets/backgrounds/room.png")).toEqual(PNG)
  })

  it("imports a zip Finder made, and leaves Finder's metadata behind", async () => {
    const finder = {
      ...archiveOf(IMPORTED, "my-story/"),
      "my-story/.DS_Store": "layout",
      "__MACOSX/._my-story": "stub",
      "__MACOSX/my-story/._manifest.yaml": "stub",
      "__MACOSX/my-story/assets/backgrounds/._room.png": "stub",
    }
    const result = await importArchive(await zipOf(finder), neverAsked)

    expect(result.kind).toEqual("imported")
    expect(await readImported("assets/backgrounds/room.png")).toEqual(PNG)
    const root = await storeRoot(SCRATCH)
    expect(await exists(root, `projects/${IMPORTED}/__MACOSX`)).toBe(false)
    expect(await exists(root, `projects/${IMPORTED}/.DS_Store`)).toBe(false)
  })

  it("leaves the generated README out of the project it writes", async () => {
    await importArchive(await zipOf({ ...archiveOf(IMPORTED), "README.txt": "generated" }), neverAsked)

    expect(await exists(await storeRoot(SCRATCH), `projects/${IMPORTED}/README.txt`)).toBe(false)
  })

  it("refuses anything that is not a zip, by its bytes rather than by its name", async () => {
    const result = await importArchive(new Blob(["formatVersion: 1\n"]), neverAsked)

    expect(result).toMatchObject({ kind: "refused" })
    expect(await listProjects()).toEqual([])
  })

  it("refuses a hostile archive whole, rather than skipping the entry that escapes", async () => {
    const hostile = { ...archiveOf(IMPORTED), "../elsewhere/stolen.txt": "hello" }

    const result = await importArchive(await zipOf(hostile), neverAsked)

    expect(result).toMatchObject({ kind: "refused" })
    expect(await listProjects()).toEqual([])
  })

  it("dates a project as it arrives, so the picker can place it in the library", async () => {
    await importArchive(await zipOf(archiveOf(IMPORTED)), neverAsked)

    expect((await readEditorState()).created?.[IMPORTED]).toBeDefined()
  })
})

describe("importing onto a project that is already there", () => {
  beforeEach(async () => {
    await createProject(IMPORTED, {
      manifestText: manifestNaming(IMPORTED, "The One Already Here"),
      scriptText: SCRIPT,
    })
    await writeProjectFile(IMPORTED, "assets/audio/theme.mp3", "old audio")
  })

  it("asks first, and writes nothing when the answer is no", async () => {
    const result = await importArchive(await zipOf(archiveOf(IMPORTED)), refuse)

    expect(result).toEqual({ kind: "cancelled" })
    expect(await listProjects()).toEqual([{ directory: IMPORTED, id: IMPORTED, title: "The One Already Here" }])
  })

  it("replaces the project whole, rather than writing over it file by file", async () => {
    await importArchive(await zipOf(archiveOf(IMPORTED)), allow)

    expect(await readImported("assets/backgrounds/room.png")).toEqual(PNG)
    expect(await exists(await storeRoot(SCRATCH), `projects/${IMPORTED}/assets/audio/theme.mp3`)).toBe(false)
  })

  it("drops the destination's saves, because they describe a story it no longer has", async () => {
    saveToLocalStorage(IMPORTED, { seenCommands: [], saves: [{ timestamp: 1, path: [3] }] })

    await importArchive(await zipOf(archiveOf(IMPORTED)), allow)

    expect(() => loadFromLocalStorage(IMPORTED)).toThrow()
  })

  it("keeps the creation date it found, so the row does not move under the author", async () => {
    const created = "2026-08-01T09:00:00.000Z"
    await writeEditorState({ created: { [IMPORTED]: created }, exported: { [IMPORTED]: created } })

    await importArchive(await zipOf(archiveOf(IMPORTED)), allow)

    const state = await readEditorState()
    expect(state.created?.[IMPORTED]).toEqual(created)
    expect(state.exported?.[IMPORTED]).toBeUndefined()
  })

  it("refuses while another tab holds the destination, without asking about it first", async () => {
    const lock = await takeProjectLock(IMPORTED)

    const result = await importArchive(await zipOf(archiveOf(IMPORTED)), neverAsked)

    expect(result).toMatchObject({ kind: "refused" })
    expect(await readImported("script.yaml")).toEqual(SCRIPT)
    await lock?.release()
  })

  it("leaves everything alone when it could not tell whether the id is taken", async () => {
    const restore = failLookups("manifest.yaml")
    try {
      await expect(importArchive(await zipOf(archiveOf(IMPORTED)), neverAsked)).rejects.toThrow("The lookup failed")
    } finally {
      restore()
    }

    expect(await readImported("assets/audio/theme.mp3")).toEqual("old audio")
    const lock = await takeProjectLock(IMPORTED)
    expect(lock).not.toBe(null)
    await lock?.release()
  })
})

describe("an import that never finished", () => {
  const holding = (text: string) => (destination: WritableStream<Uint8Array>) =>
    new Blob([text]).stream().pipeTo(destination)

  const crashing = (id: string): ArchiveEntry[] => [
    { path: "manifest.yaml", size: 40, writeTo: holding(manifestNaming(id, "Half Written")) },
    { path: "script.yaml", size: SCRIPT.length, writeTo: holding(SCRIPT) },
    {
      path: "assets/backgrounds/room.png",
      size: 4,
      writeTo: () => Promise.reject(new Error("the archive was truncated")),
    },
  ]

  it("leaves a directory with no manifest, which is not a project", async () => {
    await expect(importProject(crashing(IMPORTED), neverAsked)).rejects.toThrow()

    expect(await isProject(IMPORTED)).toBe(false)
    expect(await listProjects()).toEqual([])
  })

  it("gives the lock back, so the sweep that removes it can take it", async () => {
    await createProject(OTHER, { manifestText: manifestNaming(OTHER), scriptText: SCRIPT })
    await expect(importProject(crashing(IMPORTED), neverAsked)).rejects.toThrow()

    await recoverProjects()

    expect(await exists(await storeRoot(SCRATCH), `projects/${IMPORTED}`)).toBe(false)
    expect(await listProjects()).toEqual([{ directory: OTHER, id: OTHER, title: OTHER }])
  })
})

describe("the picker's import surface", () => {
  let pickerRoot: HTMLDivElement
  let picker: ProjectPicker
  let turns: (() => Promise<unknown>)[]
  let tail: Promise<unknown>

  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    turns.push(job)
    const next = tail.then(job, job)
    tail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const newPicker = (): ProjectPicker => {
    pickerRoot = document.createElement("div")
    document.body.appendChild(pickerRoot)
    picker = new ProjectPicker(pickerRoot, () => Promise.resolve(null), inTurn, { demoFolder: NO_DEMO })
    return picker
  }

  // Always await `release`: an import still writing would run into the next test clearing the store.
  const holdUntilAsked = (): { release: () => Promise<void> } => {
    let open = (): void => undefined
    const held = new Promise<void>((resolve) => (open = resolve))
    const real = ProjectPicker.prototype["readArchive" as keyof ProjectPicker] as unknown
    Object.defineProperty(picker, "readArchive", {
      configurable: true,
      value: async function (this: ProjectPicker, file: File) {
        await held
        return (real as (f: File) => Promise<void>).call(this, file)
      },
    })
    return {
      release: async () => {
        open()
        await waitFor("the picker to go idle", () => importButton().disabled === false)
      },
    }
  }

  const importButton = (): HTMLButtonElement => pickerRoot.querySelector(".vn-picker-import") as HTMLButtonElement

  const rowRects = (): string[] =>
    [...pickerRoot.querySelectorAll(".vn-picker-project")].map((row) => {
      const { top, left, width, height } = row.getBoundingClientRect()
      return `${top},${left},${width},${height}`
    })

  const row = (directory: string): HTMLButtonElement =>
    pickerRoot.querySelector(`.vn-picker-open[data-vn-project="${directory}"]`) as HTMLButtonElement

  const make = (directory: string): Promise<void> =>
    createProject(directory, { manifestText: manifestNaming(directory), scriptText: SCRIPT })

  const panel = (): HTMLElement => pickerRoot.querySelector(".vn-picker-panel") as HTMLElement

  const refusalText = (): string => pickerRoot.querySelector(".vn-picker-refusal")?.textContent ?? ""

  const dialogText = (): string =>
    [...document.querySelectorAll("dialog.vn-dialog .vn-dialog-title, dialog.vn-dialog .vn-dialog-body")]
      .map((elem) => elem.textContent)
      .join(" ")

  const carrying = (...files: File[]): DataTransfer => {
    const data = new DataTransfer()
    for (const file of files) data.items.add(file)
    return data
  }

  const drag = (type: string, data: DataTransfer): void => {
    pickerRoot.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }))
  }

  const archiveFile = async (name: string): Promise<File> =>
    new File([await zipOf(archiveOf(IMPORTED))], name, { type: "application/zip" })

  beforeEach(() => {
    document.body.innerHTML = ""
    turns = []
    tail = Promise.resolve()
  })

  it("offers Import ZIP beside New project", async () => {
    await newPicker().render()

    expect(pickerRoot.querySelector(".vn-picker-import")?.textContent).toEqual("Import ZIP")
  })

  it("says what a drop would do while an archive is over the page", async () => {
    await newPicker().render()

    drag("dragenter", carrying(await archiveFile("story.webvn.zip")))

    expect(panel().classList.contains("vn-picker-dropping")).toBe(true)
    expect(pickerRoot.querySelector(".vn-picker-drop")?.textContent).toContain("Drop a")
  })

  it("moves nothing while it says it, which is what stops the drag flickering", async () => {
    await make(OTHER)
    await newPicker().render()
    const list = pickerRoot.querySelector(".vn-picker-projects") as HTMLElement
    const before = { height: list.getBoundingClientRect().height, rows: rowRects() }

    drag("dragenter", carrying(await archiveFile("story.webvn.zip")))

    expect(list.getBoundingClientRect().height).toEqual(before.height)
    expect(rowRects()).toEqual(before.rows)
    const invitation = pickerRoot.querySelector(".vn-picker-drop") as HTMLElement
    expect(getComputedStyle(invitation).pointerEvents).toEqual("none")
  })

  it("stops saying so when the drag leaves again", async () => {
    await newPicker().render()
    const carried = carrying(await archiveFile("story.webvn.zip"))

    drag("dragenter", carried)
    drag("dragleave", carried)

    expect(panel().classList.contains("vn-picker-dropping")).toBe(false)
  })

  it("imports a dropped archive and leaves the author on the list, with the row on it", async () => {
    await newPicker().render()

    drag("drop", carrying(await archiveFile("story.webvn.zip")))
    await waitFor("the imported row", () => pickerRoot.querySelectorAll(".vn-picker-project").length === 1)

    expect(pickerRoot.querySelector(".vn-picker-title")?.textContent).toEqual("An Imported Story")
    expect(panel().classList.contains("vn-picker-dropping")).toBe(false)
    expect(refusalText()).toEqual("")
  })

  it("says an import landed, because on an overwrite no new row arrives to say it", async () => {
    await createProject(IMPORTED, {
      manifestText: manifestNaming(IMPORTED, "The One Already Here"),
      scriptText: SCRIPT,
    })
    await newPicker().render()

    drag("drop", carrying(await archiveFile("story.webvn.zip")))
    await waitFor("the overwrite dialog", () => document.querySelector("dialog.vn-dialog") !== null)
    ;(document.querySelector(".vn-dialog-confirm") as HTMLButtonElement).click()
    await waitFor("the result", () => pickerRoot.querySelector(".vn-picker-result") !== null)

    const said = pickerRoot.querySelector(".vn-picker-result")?.textContent ?? ""
    expect(said).toContain("story.webvn.zip was imported")
    expect(said).toContain("replaced what was filed under")
    expect(pickerRoot.querySelector(".vn-picker-refusal")).toBeNull()
  })

  it("says which file it is importing, on the button and with the page inert under it", async () => {
    await make(OTHER)
    await newPicker().render()
    const held = holdUntilAsked()

    drag("drop", carrying(await archiveFile("held.webvn.zip")))
    await waitFor("the import to say so", () => importButton().textContent?.includes("Importing") === true)

    expect(importButton().textContent).toContain("held.webvn.zip")
    expect(importButton().disabled).toBe(true)
    expect(row(OTHER).disabled).toBe(true)
    await held.release()
  })

  it("keeps saying so across a render it does not control", async () => {
    await newPicker().render()
    const held = holdUntilAsked()
    drag("drop", carrying(await archiveFile("held.webvn.zip")))
    await waitFor("the import to say so", () => importButton().textContent?.includes("Importing") === true)

    await picker.render()

    expect(importButton().textContent).toContain("Importing")
    await held.release()
  })

  it("runs in the host's turn, so nothing can swap the picker out from under it", async () => {
    await newPicker().render()
    const held = holdUntilAsked()
    drag("drop", carrying(await archiveFile("held.webvn.zip")))
    await waitFor("the import to start", () => turns.length === 1)

    let swapped = false
    void inTurn(async () => {
      swapped = true
    })
    await settle()
    expect(swapped).toBe(false)

    await held.release()
    expect(swapped).toBe(true)
  })

  it("names the file that was refused, in the banner the rest of the picker refuses in", async () => {
    await newPicker().render()

    drag("drop", carrying(new File(["not a zip"], "notes.txt")))
    await waitFor("the refusal", () => refusalText() !== "")

    expect(refusalText()).toBe(
      "notes.txt was not imported: it is not a zip file. A project archive is the .webvn.zip that Export ZIP writes."
    )
  })

  it("refuses a multi-file drop rather than silently picking one of them", async () => {
    await newPicker().render()

    drag("drop", carrying(await archiveFile("one.webvn.zip"), await archiveFile("two.webvn.zip")))
    await waitFor("the refusal", () => refusalText() !== "")

    expect(refusalText()).toContain("2 files were dropped")
    expect(await listProjects()).toEqual([])
  })

  it("asks about a taken id in the words a rename already asks in, and offers the way to keep both", async () => {
    await createProject(IMPORTED, {
      manifestText: manifestNaming(IMPORTED, "The One Already Here"),
      scriptText: SCRIPT,
    })
    await newPicker().render()

    drag("drop", carrying(await archiveFile("story.webvn.zip")))
    await waitFor("the overwrite dialog", () => document.querySelector("dialog.vn-dialog") !== null)

    expect(dialogText()).toContain(`Overwrite "${IMPORTED}"?`)
    expect(dialogText()).toContain("importing onto it destroys that project")
    expect(dialogText()).toContain("rename the project you have, and import again")
    ;(document.querySelector(".vn-dialog-cancel") as HTMLButtonElement).click()
    await settle()
  })
})
