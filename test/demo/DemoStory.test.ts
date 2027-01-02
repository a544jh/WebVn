import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { VnPlayer } from "../../src/core/player"
import { VnPlayerState } from "../../src/core/state"
import { ErrorLevel } from "../../src/core/commands/Parser"
import { loadFromLocalStorage } from "../../src/core/save"
import { YamlParser } from "../../src/yamlParser/YamlParser"
import { demoManifest, demoYaml } from "../../src/demoStory"
import { DomRenderer } from "../../src/domRenderer/DomRenderer"
import { audioFilePath, backgroundFilePath, spriteFilePath } from "../../src/domRenderer/assetPaths"
import {
  boxText,
  clearSaves,
  createVnRoot,
  decisionItems,
  liveSprites,
  mountVn,
  nameTag,
  nextFrame,
  nextStop,
  SCENE_HEIGHT,
  SCENE_WIDTH,
  sleep,
  spriteElems,
  textBoxText,
} from "../helpers/vnHarness"

const FIRST_LINE = "Hello, This is WebVn - A fast visual novel engine for the modern web."
const FOX_LINE = new Array(6).fill("The quick brown fox jumps over the lazy dog.").join(" ")
const MULTILINE = "This is a\nMultiline\nNode\n"
const DECISION_QUESTION = "What decision are you going to make?"
const CLOSED = "<textbox closed>"

const OPTION_GOOD = "asd: asd (quoted string)"
const OPTION_BAD = "A bad one."

const BOX_SEPARATOR = " || "

const FF_WHEEE = "Wheee!"
const FF_APPENDED = "Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee (should be appended!)"
const FF_NEW_BOX = "I'm a new box"
const FF_ALSO_APPENDED = "That also has text appended to it!"
const FF_ANOTHER = "Yet another one!"
const FF_ACTOR_LINE = "Actors can talk too!"
const FF_BEFORE_CLEAR = "Not let's clear everything"
const FF_AFTER_CLEAR = "And a new box should appear now"
const FF_BACK_TO_ADV = "And back to ADV mode!"

const FF_BOX_A = [FF_WHEEE, FF_APPENDED].join("\n")
const FF_BOX_B = [FF_NEW_BOX, FF_ALSO_APPENDED].join("\n")
const FF_BOX_C = [FF_ANOTHER, FF_ACTOR_LINE].join("\n")
const FF_BOX_C_FULL = [FF_ANOTHER, FF_ACTOR_LINE, FF_BEFORE_CLEAR].join("\n")
const FF_BOX_D = [FF_AFTER_CLEAR, FF_BACK_TO_ADV].join("\n")

const FREEFORM_STOPS_FIRST_PASS = [
  FF_WHEEE,
  FF_BOX_A,
  [FF_BOX_A, FF_NEW_BOX].join(BOX_SEPARATOR),
  [FF_BOX_A, FF_BOX_B].join(BOX_SEPARATOR),
  [FF_BOX_A, FF_BOX_B, FF_ANOTHER].join(BOX_SEPARATOR),
  [FF_BOX_A, FF_BOX_B, FF_BOX_C].join(BOX_SEPARATOR),
  [FF_BOX_A, FF_BOX_B, FF_BOX_C_FULL].join(BOX_SEPARATOR),
  FF_AFTER_CLEAR,
  FF_BOX_D,
]

// `mode: freeform` keeps the insertion point, so the second pass opens where the first one ended.
const FF_MERGED = [FF_WHEEE, FF_APPENDED, FF_ANOTHER].join("\n")
const FF_MERGED_C = [FF_MERGED, FF_ACTOR_LINE].join("\n")
const FF_MERGED_FULL = [FF_MERGED_C, FF_BEFORE_CLEAR].join("\n")

const FREEFORM_STOPS_SECOND_PASS = [
  FF_WHEEE,
  FF_BOX_A,
  [FF_BOX_A, FF_NEW_BOX].join(BOX_SEPARATOR),
  [FF_BOX_A, FF_BOX_B].join(BOX_SEPARATOR),
  [FF_MERGED, FF_BOX_B].join(BOX_SEPARATOR),
  [FF_MERGED_C, FF_BOX_B].join(BOX_SEPARATOR),
  [FF_MERGED_FULL, FF_BOX_B].join(BOX_SEPARATOR),
  FF_AFTER_CLEAR,
  FF_BOX_D,
]

const actorScene = (freeformStops: string[]) => [
  "Here I am",
  "Just talking...",
  "And here I come",
  "Whee!",
  "Bye",
  "One sprite can be on screen many times at once - each show names its own id.",
  "And each is hidden by the id it was shown under.",
  "Bye bye, actors",
  "Let's enter freeform mode!",
  ...freeformStops,
  "Hello again!",
  "Let's try some jumps",
]

const STOPS_UP_TO_DECISION = [
  CLOSED,
  FIRST_LINE,
  FOX_LINE,
  "Wait for audio to stop",
  "Looping audio",
  "Another song...",
  "And now... Actors!",
  ...actorScene(FREEFORM_STOPS_FIRST_PASS),
  ...actorScene(FREEFORM_STOPS_SECOND_PASS),
  CLOSED,
  "This is a YAML anchor",
  DECISION_QUESTION,
]

const FIRST_ACTOR_LINE = STOPS_UP_TO_DECISION.indexOf("Here I am")
const LOOPED_ACTOR_LINE = STOPS_UP_TO_DECISION.lastIndexOf("Here I am")
const FREEFORM_START = STOPS_UP_TO_DECISION.indexOf(FF_WHEEE)
const DECISION_STOP = STOPS_UP_TO_DECISION.length - 1

const STOPS_AFTER_GOOD_CHOICE = [
  "More YAML quoting tests...",
  "2",
  "no",
  "Quoted",
  MULTILINE,
  "I'm just some random dude",
  "But I'm a defined actor",
  CLOSED,
  "Here I am",
]

const STOPS_AFTER_BAD_CHOICE = ["That was a bad choice.", "And here we go again...", "Here I am"]

const freeformBoxes = (root: HTMLDivElement): HTMLDivElement[] =>
  [...root.querySelectorAll("#vn-freeform-renderer .vn-freeform-textbox")] as HTMLDivElement[]

const freeformTexts = (root: HTMLDivElement): string[] => freeformBoxes(root).map(boxText)

const screenText = (root: HTMLDivElement): string => {
  const adv = textBoxText(root)
  if (adv !== null) return adv
  const boxes = freeformTexts(root)
  return boxes.length === 0 ? CLOSED : boxes.join(BOX_SEPARATOR)
}

const arrow = (root: HTMLDivElement): HTMLDivElement => root.querySelector(".vn-arrow") as HTMLDivElement

const skipAction = (root: HTMLDivElement): HTMLDivElement => root.querySelector(".vn-action-skip") as HTMLDivElement

const bgCanvas = (root: HTMLDivElement): HTMLCanvasElement =>
  root.querySelector("#vn-background-renderer") as HTMLCanvasElement

type Pixel = [number, number, number, number]

const sampleRow = (canvas: HTMLCanvasElement, y: number, samples = 64): Pixel[] => {
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D
  const row = ctx.getImageData(0, y, canvas.width, 1).data
  const pixels: Pixel[] = []
  for (let i = 0; i < samples; i++) {
    const x = Math.floor((i * (canvas.width - 1)) / (samples - 1))
    pixels.push([row[x * 4], row[x * 4 + 1], row[x * 4 + 2], row[x * 4 + 3]])
  }
  return pixels
}

const isWhite = (p: Pixel) => p[0] === 255 && p[1] === 255 && p[2] === 255 && p[3] === 255

interface PlayCall {
  asset: string
  loop: boolean
}

interface Harness {
  root: HTMLDivElement
  player: VnPlayer
  renderer: DomRenderer
  images: Record<string, HTMLImageElement>
  playCalls: PlayCall[]
  stopIndex: number
}

// Loaded by hand because the paths are relative to the page, which here is the test runner's.
const loadDemoAssets = async (
  renderer: DomRenderer,
  state: VnPlayerState
): Promise<Record<string, HTMLImageElement>> => {
  const images = renderer["imageLoader"]["assets"] as Record<string, HTMLImageElement>
  const audio = renderer["audioLoader"]["assets"] as Record<string, HTMLAudioElement>

  const imagePaths: string[] = []
  for (const actor in state.actors) {
    const sprites = state.actors[actor].sprites ?? {}
    for (const name in sprites) imagePaths.push(spriteFilePath(actor, sprites[name]))
  }
  for (const id in state.backgrounds) imagePaths.push(backgroundFilePath(state.backgrounds[id]))

  await Promise.all(
    imagePaths.map(async (path) => {
      const img = new Image()
      img.src = "/test-assets/" + path
      img.dataset.testAsset = path
      await img.decode()
      images[path] = img
    })
  )

  for (const id in state.audioAssets) {
    const file = state.audioAssets[id].file
    const elem = new Audio()
    elem.dataset.testAsset = file
    audio[audioFilePath(file)] = elem
  }

  return images
}

let harnessRoot: HTMLDivElement
let playCalls: PlayCall[]
const realPlay = HTMLMediaElement.prototype.play

beforeEach(() => {
  playCalls = []
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    playCalls.push({ asset: this.dataset.testAsset ?? this.src, loop: this.loop })
    return Promise.resolve()
  }

  harnessRoot = createVnRoot({ actions: true })
  clearSaves(demoManifest.id)
})

afterEach(() => {
  HTMLMediaElement.prototype.play = realPlay
})

const startDemo = async (): Promise<Harness> => {
  const [state] = YamlParser.parseStory(demoYaml, demoManifest)
  const { player, renderer, firstStop } = mountVn(harnessRoot, state)
  const images = await loadDemoAssets(renderer, state)
  await firstStop
  return { root: harnessRoot, player, renderer, images, playCalls, stopIndex: 0 }
}

// A click during an animated render completes it without advancing, so clicking reaches the next stop fast.
// `stopped` is set synchronously in the callback, or the next click would advance past that stop.
const advanceFast = async (h: Harness): Promise<void> => {
  let stopped = false
  const stop = new Promise<void>((resolve) => {
    const callback = () => {
      if (!h.player.state.stopAfterRender) return
      h.renderer.onFinishedCallbacks.splice(h.renderer.onFinishedCallbacks.indexOf(callback), 1)
      stopped = true
      resolve()
    }
    h.renderer.onFinishedCallbacks.push(callback)
  })

  h.renderer.advance()
  const deadline = performance.now() + 5000
  while (!stopped) {
    await sleep(1)
    if (stopped) break
    if (performance.now() > deadline) {
      throw new Error(
        `advance stalled at command ${h.player.state.commandIndex} ` + `(text: ${JSON.stringify(screenText(h.root))})`
      )
    }
    h.renderer.advance()
  }
  h.stopIndex++
  return stop
}

const advanceCollect = async (h: Harness, steps: number): Promise<string[]> => {
  const texts: string[] = []
  for (let i = 0; i < steps; i++) {
    await advanceFast(h)
    texts.push(screenText(h.root))
  }
  return texts
}

const advanceToStop = async (h: Harness, index: number): Promise<void> => {
  const from = h.stopIndex
  const texts = await advanceCollect(h, index - from)
  expect(texts).toEqual(STOPS_UP_TO_DECISION.slice(from + 1, index + 1))
}

const expectedSpriteTransform = (
  img: HTMLImageElement,
  x: number,
  y: number,
  anchorX: number,
  anchorY: number
): string => {
  const xPos = SCENE_WIDTH * x - img.width * anchorX
  const yPos = SCENE_HEIGHT * y - img.height * anchorY
  return `translate(${Math.round(xPos)}px, ${Math.round(yPos)}px)`
}

describe("demo story - script", () => {
  it("parses with only the three warnings the demo deliberately contains", async () => {
    const [state, errors] = YamlParser.parseStory(demoYaml, demoManifest)

    expect(errors.map((e) => `L${e.location.startLine}: ${e.message}`)).toEqual([
      "L131: ugh is not a recognized command.",
      "L152: Unrecognized item. A command should be a string or a single-keyed map.",
      "L155: Unrecognized item. A command should be a string or a single-keyed map.",
    ])
    expect(errors.every((e) => e.level === ErrorLevel.WARNING)).toBe(true)

    expect(state.labels).toEqual({ loop: 14, asd: 66, bad: 76 })
    expect(state.commands).toHaveLength(83)
  })
})

describe("demo story - narrative", () => {
  it("stops on each line in order, loops the actor scene exactly twice, and reaches the decision", async () => {
    const h = await startDemo()

    expect(screenText(h.root)).toBe(STOPS_UP_TO_DECISION[0])
    const texts = await advanceCollect(h, DECISION_STOP)
    expect(texts).toEqual(STOPS_UP_TO_DECISION.slice(1))

    expect(h.player.state.variables).toEqual({ a: 2 })
  }, 30000)

  it("plays the quoting-test branch after the first decision option", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)

    decisionItems(h.root)[0].click()
    await nextStop(h.renderer, h.player)
    expect(screenText(h.root)).toBe(STOPS_AFTER_GOOD_CHOICE[0])

    const texts = await advanceCollect(h, STOPS_AFTER_GOOD_CHOICE.length - 1)
    expect(texts).toEqual(STOPS_AFTER_GOOD_CHOICE.slice(1))
  }, 30000)

  it("plays the bad branch after the second decision option", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)

    decisionItems(h.root)[1].click()
    await nextStop(h.renderer, h.player)
    expect(screenText(h.root)).toBe(STOPS_AFTER_BAD_CHOICE[0])

    const texts = await advanceCollect(h, STOPS_AFTER_BAD_CHOICE.length - 1)
    expect(texts).toEqual(STOPS_AFTER_BAD_CHOICE.slice(1))
  }, 30000)

  it("renders the multiline YAML node as line breaks", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)
    decisionItems(h.root)[0].click()
    await nextStop(h.renderer, h.player)

    await advanceCollect(h, STOPS_AFTER_GOOD_CHOICE.indexOf(MULTILINE))

    const box = h.root.querySelector(".vn-adv-textbox") as HTMLDivElement
    expect(box.children).toHaveLength(MULTILINE.length)
    expect(box.querySelectorAll("br")).toHaveLength(3)
    expect(textBoxText(h.root)).toBe(MULTILINE)
  }, 30000)
})

describe("demo story - textbox", () => {
  it("has no textbox at the first stop, then opens one for the first line", async () => {
    const h = await startDemo()

    expect(h.root.querySelector(".vn-adv-textbox")).toBeNull()
    expect(nameTag(h.root)).toBeNull()
    expect(spriteElems(h.root)).toEqual([])
    expect(decisionItems(h.root)).toEqual([])
    expect(arrow(h.root).style.display).toBe("")

    await advanceFast(h)

    const box = h.root.querySelector(".vn-adv-textbox") as HTMLDivElement
    expect(box).not.toBeNull()
    expect(box.children).toHaveLength(FIRST_LINE.length)
    expect(textBoxText(h.root)).toBe(FIRST_LINE)
  }, 30000)

  it("colors narrator text with the narrator's textColor and shows no name tag", async () => {
    const h = await startDemo()
    await advanceFast(h)

    expect(nameTag(h.root)).toBeNull()
    const spans = [...(h.root.querySelector(".vn-adv-textbox") as HTMLDivElement).children]
    const colors = new Set(spans.map((s) => getComputedStyle(s).color))
    expect([...colors]).toEqual(["rgb(96, 186, 255)"])
  }, 30000)

  it("types text out one character at a time and completes it on the next click", async () => {
    const h = await startDemo()
    await advanceFast(h)

    const stop = nextStop(h.renderer, h.player)
    h.renderer.advance()
    await sleep(400)

    const typing = [...(h.root.querySelector(".vn-adv-textbox") as HTMLDivElement).children]
    expect(typing).toHaveLength(FOX_LINE.length)
    const shown = typing.filter((s) => getComputedStyle(s).opacity === "1")
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.length).toBeLessThan(FOX_LINE.length)

    h.renderer.advance()
    await stop

    const done = [...(h.root.querySelector(".vn-adv-textbox") as HTMLDivElement).children]
    expect(done.every((s) => getComputedStyle(s).opacity === "1")).toBe(true)
    expect(textBoxText(h.root)).toBe(FOX_LINE)
  }, 30000)

  it("shows each actor's name tag and removes it for narrator lines", async () => {
    const h = await startDemo()

    await advanceToStop(h, FIRST_ACTOR_LINE)
    expect(nameTag(h.root)?.textContent).toBe("Actor")
    expect(getComputedStyle(nameTag(h.root) as HTMLDivElement).color).toBe("rgb(128, 0, 128)")

    await advanceFast(h)
    expect(nameTag(h.root)?.textContent).toBe("Actor")

    await advanceFast(h)
    expect(nameTag(h.root)?.textContent).toBe("Actor2")
    expect(getComputedStyle(nameTag(h.root) as HTMLDivElement).color).toBe("rgb(255, 165, 0)")

    await advanceCollect(h, 4)
    expect(nameTag(h.root)?.textContent).toBe("Actor")

    await advanceFast(h)
    expect(screenText(h.root)).toBe("Bye bye, actors")
    expect(nameTag(h.root)).toBeNull()
  }, 30000)

  it("names an undefined actor by its key and falls back to the default tag color", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)
    decisionItems(h.root)[0].click()
    await nextStop(h.renderer, h.player)
    await advanceCollect(h, STOPS_AFTER_GOOD_CHOICE.indexOf("I'm just some random dude"))

    expect(nameTag(h.root)?.textContent).toBe("Rando")
    expect(getComputedStyle(nameTag(h.root) as HTMLDivElement).color).toBe("rgb(255, 255, 255)")

    await advanceFast(h)
    expect(screenText(h.root)).toBe("But I'm a defined actor")
    expect(nameTag(h.root)?.textContent).toBe("Actor")
  }, 30000)

  it("removes the textbox again on `textbox: close`", async () => {
    const h = await startDemo()
    const closeIndex = STOPS_UP_TO_DECISION.lastIndexOf(CLOSED)
    await advanceToStop(h, closeIndex - 1)

    expect(h.root.querySelector(".vn-adv-textbox")).not.toBeNull()
    await advanceFast(h)
    expect(h.root.querySelector(".vn-adv-textbox")).toBeNull()
    expect(nameTag(h.root)).toBeNull()

    await advanceFast(h)
    expect(textBoxText(h.root)).toBe("This is a YAML anchor")
    expect(nameTag(h.root)?.textContent).toBe("Actor")
  }, 30000)
})

describe("demo story - freeform mode", () => {
  const DEFAULT_POS = { x: 0, y: 0, width: 1 }
  const SECOND_POS = { x: 0.5, y: 0.5, width: 0.2 }
  const THIRD_POS = { x: 0.2, y: 0.2, width: 0.2 }

  const expectBoxAt = (box: HTMLDivElement, pos: { x: number; y: number; width: number }) => {
    expect(box.dataset.vnFreeform).toBe(`${pos.x}-${pos.y}-${pos.width}`)
    expect(box.style.transform).toBe(
      `translate(${Math.round(SCENE_WIDTH * pos.x)}px, ${Math.round(SCENE_HEIGHT * pos.y)}px)`
    )
    expect(box.style.width).toBe(`${pos.width * 100}%`)
  }

  it("swaps the ADV textbox for positioned freeform boxes and back again", async () => {
    const h = await startDemo()
    await advanceToStop(h, FREEFORM_START - 1)
    expect(h.root.querySelector(".vn-adv-textbox")).not.toBeNull()
    expect(freeformBoxes(h.root)).toEqual([])

    await advanceFast(h)
    expect(h.root.querySelector(".vn-adv-textbox")).toBeNull()
    expect(nameTag(h.root)).toBeNull()
    let boxes = freeformBoxes(h.root)
    expect(boxes).toHaveLength(1)
    expectBoxAt(boxes[0], DEFAULT_POS)
    expect(boxText(boxes[0])).toBe(FF_WHEEE)

    await advanceFast(h)
    boxes = freeformBoxes(h.root)
    expect(boxes).toHaveLength(1)
    expect(boxText(boxes[0])).toBe(FF_BOX_A)

    await advanceFast(h)
    boxes = freeformBoxes(h.root)
    expect(boxes).toHaveLength(2)
    expectBoxAt(boxes[1], SECOND_POS)
    expect(boxText(boxes[1])).toBe(FF_NEW_BOX)

    await advanceCollect(h, 2)
    boxes = freeformBoxes(h.root)
    expect(boxes).toHaveLength(3)
    expectBoxAt(boxes[2], THIRD_POS)

    await advanceFast(h)
    expect(boxText(freeformBoxes(h.root)[2])).toBe(FF_BOX_C)
    expect(nameTag(h.root)).toBeNull()
    expect(h.root.querySelector(".vn-adv-textbox")).toBeNull()

    await advanceCollect(h, 2)
    boxes = freeformBoxes(h.root)
    expect(boxes).toHaveLength(1)
    expectBoxAt(boxes[0], THIRD_POS)
    expect(boxText(boxes[0])).toBe(FF_AFTER_CLEAR)

    await advanceCollect(h, 2)
    expect(screenText(h.root)).toBe("Hello again!")
    expect(freeformBoxes(h.root)).toEqual([])
    expect(h.player.state.animatableState.freeformText).toEqual([])
    expect(textBoxText(h.root)).toBe("Hello again!")
  }, 30000)

  it("carries the insertion point over the loop, so the second pass opens elsewhere", async () => {
    const h = await startDemo()
    await advanceToStop(h, LOOPED_ACTOR_LINE + (FREEFORM_START - FIRST_ACTOR_LINE))

    expect(h.player.state.animatableState.freeformInsertionPoint).toEqual({ x: 0.2, y: 0.2, width: 0.2 })
    const boxes = freeformBoxes(h.root)
    expect(boxes).toHaveLength(1)
    expectBoxAt(boxes[0], THIRD_POS)
    expect(boxText(boxes[0])).toBe(FF_WHEEE)
  }, 30000)

  it("leaves no freeform boxes behind once the story reaches the decision", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)

    expect(freeformBoxes(h.root)).toEqual([])
    expect(textBoxText(h.root)).toBe(DECISION_QUESTION)
  }, 30000)
})

describe("demo story - sprites", () => {
  it("shows, moves, swaps and hides the demo's actors", async () => {
    const h = await startDemo()
    const a1Idle = h.images[spriteFilePath("A1", "idle.png")]
    const a1Two = h.images[spriteFilePath("A1", "2.png")]
    const a2Idle = h.images[spriteFilePath("A2", "idle.png")]

    await advanceToStop(h, FIRST_ACTOR_LINE)
    let sprites = liveSprites(h.root)
    expect(Object.keys(sprites)).toEqual(["A1"])
    expect(sprites["A1"].dataset.testAsset).toBe(spriteFilePath("A1", "idle.png"))
    expect(sprites["A1"].style.transform).toBe(expectedSpriteTransform(a1Idle, 0.5, 0.5, 0.5, 0.5))

    await advanceFast(h)
    sprites = liveSprites(h.root)
    expect(Object.keys(sprites)).toEqual(["A1"])
    expect(sprites["A1"].dataset.testAsset).toBe(spriteFilePath("A1", "2.png"))
    expect(sprites["A1"].style.transform).toBe(expectedSpriteTransform(a1Two, 0.2, 0.5, 0.5, 0.5))
    expect(spriteElems(h.root)).toHaveLength(1)

    await advanceFast(h)
    sprites = liveSprites(h.root)
    expect(Object.keys(sprites).sort()).toEqual(["A1", "A2"])
    expect(sprites["A2"].dataset.testAsset).toBe(spriteFilePath("A2", "idle.png"))
    expect(sprites["A2"].style.transform).toBe("translate(0px, 0px)")

    await advanceFast(h)
    sprites = liveSprites(h.root)
    expect(sprites["A2"].style.transform).toBe(expectedSpriteTransform(a2Idle, 1, 1, 1, 1))

    await advanceFast(h)
    await advanceFast(h)
    expect(Object.keys(liveSprites(h.root))).toEqual(["A1"])

    await advanceFast(h)
    const crowd = liveSprites(h.root)
    expect(Object.keys(crowd).sort()).toEqual(["A1", "crowd-1", "crowd-2", "crowd-3", "crowd-4"])
    for (const id of ["crowd-1", "crowd-2", "crowd-3", "crowd-4"]) {
      expect(crowd[id].dataset.testAsset).toBe(spriteFilePath("A2", "idle.png"))
    }
    expect(new Set([...Object.values(crowd)].map((e) => e.style.transform)).size).toBe(5)
    expect(crowd["crowd-1"].style.transform).toBe(expectedSpriteTransform(a2Idle, 0.2, 0.9, 0.5, 1))

    await advanceFast(h)
    expect(screenText(h.root)).toBe("Bye bye, actors")
    expect(Object.keys(liveSprites(h.root))).toEqual(["A1"])
    expect(spriteElems(h.root)).toHaveLength(1)

    await advanceFast(h)
    expect(screenText(h.root)).toBe("Let's enter freeform mode!")
    expect(liveSprites(h.root)).toEqual({})

    await advanceToStop(h, LOOPED_ACTOR_LINE)
    const looped = liveSprites(h.root)
    expect(Object.keys(looped)).toEqual(["A1"])
    expect(looped["A1"].dataset.testAsset).toBe(spriteFilePath("A1", "idle.png"))
    expect(looped["A1"].style.transform).toBe(expectedSpriteTransform(a1Idle, 0.5, 0.5, 0.5, 0.5))
  }, 30000)

  it("keeps the DOM sprites in sync with state at every stop of the whole demo", async () => {
    const h = await startDemo()

    const violations: string[] = []
    h.renderer.onFinishedCallbacks.push(() => {
      if (!h.player.state.stopAfterRender) return
      const stateIds = Object.keys(h.player.state.animatableState.sprites).sort()
      const domIds = Object.keys(liveSprites(h.root)).sort()
      if (JSON.stringify(stateIds) !== JSON.stringify(domIds)) {
        violations.push(`at command ${h.player.state.commandIndex}: state=[${stateIds}] dom=[${domIds}]`)
      }
    })

    await advanceToStop(h, DECISION_STOP)
    decisionItems(h.root)[0].click()
    await nextStop(h.renderer, h.player)
    await advanceCollect(h, STOPS_AFTER_GOOD_CHOICE.length - 1)

    expect(violations).toEqual([])
  }, 30000)

  it("clears all sprites when the story hides them", async () => {
    const h = await startDemo()
    await advanceToStop(h, FREEFORM_START)

    expect(h.player.state.animatableState.sprites).toEqual({})
    expect(spriteElems(h.root)).toEqual([])
  }, 30000)
})

describe("demo story - decision", () => {
  it("renders both options with a staggered entry animation", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP - 1)

    const stop = nextStop(h.renderer, h.player)
    h.renderer.advance()
    await stop

    const items = decisionItems(h.root)
    expect(items.map((i) => i.textContent)).toEqual([OPTION_GOOD, OPTION_BAD])
    expect(items.map((i) => i.style.transform)).toEqual(["scaleY(1)", "scaleY(1)"])
    expect(items.map((i) => i.style.transitionDelay)).toEqual(["0ms", "300ms"])

    expect(textBoxText(h.root)).toBe(DECISION_QUESTION)

    expect(arrow(h.root).style.display).toBe("none")
    expect(skipAction(h.root).classList.contains("vn-action-disabled")).toBe(true)
  }, 30000)

  it("jumps to the chosen label, blinking the picked option, and clears the options", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)

    const items = decisionItems(h.root)
    const stop = nextStop(h.renderer, h.player)
    items[0].click()

    expect(items[0].classList.contains("vn-decision-item-blink")).toBe(true)
    expect(items[1].classList.contains("vn-decision-item-blink")).toBe(false)
    expect(h.renderer.ignoreInputs).toBe(true)

    await stop
    expect(screenText(h.root)).toBe("More YAML quoting tests...")
    expect(decisionItems(h.root)).toEqual([])
    expect(h.player.state.decision).toBeNull()
    expect(arrow(h.root).style.display).toBe("")
  }, 30000)

  it("takes the bad branch to `label: bad` for the second option", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)

    const stop = nextStop(h.renderer, h.player)
    decisionItems(h.root)[1].click()
    await stop

    expect(screenText(h.root)).toBe("That was a bad choice.")
    expect(decisionItems(h.root)).toEqual([])
  }, 30000)
})

describe("demo story - audio", () => {
  it("starts the non-looping bgm, restarts it looping once it ends, then swaps and stops it", async () => {
    const h = await startDemo()

    await advanceToStop(h, STOPS_UP_TO_DECISION.indexOf("Wait for audio to stop"))
    expect(playCalls).toEqual([{ asset: "bgm/map01.ogg", loop: false }])
    expect(h.player.state.animatableState.audio).toEqual({ bgm: "map01", loopBgm: false, sfx: null })

    const playing = h.renderer["audioRenderer"]["bgmElem"] as HTMLAudioElement
    expect(playing.loop).toBe(false)
    playing.dispatchEvent(new Event("ended"))
    expect(h.renderer["audioRenderer"]["bgmElem"]).toBeNull()

    await advanceFast(h)
    expect(screenText(h.root)).toBe("Looping audio")
    expect(playCalls).toEqual([
      { asset: "bgm/map01.ogg", loop: false },
      { asset: "bgm/map01.ogg", loop: true },
    ])

    await advanceFast(h)
    expect(screenText(h.root)).toBe("Another song...")
    expect(h.player.state.animatableState.audio.bgm).toBe("daylight")
    expect(playCalls).toHaveLength(2)
    await sleep(2000)
    expect(playCalls[2]).toEqual({ asset: "bgm/dayl_preview.ogg", loop: true })

    await advanceFast(h)
    expect(screenText(h.root)).toBe("And now... Actors!")
    expect(h.player.state.animatableState.audio.bgm).toBeNull()
    expect(h.renderer["audioRenderer"]["bgmElem"]).toBeNull()
  }, 30000)

  it("fires the sfx once on the bad branch", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)

    const before = playCalls.length
    const stop = nextStop(h.renderer, h.player)
    decisionItems(h.root)[1].click()
    await stop

    expect(playCalls.slice(before)).toEqual([{ asset: "sfx/bigthump.ogg", loop: false }])

    expect(h.player.state.animatableState.audio.sfx).toBeNull()

    await advanceFast(h)
    expect(playCalls).toHaveLength(before + 1)
  }, 30000)
})

describe("demo story - background", () => {
  it("starts on the initial white background", async () => {
    const h = await startDemo()
    await nextFrame()
    await nextFrame()

    const canvas = bgCanvas(h.root)
    expect(canvas.width).toBe(SCENE_WIDTH)
    expect(canvas.height).toBe(SCENE_HEIGHT)
    expect(sampleRow(canvas, SCENE_HEIGHT / 2).every(isWhite)).toBe(true)
  }, 30000)

  it("reveals the first background in vertical slices (blinds)", async () => {
    const h = await startDemo()
    await nextFrame()

    const stop = nextStop(h.renderer, h.player)
    h.renderer.advance()
    await sleep(700)

    const midRow = sampleRow(bgCanvas(h.root), SCENE_HEIGHT / 2)
    expect(midRow.some(isWhite)).toBe(true)
    expect(midRow.some((p) => !isWhite(p))).toBe(true)

    h.renderer.advance()
    await stop
    await nextFrame()
    await nextFrame()

    expect(sampleRow(bgCanvas(h.root), SCENE_HEIGHT / 2).some(isWhite)).toBe(false)
    expect(textBoxText(h.root)).toBe(FIRST_LINE)
  }, 30000)

  it("keeps painting the background across the rest of the demo", async () => {
    const h = await startDemo()
    await advanceToStop(h, DECISION_STOP)
    await nextFrame()
    await nextFrame()

    const row = sampleRow(bgCanvas(h.root), SCENE_HEIGHT / 2)
    expect(row.some((p) => p[3] > 0)).toBe(true)
  }, 30000)
})

describe("demo story - player actions", () => {
  it("only enables the skip action once the upcoming command has been seen", async () => {
    const h = await startDemo()

    await advanceToStop(h, FIRST_ACTOR_LINE)
    expect(skipAction(h.root).classList.contains("vn-action-disabled")).toBe(true)

    await advanceToStop(h, LOOPED_ACTOR_LINE)
    expect(skipAction(h.root).classList.contains("vn-action-disabled")).toBe(false)
  }, 30000)

  it("steps back a line when the back action is clicked", async () => {
    const h = await startDemo()
    await advanceToStop(h, STOPS_UP_TO_DECISION.indexOf("Wait for audio to stop"))

    const stop = nextStop(h.renderer, h.player)
    ;(h.root.querySelector(".vn-action-back") as HTMLDivElement).click()
    await stop

    expect(screenText(h.root)).toBe(FOX_LINE)

    await advanceFast(h)
    expect(screenText(h.root)).toBe("Wait for audio to stop")
  }, 30000)

  it("persists seen commands under the demo's save id, so a reload remembers them", async () => {
    const h = await startDemo()
    expect(localStorage.getItem(`vn-save-${demoManifest.id}`)).toBeNull()

    await advanceToStop(h, STOPS_UP_TO_DECISION.indexOf("And now... Actors!"))

    const saved = loadFromLocalStorage(demoManifest.id)
    expect(saved.saves).toEqual([])

    const [state] = YamlParser.parseStory(demoYaml, demoManifest)
    const reloaded = new VnPlayer(state, saved)
    expect(reloaded.state.seenCommands.contains(0)).toBe(true)
    expect(reloaded.state.seenCommands.contains(11)).toBe(true)
    expect(reloaded.state.seenCommands.contains(72)).toBe(false)
  }, 30000)
})
