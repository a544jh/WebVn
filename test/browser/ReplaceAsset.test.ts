import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createProject, readProjectFile, writeProjectFile } from "../../src/storage/projectStore"
import { clearOpfsStore } from "../helpers/opfs"
import {
  blurEditor,
  editorTab,
  liveSprites,
  markedLines,
  releaseStoredEditorLock,
  SCENE_HEIGHT,
  SCENE_WIDTH,
  StartedEditor,
  startEditorFromStore,
  typeManifest,
  waitFor,
} from "../helpers/vnHarness"

// Store-backed throughout: only a real resolver over real files has the cache a replace must get past.

const SCRATCH = "replace-asset-suite"
const PROJECT = "replace-asset-project"

const MANIFEST = `formatVersion: 1
id: replace-asset
title: Replace Asset
backgrounds:
  cliffs: cliffs.png
  storm: storm.png
actors:
  A1:
    sprites:
      idle: idle.png
`

const SCRIPT = `story:
  - bg:
      image: cliffs
      transition: fade
      duration: 0
  - show:
      actor: A1
      sprite: idle
  - A line.
`

// Scene-sized, because a background draws at its image's own size and the test samples the middle pixel.
const pngOf = async (r: number, g: number, b: number): Promise<Blob> => {
  const canvas = document.createElement("canvas")
  canvas.width = SCENE_WIDTH
  canvas.height = SCENE_HEIGHT
  const context = canvas.getContext("2d")
  if (context === null) throw new Error("no 2d context")
  context.fillStyle = `rgb(${r}, ${g}, ${b})`
  context.fillRect(0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
  if (blob === null) throw new Error("toBlob gave nothing")
  return blob
}

const fileOf = async (name: string, blob: Blob): Promise<File> => new File([await blob.arrayBuffer()], name)

const row = (started: StartedEditor, key: string): HTMLElement =>
  started.panelRoot.querySelector(`.vn-asset-row[data-vn-asset="${key}"]`) as HTMLElement

const replaceControl = (started: StartedEditor, key: string): HTMLButtonElement =>
  row(started, key).querySelector(".vn-asset-replace") as HTMLButtonElement

const previewControl = (started: StartedEditor, key: string): HTMLButtonElement | null =>
  row(started, key).querySelector(".vn-asset-preview")

const pickInto = (started: StartedEditor, key: string, file: File): void => {
  const input = row(started, key).querySelector(".vn-asset-replace-input") as HTMLInputElement
  const transfer = new DataTransfer()
  transfer.items.add(file)
  input.files = transfer.files
  input.dispatchEvent(new Event("change"))
}

const waitForNotice = async (): Promise<HTMLDialogElement> => {
  await waitFor("a notice to open", () => document.querySelector("dialog.vn-dialog") !== null)
  return document.querySelector("dialog.vn-dialog") as HTMLDialogElement
}

// Samples the canvas, since the loader can hold the new image while the scene still shows the old one.
const stagePixel = (started: StartedEditor): [number, number, number] | null => {
  const canvas = started.root.querySelector("#vn-background-renderer") as HTMLCanvasElement | null
  const context = canvas?.getContext("2d")
  if (canvas === null || context === null || context === undefined) return null
  const [r, g, b] = context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data
  return [r, g, b]
}

const stageShows = (started: StartedEditor, colour: [number, number, number]): boolean => {
  const pixel = stagePixel(started)
  return pixel !== null && pixel.every((channel, i) => Math.abs(channel - colour[i]) <= 2)
}

const showsColour = async (url: string, colour: [number, number, number]): Promise<boolean> => {
  try {
    const pixel = await pixelOf(url)
    return pixel.every((channel, i) => Math.abs(channel - colour[i]) <= 2)
  } catch (e) {
    return false
  }
}

const pixelOf = async (src: string): Promise<[number, number, number]> => {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement("canvas")
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext("2d")
  if (context === null) throw new Error("no 2d context")
  context.drawImage(image, 0, 0, 1, 1)
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data
  return [r, g, b]
}

let opened: string[]
const realOpen = window.open

beforeEach(async () => {
  await releaseStoredEditorLock()
  await clearOpfsStore(SCRATCH)
  await createProject(PROJECT, { manifestText: MANIFEST, scriptText: SCRIPT })
  await writeProjectFile(PROJECT, "assets/backgrounds/cliffs.png", await pngOf(255, 0, 0))
  await writeProjectFile(PROJECT, "assets/sprites/A1/idle.png", await pngOf(0, 255, 255))

  opened = []
  window.open = (url) => {
    opened.push(String(url))
    return null
  }
})

afterEach(() => {
  window.open = realOpen
})

describe("replacing an asset", () => {
  it("writes the new bytes to the same path and leaves the manifest alone", async () => {
    const started = await startEditorFromStore(PROJECT)

    pickInto(started, "backgrounds/cliffs", await fileOf("whatever-they-called-it.png", await pngOf(0, 0, 255)))

    await waitFor("the new bytes to land under the same path", async () => {
      const url = URL.createObjectURL(await readProjectFile(PROJECT, "assets/backgrounds/cliffs.png"))
      const shows = await showsColour(url, [0, 0, 255])
      URL.revokeObjectURL(url)
      return shows
    })
    expect(started.editor.getManifestText()).toBe(MANIFEST)
  })

  it("shows the new image on the stage afterwards", async () => {
    const started = await startEditorFromStore(PROJECT)
    await waitFor("the stage to paint the original", () => stageShows(started, [255, 0, 0]))

    pickInto(started, "backgrounds/cliffs", await fileOf("cliffs.png", await pngOf(0, 0, 255)))

    await waitFor("the stage to paint the replacement", () => stageShows(started, [0, 0, 255]))
  })

  it("shows a replaced sprite's new bytes on the stage", async () => {
    const started = await startEditorFromStore(PROJECT)
    await waitFor("the sprite to be on screen", () => Object.keys(liveSprites(started.root)).length === 1)
    const before = liveSprites(started.root).A1.src
    await waitFor("the sprite to show its original bytes", () => showsColour(before, [0, 255, 255]))

    pickInto(started, "actors/A1/sprites/idle", await fileOf("idle.png", await pngOf(255, 255, 0)))

    await waitFor("the sprite element to be remade with the new bytes", async () => {
      const src = liveSprites(started.root).A1?.src
      return src !== undefined && src !== before && (await showsColour(src, [255, 255, 0]))
    })
  })

  it("clears the orange on a row whose file has arrived, and on the manifest gutter", async () => {
    const started = await startEditorFromStore(PROJECT)
    await waitFor("the missing file to be reported", () =>
      row(started, "backgrounds/storm").classList.contains("vn-asset-missing")
    )
    // Switched to, not typed into: setValue would take the boot's gutter markers with it.
    editorTab(started.editorRoot, "manifest").click()
    await waitFor("the gutter to carry the warning", () =>
      markedLines(started.editorRoot).some((line) => line.message.includes("assets/backgrounds/storm.png"))
    )

    pickInto(started, "backgrounds/storm", await fileOf("storm.png", await pngOf(0, 255, 0)))

    await waitFor("the row to clear", () => !row(started, "backgrounds/storm").classList.contains("vn-asset-missing"))
    expect(markedLines(started.editorRoot)).toEqual([])
  })

  it("says Add file on a missing asset and Replace file on one that is there", async () => {
    const started = await startEditorFromStore(PROJECT)
    await waitFor("the missing file to be reported", () =>
      row(started, "backgrounds/storm").classList.contains("vn-asset-missing")
    )

    expect(replaceControl(started, "backgrounds/storm").getAttribute("aria-label")).toBe("Add a file for storm")
    expect(replaceControl(started, "backgrounds/cliffs").getAttribute("aria-label")).toBe("Replace cliffs")

    pickInto(started, "backgrounds/storm", await fileOf("storm.png", await pngOf(0, 255, 0)))
    await waitFor(
      "the added file to turn the control into Replace",
      () => replaceControl(started, "backgrounds/storm").getAttribute("aria-label") === "Replace storm"
    )
  })

  it("refuses bytes that will not load as what the row declares, and writes nothing", async () => {
    const started = await startEditorFromStore(PROJECT)

    pickInto(started, "backgrounds/cliffs", new File(["not an image"], "cliffs.png", { type: "image/png" }))

    const notice = await waitForNotice()
    expect(notice.querySelector(".vn-dialog-title")?.textContent).toBe("The asset was not replaced")
    expect(notice.textContent).toContain(
      "cliffs.png is not an image this browser can show, so assets/backgrounds/cliffs.png was left as it was."
    )
    ;(notice.querySelector(".vn-dialog-confirm") as HTMLButtonElement).click()

    const url = URL.createObjectURL(await readProjectFile(PROJECT, "assets/backgrounds/cliffs.png"))
    expect(await showsColour(url, [255, 0, 0])).toBe(true)
    URL.revokeObjectURL(url)
  })

  it("says a file that is there but will not load won't load, and keeps it reachable", async () => {
    await writeProjectFile(PROJECT, "assets/backgrounds/storm.png", new Blob(["not an image"]))
    const started = await startEditorFromStore(PROJECT)

    await waitFor("the failed load to be reported", () =>
      row(started, "backgrounds/storm").classList.contains("vn-asset-missing")
    )
    await waitFor(
      "the row to say the file is there",
      () => replaceControl(started, "backgrounds/storm").getAttribute("aria-label") === "Replace storm"
    )
    expect((row(started, "backgrounds/storm").querySelector(".vn-asset-note") as HTMLElement).textContent).toBe(
      "won't load"
    )
    expect(previewControl(started, "backgrounds/storm")).not.toBeNull()
  })

  it("is disabled while the manifest does not parse, and says why", async () => {
    const started = await startEditorFromStore(PROJECT)
    expect(replaceControl(started, "backgrounds/cliffs").disabled).toBe(false)

    typeManifest(started, "formatVersion: 1\nid: replace-asset\ntitle: [\n")
    await blurEditor(started)

    await waitFor("the control to be gated", () => replaceControl(started, "backgrounds/cliffs").disabled)
    expect(replaceControl(started, "backgrounds/cliffs").title).toContain("manifest.yaml does not parse")
  })
})

describe("previewing an asset", () => {
  it("opens the file the stage is drawing", async () => {
    const started = await startEditorFromStore(PROJECT)

    ;(previewControl(started, "backgrounds/cliffs") as HTMLButtonElement).click()
    await waitFor("a tab to be opened", () => opened.length === 1)
    await waitFor("the opened file to be the one on the stage", () => showsColour(opened[0], [255, 0, 0]))
  })

  it("is not drawn on a missing asset, whose replace is", async () => {
    const started = await startEditorFromStore(PROJECT)
    await waitFor("the missing file to be reported", () =>
      row(started, "backgrounds/storm").classList.contains("vn-asset-missing")
    )

    expect(previewControl(started, "backgrounds/storm")).toBeNull()
    expect(replaceControl(started, "backgrounds/storm")).not.toBeNull()
    expect(previewControl(started, "backgrounds/cliffs")).not.toBeNull()
  })

  it("stays live while the manifest does not parse", async () => {
    const started = await startEditorFromStore(PROJECT)

    typeManifest(started, "formatVersion: 1\nid: replace-asset\ntitle: [\n")
    await blurEditor(started)

    await waitFor("the write controls to be gated", () => replaceControl(started, "backgrounds/cliffs").disabled)
    expect((previewControl(started, "backgrounds/cliffs") as HTMLButtonElement).disabled).toBe(false)
  })
})
