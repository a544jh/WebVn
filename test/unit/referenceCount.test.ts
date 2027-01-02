import { describe, expect, it } from "vitest"
import "../../src/core/player"
import { referenceCount } from "../../src/core/commands/references"
import { NoOp } from "../../src/core/commands/NoOp"
import { YamlParser } from "../../src/yamlParser/YamlParser"
import { VnManifest } from "../../src/core/manifest"

// No `bg` here: no transition is registered in node, so every `bg` line would be a warning.

const MANIFEST: VnManifest = {
  id: "reference-count",
  title: "Reference Count",
  actors: { A1: { sprites: { idle: "idle.png", worried: "worried.png" } }, A2: { sprites: { idle: "idle.png" } } },
  backgrounds: { cliffs: "cliffs.png" },
  audioAssets: { waves: { file: "waves.ogg" }, hum: { file: "hum.ogg" } },
}

const storyOf = (script: string) => {
  const [state, errors] = YamlParser.parseStory(script, MANIFEST)
  expect(errors).toEqual([])
  return state
}

describe("referenceCount", () => {
  it("counts the lines that name an audio track", () => {
    const state = storyOf(`
story:
  - bgm: waves
  - A line.
  - bgm: hum
  - bgm: waves
`)
    expect(referenceCount(state.commands, { kind: "audio", id: "waves" })).toBe(2)
    expect(referenceCount(state.commands, { kind: "audio", id: "hum" })).toBe(1)
  })

  it("counts nothing for an id nothing names", () => {
    const state = storyOf("story:\n  - A line.\n")
    expect(referenceCount(state.commands, { kind: "background", id: "cliffs" })).toBe(0)
  })

  it("counts only the kind it was asked about", () => {
    const state = storyOf("story:\n  - bgm: waves\n")
    expect(referenceCount(state.commands, { kind: "audio", id: "waves" })).toBe(1)
    expect(referenceCount(state.commands, { kind: "background", id: "waves" })).toBe(0)
  })

  it("counts a sprite against its own actor", () => {
    const state = storyOf(`
story:
  - show:
      actor: A1
      sprite: idle
`)
    expect(referenceCount(state.commands, { kind: "sprite", actor: "A1", id: "idle" })).toBe(1)
    expect(referenceCount(state.commands, { kind: "sprite", actor: "A2", id: "idle" })).toBe(0)
  })

  it("counts a multi-line command once", () => {
    const state = storyOf(`
story:
  - bgm:
      audio: waves
      loop: false
`)
    expect(referenceCount(state.commands, { kind: "audio", id: "waves" })).toBe(1)
  })

  it("counts a neutralized command by what it replaced", () => {
    const [state] = YamlParser.parseStory(
      `
story:
  - show:
      actor: A1
      sprite: nothing-declares-this
`,
      MANIFEST
    )
    expect(state.commands[0]).toBeInstanceOf(NoOp)
    expect(referenceCount(state.commands, { kind: "actor", id: "A1" })).toBe(1)
  })
})
