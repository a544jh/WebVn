import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AppShell } from "../../src/AppShell"
import { SCENE_HEIGHT, SCENE_WIDTH, clearSaves, releaseStoredEditorLock, settle, waitFor } from "../helpers/vnHarness"
import { createProject, readEditorState } from "../../src/storage/projectStore"
import { takeProjectLock } from "../../src/storage/projectLock"
import { clearOpfsStore, failReads } from "../helpers/opfs"
import { fakeNavigation, FakeNavigation } from "../helpers/navigation"
import { NO_DEMO } from "../helpers/picker"

const SCRATCH = "test-scratch-app-shell"

// Mounted over src/index.html's own markup, `hidden` session included: a renderer built while hidden measures
// zero, and the other suites mount on a visible body where that cannot show.

const DIRECTORY = "shell-test-story"

const MANIFEST = `formatVersion: 1
id: ${DIRECTORY}
title: Shell Test
`

const SCRIPT = `story:
  - bg:
      image: "#123456"
      transition: fade
      duration: 0
  - A line
`

let elements: {
  pickerDiv: HTMLDivElement
  sessionDiv: HTMLDivElement
  vnDiv: HTMLDivElement
  vnEditorDiv: HTMLDivElement
  vnAssetPanelDiv: HTMLDivElement
  vnLabelPanelDiv: HTMLDivElement
}

const mountPage = (): void => {
  clearSaves(DIRECTORY)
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

let navigation: FakeNavigation

const newShell = (url: string | null = null): AppShell => {
  navigation = fakeNavigation(url)
  shell = new AppShell(elements, { onOpen: () => undefined, onClose: () => undefined, navigation, demoFolder: NO_DEMO })
  return shell
}

const backgroundCanvas = (): HTMLCanvasElement | null => elements.vnDiv.querySelector("#vn-background-renderer")

// A session is set before its buffers are filled, so getSession() alone does not mean the story has loaded.
const storyLoaded = (shell: AppShell): boolean => (shell.getSession()?.player.state.commandIndex ?? 0) > 0

// An untouched canvas reads [0, 0, 0, 0], so alpha is what says whether anything was drawn.
const pixel = (): number[] => {
  const canvas = backgroundCanvas()
  if (canvas === null) return [0, 0, 0, 0]
  const ctx = canvas.getContext("2d")
  if (ctx === null) throw new Error("no 2d context")
  return [...ctx.getImageData(SCENE_WIDTH / 2, SCENE_HEIGHT / 2, 1, 1).data]
}

const pickerRows = (): HTMLButtonElement[] =>
  [...elements.pickerDiv.querySelectorAll(".vn-picker-open")] as HTMLButtonElement[]

const refusalText = (): string | null => elements.pickerDiv.querySelector(".vn-picker-refusal")?.textContent ?? null

let shell: AppShell | null = null

beforeEach(async () => {
  await releaseStoredEditorLock()
  await clearOpfsStore(SCRATCH)
  await createProject(DIRECTORY, { manifestText: MANIFEST, scriptText: SCRIPT })
  mountPage()
})

afterEach(async () => {
  await shell?.settled()
  await shell?.getSession()?.close()
  shell = null
})

describe("swapping between the picker and a project", () => {
  it("builds the renderer into a laid-out stage, so the scene has a size", async () => {
    const shell = newShell()
    await shell.start()

    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))

    expect(backgroundCanvas()?.width).toBe(SCENE_WIDTH)
    expect(backgroundCanvas()?.height).toBe(SCENE_HEIGHT)
  })

  it("paints the background it was given", async () => {
    const shell = newShell()
    await shell.start()

    pickerRows()[0].click()
    // An unanimated background render finishes before it paints, so poll for the colour.
    await waitFor("the background to be painted #123456", () => pixel().join() === [0x12, 0x34, 0x56, 255].join())

    expect(pixel().slice(0, 3)).toEqual([0x12, 0x34, 0x56])
  })

  it("lays the stage out again on a second open, not only the first", async () => {
    const shell = newShell()
    await shell.start()
    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))

    await shell.backToProjects()
    expect(elements.sessionDiv.hidden).toBe(true)
    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))

    expect(backgroundCanvas()?.width).toBe(SCENE_WIDTH)
  })

  it("shows the session while a project is open and the picker when it is not", async () => {
    const shell = newShell()
    await shell.start()
    expect(elements.pickerDiv.hidden).toBe(false)
    expect(elements.sessionDiv.hidden).toBe(true)

    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))
    expect(elements.pickerDiv.hidden).toBe(true)
    expect(elements.sessionDiv.hidden).toBe(false)

    await shell.backToProjects()
    expect(elements.pickerDiv.hidden).toBe(false)
    expect(elements.sessionDiv.hidden).toBe(true)
  })

  it("puts the author back on the picker when the project is open in another tab", async () => {
    const held = await takeProjectLock(DIRECTORY)
    if (held === null) throw new Error("the lock was already held before the test started")

    const shell = newShell()
    await shell.start()
    pickerRows()[0].click()
    // Not `pickerDiv.hidden`: the session is revealed only for an instant, which a poll misses.
    await waitFor("the refusal banner", () => elements.pickerDiv.querySelector(".vn-picker-refusal") !== null)

    expect(elements.pickerDiv.hidden).toBe(false)
    expect(elements.sessionDiv.hidden).toBe(true)
    expect(elements.pickerDiv.querySelector(".vn-picker-refusal")?.textContent).toContain("another tab")
    expect(shell.getSession()).toBe(null)
    await held.release()
  })

  it("puts the author back on the picker when the project cannot be read, and lets go of its lock", async () => {
    const shell = newShell()
    await shell.start()

    const undo = failReads("manifest.yaml")
    try {
      pickerRows()[0].click()
      await waitFor("the refusal banner", () => refusalText() !== null)
    } finally {
      undo()
    }

    expect(refusalText()).toContain("could not be read")
    expect(elements.pickerDiv.hidden).toBe(false)
    expect(elements.sessionDiv.hidden).toBe(true)
    expect(navigation.pushed).toEqual([])
    expect((await readEditorState()).lastOpened).toEqual({})

    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))
  })

  it("does nothing on a Back to projects with no project open", async () => {
    const shell = newShell()
    await shell.start()

    await shell.backToProjects()
    await settle()

    expect(elements.pickerDiv.hidden).toBe(false)
  })
})

describe("the picker's own work takes a turn in the queue", () => {
  it("holds a navigation until the work is done, rather than swapping the view out from under it", async () => {
    const shell = newShell()
    await shell.start()

    let release = (): void => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    let finished = false
    void shell.inTurn(async () => {
      await held
      finished = true
    })

    navigation.go(DIRECTORY)
    await settle()

    expect(shell.getSession()).toBeNull()
    expect(elements.pickerDiv.hidden).toBe(false)

    release()
    await waitFor("the navigation to take its turn", () => shell.getSession() !== null)
    expect(finished).toBe(true)
  })
})

describe("the open project in the URL", () => {
  it("opens what the URL names, without the author picking it", async () => {
    const shell = newShell(DIRECTORY)
    await shell.start()
    await waitFor("the story to be loaded", () => storyLoaded(shell))

    expect(shell.getSession()?.directory).toBe(DIRECTORY)
    expect(elements.sessionDiv.hidden).toBe(false)
    expect(backgroundCanvas()?.width).toBe(SCENE_WIDTH)
  })

  it("enters the picker on a bare URL, which is still the front door", async () => {
    const shell = newShell()
    await shell.start()

    expect(shell.getSession()).toBe(null)
    expect(elements.pickerDiv.hidden).toBe(false)
    expect(pickerRows().length).toBe(1)
  })

  it("records the project the author opened, and the picker they went back to", async () => {
    const shell = newShell()
    await shell.start()

    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))
    expect(navigation.current()).toBe(DIRECTORY)

    await shell.backToProjects()
    expect(navigation.current()).toBe(null)
    expect(navigation.pushed).toEqual([DIRECTORY, null])
  })

  it("puts the project down when the browser goes back to the picker", async () => {
    const shell = newShell()
    await shell.start()
    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))

    navigation.go(null)
    await waitFor("the picker", () => shell.getSession() === null && elements.pickerDiv.hidden === false)

    expect(elements.sessionDiv.hidden).toBe(true)
    const lock = await takeProjectLock(DIRECTORY)
    expect(lock).not.toBe(null)
    await lock?.release()
  })

  it("does not push an entry for a navigation it is reacting to", async () => {
    const shell = newShell()
    await shell.start()
    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))

    navigation.go(null)
    await waitFor("the picker", () => shell.getSession() === null)

    expect(navigation.pushed).toEqual([DIRECTORY])
  })

  it("opens the project again when the browser goes forward to it", async () => {
    const shell = newShell()
    await shell.start()
    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))
    navigation.go(null)
    await waitFor("the picker", () => shell.getSession() === null && pickerRows().length === 1)

    navigation.go(DIRECTORY)
    await waitFor("the story to be loaded again", () => storyLoaded(shell))

    expect(shell.getSession()?.directory).toBe(DIRECTORY)
    expect(backgroundCanvas()?.width).toBe(SCENE_WIDTH)
  })

  it("collapses a back-and-forward burst instead of closing and reopening", async () => {
    const shell = newShell()
    await shell.start()
    pickerRows()[0].click()
    await waitFor("the story to be loaded", () => storyLoaded(shell))
    const before = shell.getSession()

    navigation.go(null)
    navigation.go(DIRECTORY)
    await settle()

    expect(shell.getSession()).toBe(before)
    expect(elements.sessionDiv.hidden).toBe(false)
    expect(backgroundCanvas()?.width).toBe(SCENE_WIDTH)
    expect(navigation.current()).toBe(DIRECTORY)
  })

  it("says so and clears the URL when the link names no project", async () => {
    const shell = newShell("a-project-that-was-deleted")
    await shell.start()
    await waitFor("the refusal banner", () => refusalText() !== null)

    expect(refusalText()).toContain("a-project-that-was-deleted")
    expect(shell.getSession()).toBe(null)
    expect(elements.pickerDiv.hidden).toBe(false)
    expect(navigation.current()).toBe(null)
    expect(navigation.pushed).toEqual([])
  })

  it("says so for a link that names something no directory could be called", async () => {
    const shell = newShell("..")
    await shell.start()
    await waitFor("the refusal banner", () => refusalText() !== null)

    expect(shell.getSession()).toBe(null)
    expect(navigation.current()).toBe(null)
    const lock = await takeProjectLock("..")
    expect(lock).not.toBe(null)
    await lock?.release()
  })

  it("says so and clears the URL when the link names a project another tab holds", async () => {
    const held = await takeProjectLock(DIRECTORY)
    if (held === null) throw new Error("the lock was already held before the test started")

    const shell = newShell(DIRECTORY)
    await shell.start()
    await waitFor("the refusal banner", () => refusalText() !== null)

    expect(refusalText()).toContain("another tab")
    expect(shell.getSession()).toBe(null)
    expect(navigation.current()).toBe(null)
    await held.release()
  })

  it("leaves a project that would not open holding nothing", async () => {
    const shell = newShell("a-project-that-was-deleted")
    await shell.start()
    await waitFor("the refusal banner", () => refusalText() !== null)

    const lock = await takeProjectLock("a-project-that-was-deleted")
    expect(lock).not.toBe(null)
    await lock?.release()
  })
})
