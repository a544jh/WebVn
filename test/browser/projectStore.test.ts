import { beforeEach, describe, expect, it } from "vitest"
import { parseManifest } from "../../src/yamlParser/parseManifest"
import { YamlParser } from "../../src/yamlParser/YamlParser"
import {
  createProject,
  forgetProject,
  mintProject,
  recordOpened,
  deleteProject,
  listProjects,
  readEditorState,
  readProject,
  writeManifest,
  writeScript,
} from "../../src/storage/projectStore"
import { writeEditorState } from "../../src/storage/projectStore"
import { readText, openWritable, writeFile } from "../../src/storage/opfs"
import { clearOpfsStore, failLookups, failReads, storeRoot } from "../helpers/opfs"

const SCRATCH = "test-scratch-project-store"

const MANIFEST = `formatVersion: 1
id: my-story
title: My Story
`

const SCRIPT = `story:
  - Hello
`

beforeEach(async () => {
  await clearOpfsStore(SCRATCH)
})

describe("the project store", () => {
  it("round-trips a created project through the listing", async () => {
    await createProject("my-story", { manifestText: MANIFEST, scriptText: SCRIPT })

    expect(await listProjects()).toEqual([{ directory: "my-story", id: "my-story", title: "My Story" }])
    expect(await readProject("my-story")).toEqual({ manifestText: MANIFEST, scriptText: SCRIPT })
  })

  it("does not list a directory with no manifest", async () => {
    const root = await storeRoot(SCRATCH)
    await writeFile(root, "projects/residue/script.yaml", SCRIPT)

    expect(await listProjects()).toEqual([])
  })

  it("lists a project whose manifest does not parse, with no id and no title", async () => {
    const root = await storeRoot(SCRATCH)
    await writeFile(root, "projects/broken/manifest.yaml", "id: [unclosed\n")
    await writeFile(root, "projects/broken/script.yaml", SCRIPT)

    expect(await listProjects()).toEqual([{ directory: "broken", id: null, title: null }])
  })

  it("lists a project whose manifest is there but still unreadable, with no id until the write lands", async () => {
    const writable = await openWritable(await storeRoot(SCRATCH), "projects/mid-write/manifest.yaml")
    await writable.write(MANIFEST)

    expect(await listProjects()).toEqual([{ directory: "mid-write", id: null, title: null }])

    await writable.close()
    expect(await listProjects()).toEqual([{ directory: "mid-write", id: "my-story", title: "My Story" }])
  })

  it("keeps a project listed when its manifest cannot be looked up, rather than reading it as absent", async () => {
    await createProject("my-story", { manifestText: MANIFEST, scriptText: SCRIPT })

    const undo = failLookups("manifest.yaml")
    try {
      expect(await listProjects()).toEqual([{ directory: "my-story", id: null, title: null, unreadable: true }])
    } finally {
      undo()
    }

    expect(await listProjects()).toEqual([{ directory: "my-story", id: "my-story", title: "My Story" }])
  })

  it("reads a manifest again when the first read fails, so a store landing mid-read costs the row nothing", async () => {
    await createProject("my-story", { manifestText: MANIFEST, scriptText: SCRIPT })

    const undo = failReads("manifest.yaml", 1)
    try {
      expect(await listProjects()).toEqual([{ directory: "my-story", id: "my-story", title: "My Story" }])
    } finally {
      undo()
    }
  })

  it("tells a manifest it could not read from one that does not parse", async () => {
    await createProject("my-story", { manifestText: MANIFEST, scriptText: SCRIPT })

    const undo = failReads("manifest.yaml")
    try {
      expect(await listProjects()).toEqual([{ directory: "my-story", id: null, title: null, unreadable: true }])
    } finally {
      undo()
    }
  })

  it("reports a directory and a manifest id that disagree, and rewrites neither", async () => {
    const root = await storeRoot(SCRATCH)
    await writeFile(root, "projects/old-name/manifest.yaml", MANIFEST)
    await writeFile(root, "projects/old-name/script.yaml", SCRIPT)

    expect(await listProjects()).toEqual([{ directory: "old-name", id: "my-story", title: "My Story" }])
    expect(await readText(root, "projects/old-name/manifest.yaml")).toBe(MANIFEST)
  })

  it("refuses an id that cannot name a directory", async () => {
    await expect(mintProject("MyStory", "My Story")).rejects.toThrow(/a-z/)
    await expect(mintProject("con", "Con")).rejects.toThrow(/reserved device name/)
    await expect(mintProject("..", "Dots")).rejects.toThrow(/a-z/)
    await expect(mintProject("", "Nameless")).rejects.toThrow(/a-z/)

    expect(await listProjects()).toEqual([])
  })

  it("mints a project that parses clean, under the title it was given", async () => {
    await mintProject("fresh", "A Fresh Start")

    const { manifestText, scriptText } = await readProject("fresh")
    const [manifest, manifestErrors] = parseManifest(manifestText)
    expect(manifestErrors).toEqual([])
    if (manifest === null) throw new Error("the minted manifest does not parse")
    expect(manifest.id).toBe("fresh")
    expect(manifest.title).toBe("A Fresh Start")
    expect(YamlParser.parseStory(scriptText, manifest)[1]).toEqual([])
    expect(YamlParser.parseStory(scriptText, manifest)[0].commands.length).toBeGreaterThan(0)
  })

  it("mints a manifest that parses for every id the schema accepts", async () => {
    for (const id of ["true", "false", "null", "no", "on", "y"]) {
      await mintProject(id, `Project ${id}`)
      const [manifest, errors] = parseManifest((await readProject(id)).manifestText)
      expect(errors).toEqual([])
      expect(manifest?.id).toBe(id)
    }
  })

  it("mints a manifest that parses for a title with YAML in it", async () => {
    await mintProject("quoted", 'He said: "hi"\nand left')

    const [manifest, errors] = parseManifest((await readProject("quoted")).manifestText)
    expect(errors).toEqual([])
    expect(manifest?.title).toBe('He said: "hi"\nand left')
  })

  it("writes each buffer on its own", async () => {
    await createProject("my-story", { manifestText: MANIFEST, scriptText: SCRIPT })

    await writeScript("my-story", "story:\n  - Edited\n")
    await writeManifest("my-story", MANIFEST + "actors:\n  A: {}\n")

    const files = await readProject("my-story")
    expect(files.scriptText).toBe("story:\n  - Edited\n")
    expect(files.manifestText).toContain("actors:")
  })

  it("removes the tree on delete, and stops listing the project", async () => {
    await createProject("my-story", { manifestText: MANIFEST, scriptText: SCRIPT })
    const root = await storeRoot(SCRATCH)
    await writeFile(root, "projects/my-story/assets/backgrounds/a.png", "not really a png")

    await deleteProject("my-story")

    expect(await listProjects()).toEqual([])
    await expect(readProject("my-story")).rejects.toThrow()
  })

  it("round-trips the editor's own bookkeeping", async () => {
    const state = {
      lastOpened: { "my-story": "2026-09-05T10:00:00.000Z" },
      created: { "my-story": "2026-09-01T09:00:00.000Z" },
      exported: { "my-story": "2026-09-06T11:02:31.000Z" },
    }
    await writeEditorState(state)

    expect(await readEditorState()).toEqual(state)
  })

  it("dates a project as it is created, whichever way it was put into the store", async () => {
    await mintProject("minted", "Minted")
    await createProject("given", { manifestText: MANIFEST, scriptText: SCRIPT })

    const { created } = await readEditorState()
    expect(Object.keys(created ?? {}).sort()).toEqual(["given", "minted"])
    expect(new Date(created?.minted ?? "").getTime()).toBeLessThanOrEqual(Date.now())
  })

  it("forgets a deleted project, so the next one to reuse the id does not inherit its date", async () => {
    await mintProject("my-story", "My Story")
    await recordOpened("my-story")
    const first = (await readEditorState()).created?.["my-story"]

    await deleteProject("my-story")
    await forgetProject("my-story")
    expect(await readEditorState()).toEqual({ lastOpened: {}, created: {}, exported: {} })

    await mintProject("my-story", "Someone Else's")
    expect((await readEditorState()).created?.["my-story"]).not.toBe(first)
  })

  it("notes when a project was opened, without dropping what it already knew", async () => {
    await mintProject("my-story", "My Story")
    await mintProject("other-story", "Other Story")
    await recordOpened("my-story")
    await recordOpened("other-story")

    const { lastOpened, created } = await readEditorState()
    expect(Object.keys(lastOpened ?? {}).sort()).toEqual(["my-story", "other-story"])
    expect(Object.keys(created ?? {}).sort()).toEqual(["my-story", "other-story"])
    expect(new Date(lastOpened?.["my-story"] ?? "").getTime()).toBeLessThanOrEqual(Date.now())
  })

  it("reads a missing or unparseable editor.yaml as empty rather than throwing", async () => {
    const empty = { lastOpened: {}, created: {}, exported: {} }
    expect(await readEditorState()).toEqual(empty)

    const root = await storeRoot(SCRATCH)
    await writeFile(root, "editor.yaml", "lastOpened: [unclosed\n")
    expect(await readEditorState()).toEqual(empty)

    await writeFile(root, "editor.yaml", "lastOpened: 7\n")
    expect(await readEditorState()).toEqual(empty)
  })

  it("discards the shape tranche 1 wrote rather than migrating it", async () => {
    await writeFile(await storeRoot(SCRATCH), "editor.yaml", "lastOpened: my-story\n")

    expect(await readEditorState()).toEqual({ lastOpened: {}, created: {}, exported: {} })
  })

  it("keeps one unreadable entry from costing the rest", async () => {
    await writeFile(
      await storeRoot(SCRATCH),
      "editor.yaml",
      "lastOpened:\n  good: 2026-09-05T10:00:00.000Z\n  bad: 7\n"
    )

    expect(await readEditorState()).toEqual({
      lastOpened: { good: "2026-09-05T10:00:00.000Z" },
      created: {},
      exported: {},
    })
  })

  it("keeps editor.yaml outside projects/, so it cannot travel in an export", async () => {
    await createProject("my-story", { manifestText: MANIFEST, scriptText: SCRIPT })
    await recordOpened("my-story")

    expect(await listProjects()).toEqual([{ directory: "my-story", id: "my-story", title: "My Story" }])
    expect(await readText(await storeRoot(SCRATCH), "editor.yaml")).toContain("lastOpened")
  })
})
