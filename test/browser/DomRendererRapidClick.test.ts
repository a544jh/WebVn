import { describe, expect, it } from "vitest"
import { DomRenderer } from "../../src/domRenderer/DomRenderer"
import { spriteFilePath } from "../../src/domRenderer/assetPaths"
import { nextStop, sleep, spriteElems, startVn, textBoxText } from "../helpers/vnHarness"
import { VnManifest } from "../../src/core/manifest"

const MANIFEST: VnManifest = {
  id: "rapid-click",
  title: "Rapid Click",
  actors: {
    A1: { sprites: { a: "a.png", b: "b.png" } },
    A2: { sprites: { a: "a.png" } },
  },
  backgrounds: {},
  audioAssets: {},
}

const LINE_3 = "Line 3 is deliberately long so that its typing animation is still running when the next click arrives"

const SPRITE_COLORS = ["#9b59b6", "#2980b9", "#27ae60", "#e67e22"]

const makeSpriteImage = async (label: string, color: string): Promise<HTMLImageElement> => {
  const canvas = document.createElement("canvas")
  canvas.width = 220
  canvas.height = 480
  const ctx = canvas.getContext("2d")
  if (ctx === null) throw new Error("No 2d canvas context")
  ctx.fillStyle = color
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = "white"
  ctx.font = "20px sans-serif"
  ctx.textAlign = "center"
  ctx.fillText(label, canvas.width / 2, canvas.height / 2)
  const img = new Image()
  img.src = canvas.toDataURL()
  img.dataset.testAsset = label
  await img.decode()
  return img
}

const registerTestSprites = async (renderer: DomRenderer, paths: string[]): Promise<void> => {
  const assets = renderer["imageLoader"]["assets"]
  for (const [i, path] of paths.entries()) {
    assets[path] = await makeSpriteImage(path, SPRITE_COLORS[i % SPRITE_COLORS.length])
  }
}

describe("DomRenderer rapid clicking with sprites", () => {
  it("does not skip a stop or lose a sprite when clicks land during sprite animations", async () => {
    const script = `
story:
  - Line 1
  - show:
      actor: A1
      sprite: a
  - Line 2
  - show:
      actor: A1
      sprite: b
  - ${LINE_3}
  - hide: A1
  - Line 4
`
    const { root, player, renderer } = await startVn(script, { manifest: MANIFEST })
    await registerTestSprites(renderer, [spriteFilePath("A1", "a.png"), spriteFilePath("A1", "b.png")])
    expect(textBoxText(root)).toBe("Line 1")

    const stopAtLine2 = nextStop(renderer, player)
    renderer.advance()
    await sleep(50)
    renderer.advance()
    await stopAtLine2
    expect(textBoxText(root)).toBe("Line 2")

    renderer.advance()
    // Crossfade (500ms) has finished, Line 3's typing (~2s) is still running.
    await sleep(700)
    renderer.advance()

    await sleep(1500)

    expect(textBoxText(root)).toBe(LINE_3)
    expect(player.state.animatableState.sprites["A1"]).toBeDefined()
    expect(player.state.animatableState.sprites["A1"].sprite).toBe("b")
    const elems = spriteElems(root)
    expect(elems.map((elem) => elem.dataset.vnSpriteId)).toEqual(["A1"])
    expect(elems[0].dataset.testAsset).toBe(spriteFilePath("A1", "b.png"))
  }, 10000)

  it("keeps DOM sprites in sync with state when hammering through the whole story", async () => {
    const script = `
story:
  - Line 1
  - show:
      actor: A1
      sprite: a
      x: 0.3
  - Line 2
  - show:
      actor: A1
      sprite: b
      x: 0.3
  - Line 3
  - show:
      actor: A2
      sprite: a
      x: 0.7
  - Line 4
  - show:
      actor: A2
      sprite: a
      x: 0.9
  - Line 5
  - hide: A1
  - Line 6
  - show:
      actor: A1
      sprite: a
  - Line 7
  - hide: A1
  - hide: A2
  - The end
`
    const { root, player, renderer } = await startVn(script, { manifest: MANIFEST })
    await registerTestSprites(renderer, [
      spriteFilePath("A1", "a.png"),
      spriteFilePath("A1", "b.png"),
      spriteFilePath("A2", "a.png"),
    ])

    const violations: string[] = []
    renderer.onFinishedCallbacks.push(() => {
      const stateIds = Object.keys(player.state.animatableState.sprites).sort()
      const domIds = spriteElems(root)
        .map((elem) => elem.dataset.vnSpriteId)
        .filter((id): id is string => id !== undefined)
        .sort()
      if (JSON.stringify(stateIds) !== JSON.stringify(domIds)) {
        violations.push(`at command ${player.state.commandIndex}: state=[${stateIds}] dom=[${domIds}]`)
      }
    })

    const delays = [15, 40, 90, 140, 30, 60]
    let clicks = 0
    while (!(player.state.commandIndex >= player.state.commands.length && player.state.stopAfterRender)) {
      renderer.advance()
      clicks++
      expect(clicks).toBeLessThan(100)
      await sleep(delays[clicks % delays.length])
    }

    await sleep(1200)

    expect(violations).toEqual([])
    expect(textBoxText(root)).toBe("The end")
    expect(player.state.animatableState.sprites).toEqual({})
    expect(spriteElems(root)).toEqual([])
  }, 15000)
})
