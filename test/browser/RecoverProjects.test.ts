import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ProjectPicker } from "../../src/picker/ProjectPicker"
import { exists, writeFile } from "../../src/storage/opfs"
import { ProjectLock, takeProjectLock } from "../../src/storage/projectLock"
import {
  createProject,
  forgetProject,
  listProjects,
  readEditorState,
  readProject,
  recordPendingRename,
  writeEditorState,
} from "../../src/storage/projectStore"
import { manifestNaming } from "../helpers/testManifest"
import { immediately, NO_DEMO } from "../helpers/picker"
import { clearOpfsStore, failLookups, interceptLookups, storeRoot } from "../helpers/opfs"
import { releaseStoredEditorLock, settle } from "../helpers/vnHarness"

const SCRATCH = "test-scratch-recover"

const FROM = "recover-old-name"
const TO = "recover-new-name"

const SCRIPT = "story:\n  - A line\n"

let pickerRoot: HTMLDivElement
let taken: ProjectLock[] = []

const holdAsAnotherTab = async (directory: string): Promise<void> => {
  const lock = await takeProjectLock(directory)
  if (lock === null) throw new Error(`${directory} was already locked before the test started`)
  taken.push(lock)
}

const renderPicker = async (): Promise<ProjectPicker> => {
  const picker = new ProjectPicker(pickerRoot, async () => null, immediately, { demoFolder: NO_DEMO })
  await picker.render()
  return picker
}

const directories = async (): Promise<string[]> => (await listProjects()).map((p) => p.directory).sort()

const rows = (): string[] =>
  [...pickerRoot.querySelectorAll(".vn-picker-open")].map((row) => (row as HTMLElement).dataset.vnProject ?? "")

const halfCopied = async (directory: string): Promise<void> => {
  const root = await storeRoot(SCRATCH)
  await writeFile(root, `projects/${directory}/script.yaml`, SCRIPT)
  await writeFile(root, `projects/${directory}/assets/backgrounds/a.png`, new Blob(["pretend-png"]))
}

const stillThere = async (directory: string): Promise<boolean> =>
  exists(await storeRoot(SCRATCH), `projects/${directory}`)

beforeEach(async () => {
  await releaseStoredEditorLock()
  await clearOpfsStore(SCRATCH)
  document.body.innerHTML = ""
  pickerRoot = document.createElement("div")
  document.body.appendChild(pickerRoot)
})

afterEach(async () => {
  await Promise.all(taken.map((lock) => lock.release()))
  taken = []
})

describe("a rename that was interrupted", () => {
  it("sweeps the destination when the copy never committed, and leaves the source alone", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await halfCopied(TO)
    await recordPendingRename({ from: FROM, to: TO })

    await renderPicker()

    expect(await directories()).toEqual([FROM])
    expect(await stillThere(TO)).toBe(false)
    expect((await readEditorState()).pendingRename).toBeUndefined()
    expect(rows()).toEqual([FROM])
    expect((await readProject(FROM)).scriptText).toBe(SCRIPT)
  })

  it("deletes the source when the copy committed, and leaves one project under the new id", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await createProject(TO, { manifestText: manifestNaming(TO), scriptText: SCRIPT })
    await writeEditorState({
      created: { [FROM]: "2026-01-01T00:00:00.000Z" },
      pendingRename: { from: FROM, to: TO },
    })

    await renderPicker()

    expect(await directories()).toEqual([TO])
    expect(await stillThere(FROM)).toBe(false)
    const state = await readEditorState()
    expect(state.pendingRename).toBeUndefined()
    expect(state.created).toEqual({ [TO]: "2026-01-01T00:00:00.000Z" })
  })

  it("discards a marker naming a destination that never appeared, and deletes nothing", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await recordPendingRename({ from: FROM, to: "never-existed" })

    await renderPicker()

    expect(await directories()).toEqual([FROM])
    expect((await readEditorState()).pendingRename).toBeUndefined()
  })

  it("discards a marker naming a source that is already gone, and leaves the destination alone", async () => {
    await createProject(TO, { manifestText: manifestNaming(TO), scriptText: SCRIPT })
    await recordPendingRename({ from: FROM, to: TO })

    await renderPicker()

    expect(await directories()).toEqual([TO])
    expect((await readEditorState()).pendingRename).toBeUndefined()
    expect((await readProject(TO)).scriptText).toBe(SCRIPT)
  })

  it("does not delete a source another tab holds, and leaves the marker for the next render", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await createProject(TO, { manifestText: manifestNaming(TO), scriptText: SCRIPT })
    await recordPendingRename({ from: FROM, to: TO })
    await holdAsAnotherTab(FROM)

    await renderPicker()

    expect(await stillThere(FROM)).toBe(true)
    expect((await readEditorState()).pendingRename).toEqual({ from: FROM, to: TO })

    await Promise.all(taken.map((lock) => lock.release()))
    taken = []
    await renderPicker()

    expect(await stillThere(FROM)).toBe(false)
    expect((await readEditorState()).pendingRename).toBeUndefined()
  })
})

describe("the marker's own survival", () => {
  it("survives a project being deleted while it stands", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await createProject(TO, { manifestText: manifestNaming(TO), scriptText: SCRIPT })
    await createProject("unrelated", { manifestText: manifestNaming("unrelated"), scriptText: SCRIPT })
    await recordPendingRename({ from: FROM, to: TO })
    await holdAsAnotherTab(FROM)
    await renderPicker()
    expect((await readEditorState()).pendingRename).toEqual({ from: FROM, to: TO })

    await forgetProject("unrelated")

    expect((await readEditorState()).pendingRename).toEqual({ from: FROM, to: TO })
  })
})

describe("sweeping what is not a project", () => {
  it("removes a directory with no manifest, whether or not a marker mentions it", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await halfCopied("nobody-mentioned-me")

    await renderPicker()

    expect(await stillThere("nobody-mentioned-me")).toBe(false)
    expect(await directories()).toEqual([FROM])
  })

  it("does not sweep a project whose manifest does not parse", async () => {
    await createProject("broken", { manifestText: "formatVersion: 1\nid: [unclosed\n", scriptText: SCRIPT })

    await renderPicker()

    expect(await stillThere("broken")).toBe(true)
    expect(rows()).toEqual(["broken"])
  })

  it("does not sweep a directory another tab holds", async () => {
    await halfCopied(TO)
    await holdAsAnotherTab(TO)

    await renderPicker()

    expect(await stillThere(TO)).toBe(true)
  })

  it("does not sweep a project that has a manifest but no script", async () => {
    await writeFile(await storeRoot(SCRATCH), `projects/half-made/manifest.yaml`, manifestNaming("half-made"))

    await renderPicker()

    expect(await stillThere("half-made")).toBe(true)
  })

  it("does not sweep a project whose manifest it could not look up", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })

    const restore = failLookups("manifest.yaml")
    try {
      await renderPicker()
    } finally {
      restore()
    }

    expect(await stillThere(FROM)).toBe(true)
    await renderPicker()
    expect(rows()).toEqual([FROM])
  })

  it("does not sweep a project that another tab commits while the sweep is looking at it", async () => {
    await halfCopied(TO)
    const root = await storeRoot(SCRATCH)
    let committed = false
    // The sweep's first lookup finds no manifest, and the other tab writes it right after.
    const restore = interceptLookups("manifest.yaml", async () => {
      if (committed) return
      committed = true
      await writeFile(root, `projects/${TO}/manifest.yaml`, manifestNaming(TO))
      throw new DOMException("Not there yet", "NotFoundError")
    })
    try {
      await renderPicker()
    } finally {
      restore()
    }

    expect(committed).toBe(true)
    expect(await stillThere(TO)).toBe(true)
    expect(rows()).toEqual([TO])
  })
})

describe("when the store will not let recovery finish", () => {
  // An open writable makes its directory unremovable, which is the state an interrupted copy leaves behind.
  const holdOpen = async (path: string): Promise<FileSystemWritableFileStream> => {
    const root = await storeRoot(SCRATCH)
    const parts = path.split("/")
    let dir = root
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true })
    const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true })
    return handle.createWritable()
  }

  it("still lists the library when the source of a committed rename cannot be removed", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await createProject(TO, { manifestText: manifestNaming(TO), scriptText: SCRIPT })
    await recordPendingRename({ from: FROM, to: TO })
    const held = await holdOpen(`projects/${FROM}/assets/stuck.png`)

    await renderPicker()

    expect(rows().sort()).toEqual([FROM, TO].sort())
    expect((await readEditorState()).pendingRename).toEqual({ from: FROM, to: TO })

    await held.close()
    await renderPicker()
    expect(rows()).toEqual([TO])
    expect((await readEditorState()).pendingRename).toBeUndefined()
  })

  it("sweeps the residue it can when one directory will not go", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await halfCopied("stuck-residue")
    await halfCopied("removable-residue")
    const held = await holdOpen("projects/stuck-residue/assets/stuck.png")

    await renderPicker()

    expect(await stillThere("removable-residue")).toBe(false)
    expect(await stillThere("stuck-residue")).toBe(true)
    expect(rows()).toEqual([FROM])
    await held.close()
  })
})

describe("with editor.yaml missing or unreadable", () => {
  it("still lists a consistent set: residue swept, nothing valid removed", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await createProject(TO, { manifestText: manifestNaming(TO), scriptText: SCRIPT })
    await halfCopied("residue")
    await writeFile(await storeRoot(SCRATCH), "editor.yaml", "pendingRename: [unclosed\n")

    await renderPicker()

    expect(await directories()).toEqual([FROM, TO].sort())
    expect(await stillThere("residue")).toBe(false)
  })
})

describe("when recovery runs", () => {
  it("runs before the list walk, so no row is drawn that is about to be removed", async () => {
    await createProject(FROM, { manifestText: manifestNaming(FROM), scriptText: SCRIPT })
    await createProject(TO, { manifestText: manifestNaming(TO), scriptText: SCRIPT })
    await recordPendingRename({ from: FROM, to: TO })

    await renderPicker()

    expect(rows()).toEqual([TO])
  })

  it("runs again on a second render, not only on the first", async () => {
    const picker = await renderPicker()
    await halfCopied("arrived-later")
    await settle()

    await picker.render()

    expect(await stillThere("arrived-later")).toBe(false)
  })
})
