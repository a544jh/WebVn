import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { bootEditor, BootedEditor } from "../../src/editorBoot"
import { createProject, readProject } from "../../src/storage/projectStore"
import { manifestNaming } from "../helpers/testManifest"
import { clearOpfsStore } from "../helpers/opfs"
import {
  advanceVn,
  createVnRoot,
  nextStop,
  releaseStoredEditorLock,
  settle,
  sleep,
  textBoxText,
  typeCharacter,
  waitFor,
} from "../helpers/vnHarness"

const SCRATCH = "test-scratch-close-project"

const A = "close-test-a"
const B = "close-test-b"

const SCRIPT = "story:\n  - First line\n  - Second line\n"

const MUSICAL_MANIFEST = `formatVersion: 1
id: ${"close-test-a"}
title: With Music
audioAssets:
  theme: bgm/theme.ogg
`

// The editor loads unanimated, so without a line before it the boot would walk past the `bg` and never pan.
const PANNING_SCRIPT = `story:
  - Before the pan
  - bg:
      image: "#123456"
      transition: fade
      duration: 0
      pan:
        from: [0, 0, 100, 100]
        to: [0, 0, 2000, 2000]
        duration: 10000
  - Panning
`

const MUSICAL_SCRIPT = `story:
  - Before the music
  - bgm:
      audio: theme
  - Playing
`

const heldLockNames = async (): Promise<string[]> =>
  ((await navigator.locks.query()).held ?? []).map((info) => info.name ?? "")

let root: HTMLDivElement
let editorRoot: HTMLDivElement
let panelRoot: HTMLElement
let labelPanelRoot: HTMLElement

interface OpenProject extends BootedEditor {
  root: HTMLDivElement
  editorRoot: HTMLDivElement
  panelRoot: HTMLElement
}

const open = async (directory: string): Promise<OpenProject> => {
  const booted = await bootEditor(
    { vnDiv: root, vnEditorDiv: editorRoot, vnAssetPanelDiv: panelRoot, vnLabelPanelDiv: labelPanelRoot },
    directory
  )
  if (booted.kind === "refused") throw new Error("the editor refused to boot: " + booted.reason)
  const firstStop = nextStop(booted.renderer, booted.player)
  await booted.openProject()
  await firstStop
  opened = { ...booted, root, editorRoot, panelRoot }
  return opened
}

let played: HTMLMediaElement[]
let paused: HTMLMediaElement[]
const realPlay = HTMLMediaElement.prototype.play
const realPause = HTMLMediaElement.prototype.pause

let opened: OpenProject | null = null

afterEach(async () => {
  HTMLMediaElement.prototype.play = realPlay
  HTMLMediaElement.prototype.pause = realPause
  await opened?.close()
  opened = null
})

beforeEach(async () => {
  played = []
  paused = []
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    played.push(this)
    return Promise.resolve()
  }
  HTMLMediaElement.prototype.pause = function (this: HTMLMediaElement) {
    paused.push(this)
  }

  await releaseStoredEditorLock()
  await clearOpfsStore(SCRATCH)
  await createProject(A, { manifestText: manifestNaming(A), scriptText: SCRIPT })
  await createProject(B, { manifestText: manifestNaming(B), scriptText: SCRIPT })

  root = createVnRoot({ actions: true })
  editorRoot = document.createElement("div")
  panelRoot = document.createElement("div")
  labelPanelRoot = document.createElement("div")
  document.body.append(editorRoot, panelRoot, labelPanelRoot)
})

describe("closing a project", () => {
  it("stops the music", async () => {
    await createProject(A, { manifestText: MUSICAL_MANIFEST, scriptText: MUSICAL_SCRIPT })
    const booted = await open(A)
    const loader = booted.renderer["audioLoader"] as unknown as { assets: Record<string, HTMLAudioElement> }
    loader.assets["assets/audio/bgm/theme.ogg"] = new Audio()

    await advanceVn(booted)
    expect(played).toHaveLength(1)
    expect(paused).toHaveLength(0)

    await booted.close()

    expect(paused).toEqual(played)
  })

  it("releases the lock, so the same project can be opened again", async () => {
    const booted = await open(A)
    expect(await heldLockNames()).toContain(`vn-project-${A}`)

    await booted.close()

    expect(await heldLockNames()).not.toContain(`vn-project-${A}`)
    const again = await open(A)
    expect(again.directory).toBe(A)
    await again.close()
  })

  it("writes what was typed but not yet stored", async () => {
    const booted = await open(A)
    typeCharacter(booted, "  - Typed and closed straight away\n")

    await booted.close()

    expect((await readProject(A)).scriptText).toContain("Typed and closed straight away")
  })

  it("stops answering the page's flush events", async () => {
    const booted = await open(A)
    await booted.close()

    booted.storing.changed("script", "story:\n  - Text from a storer that was stopped\n")

    editorRoot.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
    window.dispatchEvent(new Event("pagehide"))
    await asHiddenDocument(() => document.dispatchEvent(new Event("visibilitychange")))
    await sleep(100)

    expect((await readProject(A)).scriptText).toBe(SCRIPT)
  })

  it("opens a project on the newest text after switching away and back", async () => {
    const a = await open(A)
    typeCharacter(a, "  - Typed into A\n")
    await a.close()

    const b = await open(B)
    typeCharacter(b, "  - Typed into B\n")
    await b.close()

    const again = await open(A)
    await sleep(100)

    expect((await readProject(A)).scriptText).toContain("Typed into A")
    expect((await readProject(A)).scriptText).not.toContain("Typed into B")
    expect(again.editor.getScript()).toContain("Typed into A")
    await again.close()
  })

  it("stops answering the keyboard", async () => {
    const booted = await open(A)
    await advanceVn(booted)
    expect(textBoxText(root)).toBe("Second line")

    await booted.close()
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }))
    await settle()

    expect(booted.player.state.commandIndex).toBe(2)
  })

  it("cancels autoplay and skip mode", async () => {
    const booted = await open(A)
    await advanceVn(booted)
    booted.renderer.undo()
    await settle()

    booted.renderer.enableAutoplay()
    booted.renderer.enterSkipMode()
    expect(booted.renderer.skipMode).toBe(true)
    const index = booted.player.state.commandIndex

    await booted.close()

    expect(booted.renderer.autoplayInterval).toBe(null)
    expect(booted.renderer.skipMode).toBe(false)
    await sleep(300)
    expect(booted.player.state.commandIndex).toBe(index)
  })

  it("stops asking for animation frames", async () => {
    // The pan keeps the render loop asking for frames. Without one, any teardown looks like it worked.
    await createProject(A, { manifestText: manifestNaming(A), scriptText: PANNING_SCRIPT })
    const booted = await open(A)
    await advanceVn(booted)

    const frames: number[] = []
    const realRaf = window.requestAnimationFrame
    window.requestAnimationFrame = (cb) => {
      frames.push(1)
      return realRaf(cb)
    }
    try {
      await waitFor("the pan to ask for frames", () => frames.length > 2)

      await booted.close()
      frames.length = 0
      await sleep(300)

      expect(frames).toHaveLength(0)
    } finally {
      window.requestAnimationFrame = realRaf
    }
  })

  it("paints nothing once it is closed, however late the caller arrives", async () => {
    const booted = await open(A)
    expect(textBoxText(root)).toBe("First line")

    await booted.close()
    const before = root.innerHTML

    booted.renderer.render(true)
    booted.renderer.loadStory(booted.player.state, true)
    await settle()

    expect(root.innerHTML).toBe(before)
    expect(textBoxText(root)).toBe(null)
  })

  it("leaves one editor and one vn when the same elements are remounted", async () => {
    const first = await open(A)
    await first.close()
    const second = await open(A)

    expect(editorRoot.querySelectorAll(".CodeMirror").length).toBe(1)
    expect(root.querySelectorAll("#vn-actions").length).toBe(1)
    expect(root.querySelectorAll("#vn-sprite-renderer").length).toBe(1)
    expect(root.querySelectorAll("#vn-background-renderer").length).toBe(1)
    expect(root.querySelectorAll(".vn-arrow").length).toBe(1)

    root.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await settle()
    expect(textBoxText(root)).toBe("Second line")

    await second.close()
  })

  it("leaves the action bar working after a remount", async () => {
    const first = await open(A)
    await first.close()
    const second = await open(A)
    await advanceVn(second)
    expect(textBoxText(root)).toBe("Second line")
    ;(root.querySelector(".vn-action-back") as HTMLElement).click()
    await settle()

    expect(textBoxText(root)).toBe("First line")
    await second.close()
  })
})

const asHiddenDocument = async (fire: () => void): Promise<void> => {
  const original = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState")
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
  try {
    fire()
  } finally {
    delete (document as unknown as Record<string, unknown>).visibilityState
    if (original !== undefined) Object.defineProperty(Document.prototype, "visibilityState", original)
  }
}
