import { describe, expect, it } from "vitest"
import { seedState } from "../../src/core/manifest"
import { TEST_MANIFEST } from "../helpers/testManifest"
import { VnPlayer } from "../../src/core/player"
import { YamlParser } from "../../src/yamlParser/YamlParser"

const manifest = { ...TEST_MANIFEST, actors: { A1: { name: "Actor" } } }

const script = `
story:
  - one
  - two
  - three
  - four
`

const parse = (): ReturnType<typeof YamlParser.parseStory>[0] => {
  const [state, errors] = YamlParser.parseStory(script, manifest)
  expect(errors).toEqual([])
  return state
}

const startPlayer = (): VnPlayer => {
  const player = new VnPlayer(seedState(manifest))
  player.loadState(parse())
  while (!player.state.stopAfterRender) player.advance()
  return player
}

const press = (player: VnPlayer): void => {
  player.advance()
  while (!player.state.stopAfterRender) player.advance()
}

describe("seen commands", () => {
  it("keeps the marks when the script is reparsed", () => {
    const player = startPlayer()
    press(player)
    press(player)

    player.reloadStory(parse())

    expect(player.state.seenCommands.contains(0)).toBe(true)
    expect(player.state.seenCommands.contains(1)).toBe(true)
    expect(player.state.seenCommands.contains(2)).toBe(true)
    expect(player.state.seenCommands.contains(3)).toBe(false)
  })

  it("keeps marks the reparsed path no longer replays over", () => {
    const player = startPlayer()
    press(player)
    press(player)
    player.undo()
    player.undo()
    expect(player.state.commandIndex).toBe(1)

    player.reloadStory(parse())

    expect(player.state.commandIndex).toBe(1)
    expect(player.state.seenCommands.contains(1)).toBe(true)
    expect(player.state.seenCommands.contains(2)).toBe(true)
  })

  it("gives a fresh player on the same manifest an empty set", () => {
    const played = startPlayer()
    press(played)
    press(played)
    expect(played.state.seenCommands.contains(1)).toBe(true)

    const fresh = new VnPlayer(seedState(manifest))

    expect(fresh.state.seenCommands.contains(0)).toBe(false)
    expect(fresh.state.seenCommands.toJSON()).toEqual([])
  })
})
