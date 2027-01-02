import { beforeEach, describe, expect, it } from "vitest"
import { backgroundFilePath } from "../../src/domRenderer/assetPaths"
import { STORE_DEBOUNCE_MS } from "../../src/storage/ProjectStoring"
import { createProject, readProject, writeProjectFile } from "../../src/storage/projectStore"
import { clearOpfsStore, storedManifest } from "../helpers/opfs"
import {
  SCENE_HEIGHT,
  SCENE_WIDTH,
  advanceVn,
  blurEditor,
  nextFrame,
  editorTab,
  markedLines,
  sleep,
  startEditorFromStore,
  storeStateOf,
  textBoxText,
  typeCharacter,
  typeManifest,
  waitFor,
} from "../helpers/vnHarness"

const SCRATCH = "test-scratch-editor-storage"

const MANIFEST = `formatVersion: 1
id: my-story
title: My Story
backgrounds:
  classroom: a.png
`

const SCRIPT = `story:
  - The stored first line
  - The stored second line
`

const pastDebounce = (): Promise<void> => sleep(STORE_DEBOUNCE_MS + 300)

const storeMyStory = async (manifestText = MANIFEST, scriptText = SCRIPT): Promise<void> => {
  await createProject("my-story", { manifestText, scriptText })
}

beforeEach(async () => {
  await clearOpfsStore(SCRATCH)
})

describe("the editor over the project store", () => {
  it("mounts the story that was in the store, not one compiled into the bundle", async () => {
    await storeMyStory()

    const started = await startEditorFromStore("my-story")

    expect(started.directory).toBe("my-story")
    expect(textBoxText(started.root)).toBe("The stored first line")
    await advanceVn(started)
    expect(textBoxText(started.root)).toBe("The stored second line")
  })

  it("writes an edited script buffer back to the store", async () => {
    await storeMyStory()
    const started = await startEditorFromStore("my-story")

    typeCharacter(started, "  - A line typed by the author\n")
    await pastDebounce()

    expect((await readProject("my-story")).scriptText).toContain("A line typed by the author")
  })

  it("does not write back the project it just read", async () => {
    await storeMyStory()
    const started = await startEditorFromStore("my-story")

    expect(storeStateOf(started.editorRoot)).toBe("stored")
    await pastDebounce()
    expect((await readProject("my-story")).scriptText).toBe(SCRIPT)
  })

  it("stores a manifest that does not parse, rather than gating the write on the parse", async () => {
    await storeMyStory()
    const started = await startEditorFromStore("my-story")

    typeManifest(started, "formatVersion: 1\nid: [unclosed\n")
    await pastDebounce()

    expect((await readProject("my-story")).manifestText).toBe("formatVersion: 1\nid: [unclosed\n")
  })

  it("opens a project whose stored manifest does not parse, and says so", async () => {
    await storeMyStory("formatVersion: 1\nid: [unclosed\n")

    const started = await startEditorFromStore("my-story")

    expect(textBoxText(started.root)).toBe("The stored first line")
    expect(started.editor.isManifestValid()).toBe(false)
    editorTab(started.editorRoot, "manifest").click()
    expect(markedLines(started.editorRoot).length).toBeGreaterThan(0)
  })

  it("goes unstored on a keystroke and stored once the write resolves", async () => {
    await storeMyStory()
    const started = await startEditorFromStore("my-story")
    expect(storeStateOf(started.editorRoot)).toBe("stored")

    typeCharacter(started, "  - One more line\n")
    expect(storeStateOf(started.editorRoot)).toBe("unstored")

    await pastDebounce()
    expect(storeStateOf(started.editorRoot)).toBe("stored")
  })

  it("stores a write the author did not type at once, and never calls it unstored", async () => {
    await storeMyStory()
    const started = await startEditorFromStore("my-story")

    const states: string[] = []
    started.editor.onManifestSettledCallbacks.push(() => states.push(storeStateOf(started.editorRoot) ?? ""))
    await started.editor.declareAsset({ kind: "background", id: "cliffs", file: "cliffs.png" })

    await waitFor("the declaration to reach the store", async () =>
      ((await storedManifest("my-story")) ?? "").includes("cliffs: cliffs.png")
    )
    expect(storeStateOf(started.editorRoot)).toBe("stored")
    expect(states).not.toContain("unstored")
  })

  it("flushes what is pending when the editor loses focus", async () => {
    await storeMyStory()
    const started = await startEditorFromStore("my-story")

    typeCharacter(started, "  - Typed then blurred\n")
    await blurEditor(started)
    await sleep(100)

    expect((await readProject("my-story")).scriptText).toContain("Typed then blurred")
    expect(storeStateOf(started.editorRoot)).toBe("stored")
  })

  it("paints a background whose bytes come out of the store and not off the network", async () => {
    const bgColor = [155, 89, 182]
    const script = "story:\n  - bg:\n      image: classroom\n      transition: fade\n      duration: 0\n  - Painted\n"
    await storeMyStory(MANIFEST, script)
    await writeProjectFile("my-story", backgroundFilePath("a.png"), await solidPng(bgColor))

    const started = await startEditorFromStore("my-story")

    expect(textBoxText(started.root)).toBe("Painted")
    // An unanimated background render resolves while its draw is still queued on the next frame.
    await nextFrame()
    expect(paintedBackground(started.root)).toEqual(bgColor)
  })
})

const solidPng = async (color: number[]): Promise<Blob> => {
  const canvas = document.createElement("canvas")
  canvas.width = SCENE_WIDTH
  canvas.height = SCENE_HEIGHT
  const ctx = canvas.getContext("2d")
  if (ctx === null) throw new Error("No 2d canvas context")
  ctx.fillStyle = `rgb(${color.join(",")})`
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob === null ? reject(new Error("no blob")) : resolve(blob)))
  )
}

const paintedBackground = (root: HTMLDivElement): number[] => {
  const canvas = root.querySelector("#vn-background-renderer") as HTMLCanvasElement
  const ctx = canvas.getContext("2d")
  if (ctx === null) throw new Error("No 2d canvas context")
  return [...ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data].slice(0, 3)
}
