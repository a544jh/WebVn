import { describe, expect, it } from "vitest"
import { ErrorLevel } from "../../src/core/commands/Parser"
import { Decision } from "../../src/core/commands/controlFlow/Decision"
import { Jump } from "../../src/core/commands/controlFlow/Jump"
import { YamlParser } from "../../src/yamlParser/YamlParser"
import { TEST_MANIFEST } from "../helpers/testManifest"
// the command modules register themselves on import, and the player is what imports them all
import "../../src/core/player"

// A label the story does not have, found when the script is parsed. docs/adr/0008.

const parse = (script: string) => YamlParser.parseStory(script, TEST_MANIFEST)
const reported = (script: string) =>
  parse(script)[1].map(({ message, location, level }) => [location.startLine, message, level])

describe("a jump to a label the story does not have", () => {
  it("is an error against the jump, which stays in the story", () => {
    const script = "story:\n  - one\n  - jump: gone\n  - two\n"
    expect(reported(script)).toEqual([
      [
        3,
        'This jump goes to "gone", a label the story does not have, so the story cannot continue here.',
        ErrorLevel.ERROR,
      ],
    ])
    const [state] = parse(script)
    expect(state.commands).toHaveLength(3)
    expect(state.commands[1]).toBeInstanceOf(Jump)
  })

  it("is an error on a conditional jump too", () => {
    const script = "story:\n  - set: [$a, =, 1]\n  - jump:\n      to: gone\n      if: [$a, ==, 2]\n  - two\n"
    expect(reported(script)).toEqual([[3, expect.stringContaining('"gone"'), ErrorLevel.ERROR]])
  })

  it("is not one for a label further down, or one named like a member of every object", () => {
    expect(reported("story:\n  - jump: later\n  - one\n  - label: later\n  - two\n")).toEqual([])
    expect(reported("story:\n  - jump: constructor\n  - one\n")).toHaveLength(1)
  })
})

describe("a decision whose options go to labels the story does not have", () => {
  // One gutter slot to a line, so two errors against one decision would show one of them.
  it("is one error naming each of them, and not the option that is fine", () => {
    const script = `story:
  - one
  - decision:
    - Left:
        jump: lost
    - Ahead:
        jump: here
    - Right:
        jump: gone
  - label: here
  - two
`
    const errors = reported(script)
    expect(errors).toEqual([
      [
        3,
        'The option "Left" goes to "lost", a label the story does not have, so the story cannot continue if it is picked. ' +
          'The option "Right" goes to "gone", a label the story does not have, so the story cannot continue if it is picked.',
        ErrorLevel.ERROR,
      ],
    ])
    expect(parse(script)[0].commands[1]).toBeInstanceOf(Decision)
  })
})
