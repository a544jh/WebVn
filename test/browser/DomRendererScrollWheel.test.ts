import { beforeEach, describe, expect, it } from "vitest"
import { VnPlayer } from "../../src/core/player"
import { DomRenderer } from "../../src/domRenderer/DomRenderer"
import { pauseMenu } from "../../src/domRenderer/menus/PauseMenu"
import { saveMenu } from "../../src/domRenderer/menus/SaveLoadMenu"
import {
  blurEditor,
  nextStop,
  settle,
  startEditor,
  StartedEditor,
  startVn,
  textBoxText,
  typeScript,
} from "../helpers/vnHarness"

const script = `
story:
  - First line
  - Second line
  - Third line
`

const wheel = (target: Element, deltaY: number, deltaMode = 0): boolean =>
  target.dispatchEvent(new WheelEvent("wheel", { deltaY, deltaMode, bubbles: true, cancelable: true }))

const NOTCH = 100

describe("DomRenderer scroll wheel", () => {
  let root: HTMLDivElement
  let player: VnPlayer
  let renderer: DomRenderer

  beforeEach(async () => {
    ;({ root, player, renderer } = await startVn(script))
  })

  it("does not scroll forward into text that has not been seen yet", async () => {
    expect(wheel(root, NOTCH)).toBe(false)
    await settle()

    expect(textBoxText(root)).toBe("First line")
    expect(player.state.commandIndex).toBe(1)
  })

  it("scrolls back with undo and forward again through seen text", async () => {
    for (const line of ["Second line", "Third line"]) {
      const stop = nextStop(renderer, player)
      renderer.advance()
      await stop
      expect(textBoxText(root)).toBe(line)
    }

    for (const line of ["Second line", "First line"]) {
      const stop = nextStop(renderer, player)
      wheel(root, -NOTCH)
      await stop
      expect(textBoxText(root)).toBe(line)
    }

    for (const line of ["Second line", "Third line"]) {
      const stop = nextStop(renderer, player)
      wheel(root, NOTCH)
      await stop
      expect(textBoxText(root)).toBe(line)
    }

    wheel(root, NOTCH)
    await settle()
    expect(textBoxText(root)).toBe("Third line")
  })

  it("takes a burst of small trackpad deltas as one step, and resets on a direction change", async () => {
    const stop = nextStop(renderer, player)
    renderer.advance()
    await stop
    expect(textBoxText(root)).toBe("Second line")

    for (let i = 0; i < 3; i++) {
      wheel(root, -NOTCH / 4)
    }
    await settle()
    expect(textBoxText(root)).toBe("Second line")

    const undone = nextStop(renderer, player)
    wheel(root, -NOTCH / 4)
    await undone
    expect(textBoxText(root)).toBe("First line")

    wheel(root, -NOTCH / 2)
    const forward = nextStop(renderer, player)
    wheel(root, NOTCH)
    await forward
    expect(textBoxText(root)).toBe("Second line")
  })

  it("takes one line-mode event as a whole step regardless of its magnitude", async () => {
    const stop = nextStop(renderer, player)
    renderer.advance()
    await stop

    const undone = nextStop(renderer, player)
    wheel(root, -3, WheelEvent.DOM_DELTA_LINE)
    await undone
    expect(textBoxText(root)).toBe("First line")
  })

  it("steps no story while a menu is open, and still swallows the wheel", async () => {
    const stop = nextStop(renderer, player)
    renderer.advance()
    await stop
    expect(textBoxText(root)).toBe("Second line")

    renderer.showMenu(pauseMenu)
    expect(wheel(root, -NOTCH)).toBe(false)
    expect(wheel(root, NOTCH)).toBe(false)
    await settle()
    expect(textBoxText(root)).toBe("Second line")

    renderer.closeMenu()
    const undone = nextStop(renderer, player)
    wheel(root, -NOTCH)
    await undone
    expect(textBoxText(root)).toBe("First line")
  })

  it("leaves the wheel to a save list that can still scroll, and swallows it at either end", async () => {
    for (let slot = 0; slot < 10; slot++) {
      renderer.saveToSlot(slot)
    }
    renderer.showMenu(saveMenu)

    const list = root.querySelector(".vn-saves-container") as HTMLDivElement
    const scrollableHeight = list.scrollHeight - list.clientHeight
    expect(scrollableHeight).toBeGreaterThan(0)

    expect(wheel(list, -NOTCH)).toBe(false)
    expect(wheel(list, NOTCH)).toBe(true)

    list.scrollTop = scrollableHeight
    expect(wheel(list, NOTCH)).toBe(false)
    expect(wheel(list, -NOTCH)).toBe(true)

    expect(wheel(root.querySelector(".vn-save-return") as HTMLDivElement, -NOTCH)).toBe(false)
  })
})

describe("the wheel over a script edited shorter", () => {
  const manifest = `
formatVersion: 1
id: wheel-test
title: A Test Story
`

  const broken = `
story:
  - "First line"
  -- Hello, This is WebVn - A fast visual novel engine for the modern web.
  - "Third line"
`

  const brokenAfterReading = async (): Promise<StartedEditor> => {
    const vn = await startEditor(manifest, script)
    for (let i = 0; i < 2; i++) {
      const stop = nextStop(vn.renderer, vn.player)
      vn.renderer.advance()
      await stop
    }
    expect(textBoxText(vn.root)).toBe("Third line")

    typeScript(vn, broken)
    await blurEditor(vn)
    expect(vn.player.state.commands).toHaveLength(1)
    expect(vn.player.state.seenCommands.contains(1)).toBe(true)
    return vn
  }

  it("steps nothing forward, however many notches it is given", async () => {
    const vn = await brokenAfterReading()
    const at = vn.player.state.commandIndex

    for (let i = 0; i < 5; i++) {
      wheel(vn.root, NOTCH)
      await settle()
    }

    expect(vn.player.state.commandIndex).toBe(at)
    expect(vn.player.path.toShorthandPath()).toEqual([0])
  })

  it("scrolls back up over what it scrolled down through", async () => {
    const vn = await brokenAfterReading()

    for (let i = 0; i < 3; i++) {
      wheel(vn.root, NOTCH)
      await settle()
    }
    wheel(vn.root, -NOTCH)
    await settle()

    expect(vn.player.path.toShorthandPath()).toEqual([0])
    expect(vn.player.state.commandIndex).toBe(1)
    expect(textBoxText(vn.root)).toBe("First line")
  })
})
