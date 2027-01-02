import { describe, expect, it } from "vitest"
import { seedState } from "../../src/core/manifest"
import { TEST_MANIFEST } from "../helpers/testManifest"
import { VnPlayer } from "../../src/core/player"
import {
  EndlessLoopError,
  IncompatibleSaveError,
  State,
  UnreachableCommandError,
  VnPlayerState,
} from "../../src/core/state"
import { VnPath } from "../../src/core/vnPath"
import { Command } from "../../src/core/commands/Command"
import { ErrorLevel } from "../../src/core/commands/Parser"
import { Say } from "../../src/core/commands/text/Say"
import { Decision } from "../../src/core/commands/controlFlow/Decision"
import { Jump } from "../../src/core/commands/controlFlow/Jump"
import { Label, updateLabels } from "../../src/core/commands/controlFlow/Label"
import { loc, makeCommand } from "../helpers/commands"
import { YamlParser } from "../../src/yamlParser/YamlParser"

const say = (text: string) => new Say(loc, "narrator", text)

const show = (actor: string) => makeCommand("show", { actor, sprite: "a.png" })

const set = (args: unknown) => makeCommand("set", args)

function makeState(commands: Command[]): VnPlayerState {
  return updateLabels({ ...seedState(TEST_MANIFEST), commands })[0]
}

// What DomRenderer's render loop does. These advances are not recorded in the path.
function autorun(player: VnPlayer): void {
  while (!player.state.stopAfterRender) player.advance()
}

function press(player: VnPlayer): void {
  player.advance()
  autorun(player)
}

function loadShorthand(start: VnPlayerState, shorthand: number[]): VnPlayerState {
  const [state] = State.fromShorthandPath(start, shorthand.slice(0, -1), shorthand[shorthand.length - 1])
  return state
}

function refusalReason(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    if (e instanceof UnreachableCommandError) return e.reason
    throw e
  }
  throw new Error("expected the replay jump to be refused")
}

// Index:      0           1           2         3          4            5            6          7          8             9           10
// Stops at "one", at "two"+decision (a Say directly before a Decision doesn't stop), then per branch.
function branchingScript(): Command[] {
  return [
    say("one"),
    say("two"),
    new Decision(loc, [
      { title: "left", jumpLabel: "L1" },
      { title: "right", jumpLabel: "L2" },
    ]),
    new Label(loc, "L1"),
    say("left1"),
    say("left2"),
    new Jump(loc, "end"),
    new Label(loc, "L2"),
    say("right1"),
    new Label(loc, "end"),
    say("fin"),
  ]
}

describe("State.advance", () => {
  it("applies the next command and advances the index", () => {
    const state = State.advance(makeState([say("a"), say("b")]))
    expect(state.commandIndex).toBe(1)
    expect(state.stopAfterRender).toBe(true)
    expect(state.animatableState.text?.textNodes[0].text).toBe("a")
  })

  it("is a no-op while a decision is pending", () => {
    const state = { ...makeState([say("a")]), decision: [{ title: "a", jumpLabel: "x" }] }
    expect(State.advance(state)).toBe(state)
  })

  it("clears one-off sfx and background transition flags", () => {
    const base = makeState([say("a")])
    const state = {
      ...base,
      animatableState: {
        ...base.animatableState,
        audio: { ...base.animatableState.audio, sfx: "boop" },
        background: { ...base.animatableState.background, shouldTransition: true },
      },
    }
    const next = State.advance(state)
    expect(next.animatableState.audio.sfx).toBeNull()
    expect(next.animatableState.background.shouldTransition).toBe(false)
  })

  it("marks the applied command as seen (mutating the shared seen set by design)", () => {
    const state = makeState([say("a")])
    expect(state.seenCommands.contains(0)).toBe(false)
    State.advance(state)
    expect(state.seenCommands.contains(0)).toBe(true)
  })

  it("stops at the end of the command list without running past it", () => {
    const atEnd = State.advance(makeState([say("a")]))
    const after = State.advance(atEnd)
    expect(after.commandIndex).toBe(1)
    expect(after.stopAfterRender).toBe(true)
  })

  it("leaves the index where a jump moved it", () => {
    const state = State.advance(makeState([new Jump(loc, "end"), say("a"), new Label(loc, "end"), say("b")]))
    expect(state.commandIndex).toBe(2)
  })
})

describe("State.makeDecision", () => {
  it("is a no-op when no decision is pending", () => {
    const state = makeState([say("a")])
    expect(State.makeDecision(0, state)).toBe(state)
  })

  it("is a no-op for an out-of-range id", () => {
    const base = makeState(branchingScript())
    const state = {
      ...base,
      decision: [
        { title: "left", jumpLabel: "L1" },
        { title: "right", jumpLabel: "L2" },
      ],
    }
    expect(State.makeDecision(-1, state)).toBe(state)
    expect(State.makeDecision(2, state)).toBe(state)
  })

  it("jumps to the item's label and clears the decision", () => {
    const base = makeState(branchingScript())
    const state = {
      ...base,
      commandIndex: 3,
      stopAfterRender: true,
      decision: [
        { title: "left", jumpLabel: "L1" },
        { title: "right", jumpLabel: "L2" },
      ],
    }
    const next = State.makeDecision(1, state)
    expect(next.commandIndex).toBe(state.labels["L2"])
    expect(next.decision).toBeNull()
    expect(next.stopAfterRender).toBe(false)
  })

  it("throws if the target label does not exist", () => {
    const state = { ...makeState([say("a")]), decision: [{ title: "a", jumpLabel: "nowhere" }] }
    expect(() => State.makeDecision(0, state)).toThrow("Target label does not exist.")
  })
})

describe("State.goToCommandDirect", () => {
  it("applies the 1-based target command", () => {
    const state = State.goToCommandDirect(2, makeState([say("a"), say("b")]))
    expect(state.commandIndex).toBe(2)
    expect(state.animatableState.text?.textNodes[0].text).toBe("b")
  })

  it("applies only that command, leaving the rest of the scene as it found it", () => {
    const state = State.goToCommandDirect(3, makeState([show("A1"), set(["$x", "=", 7]), say("a")]))
    expect(state.animatableState.text?.textNodes[0].text).toBe("a")
    expect(state.animatableState.sprites["A1"]).toBeUndefined()
    expect(state.variables["x"]).toBeUndefined()
  })

  it("clears a pending decision", () => {
    const base = makeState(branchingScript())
    const state = { ...base, commandIndex: 3, decision: [{ title: "left", jumpLabel: "L1" }] }
    expect(State.goToCommandDirect(1, state).decision).toBeNull()
  })

  it("is a no-op when out of bounds", () => {
    const state = makeState([say("a"), say("b")])
    expect(State.goToCommandDirect(0, state)).toBe(state)
    expect(State.goToCommandDirect(3, state)).toBe(state)
  })
})

describe("State.goToCommandByReplay", () => {
  it("replays everything before the target, so the scene is built", () => {
    const [state] = State.goToCommandByReplay(3, makeState([show("A1"), set(["$x", "=", 7]), say("a")]), [])
    expect(state.animatableState.text?.textNodes[0].text).toBe("a")
    expect(state.animatableState.sprites["A1"]).toBeDefined()
    expect(state.variables["x"]).toBe(7)
  })

  it("lands on the first stop at or after the target", () => {
    const [state] = State.goToCommandByReplay(1, makeState([show("A1"), say("a")]), [])
    expect(state.commandIndex).toBe(2)
    expect(state.animatableState.text?.textNodes[0].text).toBe("a")
  })

  it("takes the branch the recorded decision chose", () => {
    const [state] = State.goToCommandByReplay(9, makeState(branchingScript()), [1])
    expect(state.animatableState.text?.textNodes[0].text).toBe("right1")
  })

  it("follows jumps rather than walking past them", () => {
    const [state] = State.goToCommandByReplay(11, makeState(branchingScript()), [0])
    expect(state.animatableState.text?.textNodes[0].text).toBe("fin")
  })

  it("refuses a target past a decision it has no recorded answer for", () => {
    expect(refusalReason(() => State.goToCommandByReplay(9, makeState(branchingScript()), []))).toBe("short")
  })

  it("refuses a target in the branch the recorded decision did not choose", () => {
    expect(refusalReason(() => State.goToCommandByReplay(6, makeState(branchingScript()), [1]))).toBe("short")
  })

  it("refuses a target the story jumps over", () => {
    const start = makeState([say("a"), new Jump(loc, "L"), say("skipped"), new Label(loc, "L"), say("b")])
    expect(refusalReason(() => State.goToCommandByReplay(3, start, []))).toBe("short")
  })

  describe("on a story that jumps to a label it does not have", () => {
    const refusal = (cmdIndex: number, start: VnPlayerState, decisions: number[] = []): UnreachableCommandError => {
      try {
        State.goToCommandByReplay(cmdIndex, start, decisions)
      } catch (e) {
        if (e instanceof UnreachableCommandError) return e
        throw e
      }
      throw new Error("expected the replay jump to be refused")
    }

    it("refuses a target past that jump, and names the label", () => {
      const e = refusal(3, makeState([say("a"), new Jump(loc, "gone"), say("b")]))
      expect([e.reason, e.missingLabel]).toEqual(["label", "gone"])
    })

    it("refuses a target the story jumps over, when the walk looking for it runs into that jump", () => {
      const start = makeState([
        say("a"),
        new Jump(loc, "L"),
        say("skipped"),
        new Label(loc, "L"),
        say("b"),
        new Jump(loc, "gone"),
      ])
      const e = refusal(3, start)
      expect([e.reason, e.missingLabel]).toEqual(["label", "gone"])
    })

    it("refuses on a decision whose recorded answer leads there", () => {
      const start = makeState([say("a"), new Decision(loc, [{ title: "x", jumpLabel: "gone" }]), say("b")])
      const e = refusal(3, start, [0])
      expect([e.reason, e.missingLabel]).toEqual(["label", "gone"])
    })

    it("still reaches a target before that jump", () => {
      const [state] = State.goToCommandByReplay(2, makeState([say("a"), say("b"), new Jump(loc, "gone")]), [])
      expect(state.animatableState.text?.textNodes[0].text).toBe("b")
    })
  })

  it("reaches a target the story jumps over and then comes back to", () => {
    const start = makeState([
      new Jump(loc, "late"),
      new Label(loc, "early"),
      say("early line"),
      new Jump(loc, "end"),
      new Label(loc, "late"),
      say("late line"),
      new Jump(loc, "early"),
      new Label(loc, "end"),
      say("fin"),
    ])
    const [state, path] = State.goToCommandByReplay(2, start, [])
    expect(state.animatableState.text?.textNodes[0].text).toBe("early line")
    expect(State.fromPath(start, path)).toEqual(state)
  })

  it("returns a path that describes where it landed", () => {
    const start = makeState(branchingScript())
    const [state, path] = State.goToCommandByReplay(9, start, [1])
    expect(State.fromPath(start, path)).toEqual(state)
    expect(path.toShorthandPath()).toEqual([1, 0])
  })

  it("is a no-op past the end of the story", () => {
    const start = makeState([say("a"), say("b")])
    const [state] = State.goToCommandByReplay(3, start, [])
    expect(state).toEqual(State.runToStop(start))
  })

  it("refuses a target behind a loop with no stop in it", () => {
    const start = makeState([say("a"), new Label(loc, "L"), new Jump(loc, "L"), say("b")])
    expect(refusalReason(() => State.goToCommandByReplay(4, start, []))).toBe("loop")
  })

  it("refuses a target a loop with stops in it never lands on", () => {
    const start = makeState([new Label(loc, "top"), say("one"), say("two"), new Jump(loc, "top"), say("never")])
    expect(refusalReason(() => State.goToCommandByReplay(5, start, []))).toBe("loop")
  })

  it("refuses a target behind a loop with a single stop in it", () => {
    const start = makeState([new Label(loc, "top"), say("one"), new Jump(loc, "top"), say("never")])
    expect(refusalReason(() => State.goToCommandByReplay(4, start, []))).toBe("loop")
  })

  it("refuses a target in a story that loops before its first stop", () => {
    const start = makeState([new Label(loc, "L"), new Jump(loc, "L"), say("never")])
    expect(refusalReason(() => State.goToCommandByReplay(3, start, []))).toBe("loop")
  })

  it("still reaches a target past a loop that counts its way out", () => {
    const [start] = YamlParser.parseStory(
      "story:\n  - set: [$i, =, 0]\n  - label: top\n  - lap\n  - set: [$i, +=, 1]\n" +
        "  - jump:\n      to: top\n      if: [$i, <, 3]\n  - after\n",
      TEST_MANIFEST
    )
    const [state] = State.goToCommandByReplay(6, start, [])
    expect(state.animatableState.text?.textNodes[0].text).toBe("after")
    expect(state.variables["i"]).toBe(3)
  })

  it("leaves the player where it was when it refuses", () => {
    const player = new VnPlayer(
      makeState([new Label(loc, "top"), say("one"), say("two"), new Jump(loc, "top"), say("never")])
    )
    autorun(player)
    press(player)
    const [state, path] = [player.state, player.path]

    expect(refusalReason(() => player.goToCommandByReplay(5))).toBe("loop")
    expect(player.state).toBe(state)
    expect(player.path).toBe(path)
  })

  it("marks nothing as seen when it refuses", () => {
    const player = new VnPlayer(
      makeState([say("a"), new Jump(loc, "L"), say("skipped"), new Label(loc, "L"), say("b"), say("c")])
    )
    autorun(player)

    expect(refusalReason(() => player.goToCommandByReplay(3))).toBe("short")
    expect(player.state.seenCommands.toJSON()).toEqual([0])
  })
})

describe("updateLabels", () => {
  const labelAt = (line: number, name: string) => new Label({ startLine: line, endLine: line }, name)

  it("maps each label to its own index", () => {
    const [state, errors] = updateLabels({
      ...seedState(TEST_MANIFEST),
      commands: [say("a"), labelAt(2, "top"), say("b"), labelAt(4, "bottom")],
    })
    expect(errors).toEqual([])
    expect(state.labels).toEqual({ top: 1, bottom: 3 })
  })

  it("keeps the first definition and reports a duplicate at its own line", () => {
    const [state, errors] = updateLabels({
      ...seedState(TEST_MANIFEST),
      commands: [say("a"), labelAt(2, "top"), say("b"), labelAt(4, "top")],
    })
    expect(state.labels).toEqual({ top: 1 })
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toContain("already defined at line 2")
    expect(errors[0].location.startLine).toBe(4)
    expect(errors[0].level).toBe(ErrorLevel.WARNING)
  })
})

describe("VnPath.replayAsFarAsPossible", () => {
  it("keeps a path that still replays, and lands where it led", () => {
    const start = makeState([say("a"), say("b"), say("c"), say("d")])
    const player = new VnPlayer(start)
    autorun(player)
    press(player)
    press(player)

    const [state, path] = player.path.replayAsFarAsPossible(start)
    expect(path.toShorthandPath()).toEqual([2])
    expect(state.animatableState.text?.textNodes[0].text).toBe("c")
  })

  it("cuts the path where the story now ends earlier than it expects", () => {
    const before = makeState([say("a"), say("b"), say("c"), say("d")])
    const player = new VnPlayer(before)
    autorun(player)
    press(player)
    press(player)

    const after = makeState([say("a"), say("b")])
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(path.toShorthandPath()).toEqual([1])
    expect(state.animatableState.text?.textNodes[0].text).toBe("b")
  })

  it("cuts the path at a decision whose recorded answer no longer fits", () => {
    const before = makeState(branchingScript())
    const player = new VnPlayer(before)
    autorun(player)
    press(player)
    player.makeDecision(1)
    autorun(player)

    const after = makeState(
      branchingScript().map((cmd, i) => (i === 2 ? new Decision(loc, [{ title: "left", jumpLabel: "L1" }]) : cmd))
    )
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(path.getDecisions()).toEqual([])
    expect(state.decision).not.toBeNull()
  })

  it("cuts the path at a direct jump that now points past the end", () => {
    const before = makeState([say("a"), say("b"), say("c"), say("d")])
    const player = new VnPlayer(before)
    autorun(player)
    player.goToCommandDirect(4)

    const after = makeState([say("a"), say("b")])
    const [, path] = player.path.replayAsFarAsPossible(after)
    expect(path.containsDirectJump()).toBe(false)
  })

  it("cuts the path where the story now walks into a loop", () => {
    const before = makeState([say("a"), say("b"), say("c"), say("d")])
    const player = new VnPlayer(before)
    autorun(player)
    press(player)
    press(player)

    const after = makeState([say("a"), say("b"), new Label(loc, "L"), new Jump(loc, "L")])
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(path.toShorthandPath()).toEqual([1])
    expect(state.animatableState.text?.textNodes[0].text).toBe("b")
  })

  it("cuts the path at a decision whose run now walks into a loop", () => {
    const before = makeState(branchingScript())
    const player = new VnPlayer(before)
    autorun(player)
    press(player)
    player.makeDecision(1)
    autorun(player)

    const after = makeState(branchingScript().map((cmd, i) => (i === 8 ? new Jump(loc, "L2") : cmd)))
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(path.getDecisions()).toEqual([])
    expect(state.decision).not.toBeNull()
  })

  it("keeps nothing, and runs nothing, when the story now loops before its first stop", () => {
    const before = makeState([say("a"), say("b")])
    const player = new VnPlayer(before)
    autorun(player)
    press(player)

    const after = makeState([new Label(loc, "L"), new Jump(loc, "L"), say("a")])
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(state).toBe(after)
    expect(path.getActions()).toEqual([])
    expect(() => player.reloadStory(after)).not.toThrow()
  })

  it("cuts the path where the story now jumps to a label that is gone", () => {
    const player = new VnPlayer(makeState([say("a"), say("b"), say("c")]))
    autorun(player)
    press(player)
    press(player)

    const after = makeState([say("a"), say("b"), new Jump(loc, "gone"), say("c")])
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(path.toShorthandPath()).toEqual([1])
    expect(state.animatableState.text?.textNodes[0].text).toBe("b")
  })

  it("cuts the path at a decision whose answer now leads to a label that is gone", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)
    player.makeDecision(0)
    autorun(player)

    const after = makeState(
      branchingScript().map((cmd, i) => (i === 2 ? new Decision(loc, [{ title: "left", jumpLabel: "gone" }]) : cmd))
    )
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(path.getDecisions()).toEqual([])
    expect(state.decision).not.toBeNull()
  })

  it("keeps nothing when the story jumps to a label that is gone before its first stop", () => {
    const player = new VnPlayer(makeState([say("a"), say("b")]))
    autorun(player)
    press(player)

    const after = makeState([new Jump(loc, "gone"), say("a")])
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(state).toBe(after)
    expect(path.getActions()).toEqual([])
  })

  it("leaves a path that fromPath can still replay without throwing", () => {
    const before = makeState(branchingScript())
    const player = new VnPlayer(before)
    autorun(player)
    press(player)
    player.makeDecision(1)
    autorun(player)

    const after = makeState(
      branchingScript().map((cmd, i) => (i === 2 ? new Decision(loc, [{ title: "left", jumpLabel: "L1" }]) : cmd))
    )
    const [state, path] = player.path.replayAsFarAsPossible(after)
    expect(() => State.fromPath(after, path)).not.toThrow()
    expect(State.fromPath(after, path)).toEqual(state)
  })
})

describe("State.advanceUntilStop", () => {
  it("runs through non-stopping commands until a stop", () => {
    const state = State.advanceUntilStop(makeState([new Label(loc, "x"), say("a")]))
    expect(state.commandIndex).toBe(2)
    expect(state.animatableState.text?.textNodes[0].text).toBe("a")
  })

  it("throws EndlessLoopError on a command loop that never stops", () => {
    const state = makeState([new Label(loc, "loop"), new Jump(loc, "loop")])
    expect(() => State.advanceUntilStop(state)).toThrow(EndlessLoopError)
  })

  it("throws EndlessLoopError from the run to the first stop, too", () => {
    const state = makeState([new Label(loc, "loop"), new Jump(loc, "loop"), say("never reached")])
    expect(() => State.runToStop(state)).toThrow(EndlessLoopError)
  })
})

describe("State.loopJump", () => {
  it("finds the jump that closes a loop with no stop in it", () => {
    const start = makeState([say("a"), new Label(loc, "L"), set(["$x", "=", 1]), new Jump(loc, "L"), say("b")])
    expect(State.loopJump(State.advance(State.runToStop(start)))).toBe(3)
  })

  it("finds it from the stop before the loop, as skip mode and the wheel leave the player", () => {
    const start = makeState([say("a"), new Label(loc, "L"), new Jump(loc, "L"), say("b")])
    expect(State.loopJump(State.runToStop(start))).toBe(2)
  })

  it("walks past a loop that counts its way out, to the one that does not", () => {
    const [start] = YamlParser.parseStory(
      "story:\n  - a\n  - set: [$i, =, 0]\n  - label: count\n  - set: [$i, +=, 1]\n" +
        "  - jump:\n      to: count\n      if: [$i, <, 3]\n  - label: forever\n  - jump: forever\n",
      TEST_MANIFEST
    )
    expect(State.loopJump(State.runToStop(start))).toBe(6)
  })

  it("answers null for a story that reaches a stop after all", () => {
    expect(State.loopJump(State.runToStop(makeState([say("a"), say("b")])))).toBeNull()
  })

  it("leaves the commands the player has seen as they were", () => {
    const start = makeState([say("a"), new Label(loc, "L"), new Jump(loc, "L")])
    const stop = State.runToStop(start)
    const seen = JSON.stringify(stop.seenCommands.toJSON())
    State.loopJump(stop)
    expect(JSON.stringify(stop.seenCommands.toJSON())).toBe(seen)
  })
})

describe("State.fromShorthandPath", () => {
  it("restores a live state saved mid-script (advances only)", () => {
    const player = new VnPlayer(makeState([say("s1"), say("s2"), say("s3"), say("s4")]))
    autorun(player)
    press(player)
    press(player)

    const replayed = loadShorthand(player.startingState, player.path.toShorthandPath())
    expect(replayed.commandIndex).toBe(player.state.commandIndex)
    expect(replayed.animatableState.text).toEqual(player.state.animatableState.text)
    expect(replayed.decision).toBeNull()
  })

  it("restores a live state saved after a decision and a jump", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)
    player.makeDecision(0)
    autorun(player)
    press(player)
    press(player)

    const replayed = loadShorthand(player.startingState, player.path.toShorthandPath())
    expect(player.path.toShorthandPath()).toEqual([0, 2])
    expect(replayed.commandIndex).toBe(player.state.commandIndex)
    expect(replayed.animatableState.text).toEqual(player.state.animatableState.text)
  })

  it("respects which decision was made", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)
    player.makeDecision(1)
    autorun(player)

    const replayed = loadShorthand(player.startingState, player.path.toShorthandPath())
    expect(player.path.toShorthandPath()).toEqual([1, 0])
    expect(replayed.commandIndex).toBe(player.state.commandIndex)
    expect(replayed.animatableState.text).toEqual(player.state.animatableState.text)
  })

  it("restores a pending decision when the save ends on one", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)

    const replayed = loadShorthand(player.startingState, player.path.toShorthandPath())
    expect(replayed.commandIndex).toBe(player.state.commandIndex)
    expect(replayed.decision).toEqual(player.state.decision)
    expect(replayed.decision).not.toBeNull()
  })

  it("restores variables", () => {
    const commands = [set(["$hp", "=", 5]), say("a"), set(["$hp", "+=", 3]), say("b")]
    const player = new VnPlayer(makeState(commands))
    autorun(player)
    press(player)

    const replayed = loadShorthand(player.startingState, player.path.toShorthandPath())
    expect(player.state.variables).toEqual({ hp: 8 })
    expect(replayed.variables).toEqual(player.state.variables)
    expect(replayed.commandIndex).toBe(player.state.commandIndex)
  })
})

describe("path replay matches live play", () => {
  it("undo goes back exactly one stop", () => {
    const player = new VnPlayer(makeState([say("s1"), say("s2"), say("s3"), say("s4")]))
    autorun(player)
    press(player)
    press(player)
    player.undo()
    expect(player.state.commandIndex).toBe(2)
  })

  it("records nothing for an advance made at the end of the story", () => {
    const player = new VnPlayer(makeState([say("s1"), say("s2")]))
    autorun(player)
    press(player)
    const atEnd = player.path.toShorthandPath()

    press(player)
    press(player)
    press(player)

    expect(player.state.commandIndex).toBe(2)
    expect(player.path.toShorthandPath()).toEqual(atEnd)
  })

  it("survives an undo after advancing past the end of the story", () => {
    const player = new VnPlayer(makeState([say("s1"), say("s2")]))
    autorun(player)
    press(player)
    press(player)
    press(player)

    player.undo()
    expect(player.state.commandIndex).toBe(1)
  })

  const loopingScript = (): Command[] => [
    set(["$lap", "=", 0]),
    say("before"),
    new Label(loc, "loop"),
    set(["$lap", "+=", 1]),
    say("a line"),
    new Jump(loc, "loop"),
  ]

  it("records a skip around a loop, though it ends at the index it left", () => {
    const player = new VnPlayer(makeState(loopingScript()))
    autorun(player)
    press(player)
    const firstLap = player.state.commandIndex

    player.advanceUntilStop()

    expect(player.state.commandIndex).toBe(firstLap)
    expect(player.state.variables).toEqual({ lap: 2 })
    expect(player.path.toShorthandPath()).toEqual([2])
  })

  it("undoes exactly one lap of a loop walked by skipping", () => {
    const player = new VnPlayer(makeState(loopingScript()))
    autorun(player)
    press(player)
    player.advanceUntilStop()
    player.advanceUntilStop()

    player.undo()
    expect(player.state.variables).toEqual({ lap: 2 })
    expect(player.state.animatableState.text?.textNodes[0].text).toBe("a line")
  })

  it("does not skip into a command index seenCommands remembers from a longer script", () => {
    const player = new VnPlayer(makeState([say("s1"), say("s2"), say("s3")]))
    autorun(player)
    press(player)
    press(player)

    player.reloadStory(makeState([say("s1")]))
    expect(player.state.commandIndex).toBe(1)
    expect(player.state.seenCommands.contains(1)).toBe(true)

    expect(player.isNextCommandSeen()).toBe(false)
  })

  it("fromPath reproduces the live state after a decision", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)
    player.makeDecision(0)
    autorun(player)
    press(player)
    press(player)
    const replayed = State.fromPath(player.startingState, player.path)
    expect(replayed.commandIndex).toBe(player.state.commandIndex)
    expect(replayed.animatableState.text).toEqual(player.state.animatableState.text)
  })

  it("fromPath of the empty path is the first stop", () => {
    const replayed = State.fromPath(makeState(branchingScript()), VnPath.emptyPath())
    expect(replayed.commandIndex).toBe(1)
    expect(replayed.animatableState.text?.textNodes[0].text).toBe("one")
  })

  it("save -> load -> save -> load does not drift", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)
    player.makeDecision(0)
    autorun(player)
    press(player)
    const cmdIndexAtSave = player.state.commandIndex
    const shorthandAtSave = player.path.toShorthandPath()

    player.saveToSlot(0)
    player.loadFromSlot(0)
    expect(player.state.commandIndex).toBe(cmdIndexAtSave)
    expect(player.path.toShorthandPath()).toEqual(shorthandAtSave)
    player.saveToSlot(0)
    player.loadFromSlot(0)
    expect(player.state.commandIndex).toBe(cmdIndexAtSave)
    expect(player.path.toShorthandPath()).toEqual(shorthandAtSave)
  })

  it("undo walks back through the story one visible stop at a time", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)
    player.makeDecision(0)
    autorun(player)
    press(player)
    press(player)
    expect(player.state.commandIndex).toBe(11)

    player.undo()
    expect(player.state.commandIndex).toBe(6)
    player.undo()
    expect(player.state.commandIndex).toBe(5)
    player.undo()
    expect(player.state.commandIndex).toBe(3)
    expect(player.state.decision).not.toBeNull()
    player.undo()
    expect(player.state.commandIndex).toBe(1)
    player.undo()
    expect(player.state.commandIndex).toBe(1)
  })

  it("handles a decision as the very first stop", () => {
    const script = [
      new Decision(loc, [
        { title: "a", jumpLabel: "L1" },
        { title: "b", jumpLabel: "L2" },
      ]),
      new Label(loc, "L1"),
      say("a1"),
      new Jump(loc, "end"),
      new Label(loc, "L2"),
      say("b1"),
      new Label(loc, "end"),
      say("done"),
    ]
    const player = new VnPlayer(makeState(script))
    autorun(player)
    expect(player.state.decision).not.toBeNull()
    player.makeDecision(1)
    autorun(player)
    press(player)
    expect(player.path.toShorthandPath()).toEqual([1, 1])

    const replayed = loadShorthand(player.startingState, player.path.toShorthandPath())
    expect(replayed.commandIndex).toBe(player.state.commandIndex)

    player.undo()
    expect(player.state.animatableState.text?.textNodes[0].text).toBe("b1")
  })

  it("undo works across a replayed goto, which leaves an ordinary path behind it", () => {
    const player = new VnPlayer(makeState([say("s1"), say("s2"), say("s3"), say("s4")]))
    autorun(player)
    player.goToCommandByReplay(3)
    autorun(player)
    expect(player.path.toShorthandPath()).toEqual([2])
    press(player)
    player.undo()
    expect(player.state.commandIndex).toBe(3)
    expect(player.state.animatableState.text?.textNodes[0].text).toBe("s3")
  })

  it("records a direct goto, so undo pops the jump and puts you back where you were", () => {
    const player = new VnPlayer(makeState([say("s1"), say("s2"), say("s3"), say("s4")]))
    autorun(player)
    press(player)
    player.goToCommandDirect(4)
    expect(player.state.animatableState.text?.textNodes[0].text).toBe("s4")
    expect(player.path.containsDirectJump()).toBe(true)

    player.undo()
    expect(player.state.animatableState.text?.textNodes[0].text).toBe("s2")
    expect(player.path.containsDirectJump()).toBe(false)
  })

  it("does not reuse decisions made after a direct goto when replaying to a command", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    player.goToCommandDirect(2)
    press(player)
    player.makeDecision(0)
    autorun(player)

    expect(player.path.getDecisions()).toEqual([0])
    expect(player.path.getReplayableDecisions()).toEqual([])

    const before = player.state
    expect(refusalReason(() => player.goToCommandByReplay(6))).toBe("short")
    expect(player.state).toBe(before)
  })

  it("replays a path that carries on past a direct goto", () => {
    const start = makeState([say("s1"), say("s2"), say("s3"), say("s4")])
    const player = new VnPlayer(start)
    autorun(player)
    player.goToCommandDirect(3)
    press(player)

    expect(State.fromPath(start, player.path)).toEqual(player.state)
  })

  it("refuses a saved path that expects a decision the story never reaches", () => {
    const start = makeState([say("s1"), say("s2"), say("s3"), say("s4")])
    expect(() => State.fromShorthandPath(start, [0], 0)).toThrow(/past the end of the story/)
  })

  it("refuses a saved path whose advances run past the end of the story", () => {
    const start = makeState([say("s1"), say("s2")])
    expect(() => State.fromShorthandPath(start, [], 3)).toThrow(/past the end of the story/)
  })

  it("leaves the player where it was when it refuses a load", () => {
    const player = new VnPlayer(makeState([say("s1"), say("s2"), say("s3"), say("s4")]))
    autorun(player)
    press(player)
    press(player)
    press(player)
    player.saveToSlot(0)

    player.reloadStory(makeState([say("s1"), say("s2")]))
    const [state, path] = [player.state, player.path]

    expect(() => player.loadFromSlot(0)).toThrow(/past the end of the story/)
    expect(player.state).toBe(state)
    expect(player.path).toBe(path)
  })

  it("throws on an out-of-range decision id in a saved path", () => {
    const start = makeState(branchingScript())
    expect(() => State.fromShorthandPath(start, [5], 0)).toThrow(/Invalid decision id/)
  })

  it("refuses every save that does not fit with an IncompatibleSaveError", () => {
    expect(() => State.fromShorthandPath(makeState([say("s1"), say("s2")]), [], 3)).toThrow(IncompatibleSaveError)
    expect(() => State.fromShorthandPath(makeState([say("s1"), say("s2")]), [0], 0)).toThrow(IncompatibleSaveError)
    expect(() => State.fromShorthandPath(makeState(branchingScript()), [5], 0)).toThrow(IncompatibleSaveError)
  })

  it("refuses a save whose replay now jumps to a label that is gone", () => {
    const start = makeState([say("a"), new Jump(loc, "gone"), say("b")])
    expect(() => State.fromShorthandPath(start, [], 1)).toThrow(IncompatibleSaveError)
  })

  it("refuses a save whose replay now runs into a loop, rather than throwing the loop", () => {
    const start = makeState([say("s1"), new Label(loc, "loop"), new Jump(loc, "loop")])
    expect(() => State.fromShorthandPath(start, [], 1)).toThrow(IncompatibleSaveError)
  })

  it("refuses a save waiting on a decision a looping story never offers", () => {
    const start = makeState([say("s1"), new Label(loc, "top"), say("again"), new Jump(loc, "top")])
    expect(() => State.fromShorthandPath(start, [0], 0)).toThrow(IncompatibleSaveError)
  })

  it("throws when replaying a decision the story does not offer", () => {
    const start = makeState([say("s1"), say("s2")])
    const path = VnPath.emptyPath().makeDecision(0)
    expect(() => State.fromPath(start, path)).toThrow(/does not match the story/)
  })
})

describe("VnPlayer.canLoadFromSlot", () => {
  const savedOnS4 = (): VnPlayer => {
    const player = new VnPlayer(makeState([say("s1"), say("s2"), say("s3"), say("s4")]))
    autorun(player)
    press(player)
    press(player)
    press(player)
    player.saveToSlot(0)
    return player
  }

  it("answers yes for a save that fits", () => {
    expect(savedOnS4().canLoadFromSlot(0)).toBe(true)
  })

  it("answers no for a save that runs past the end of the story", () => {
    const player = savedOnS4()
    player.reloadStory(makeState([say("s1"), say("s2")]))
    expect(player.canLoadFromSlot(0)).toBe(false)
  })

  it("answers no for a save that answers a decision with an option that is gone", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)
    player.makeDecision(1)
    autorun(player)
    player.saveToSlot(0)

    const oneOption = branchingScript()
    oneOption[2] = new Decision(loc, [{ title: "left", jumpLabel: "L1" }])
    player.reloadStory(makeState(oneOption))
    expect(player.canLoadFromSlot(0)).toBe(false)
  })

  it("answers no for a save whose replay now loops", () => {
    const player = savedOnS4()
    player.reloadStory(makeState([say("s1"), new Label(loc, "loop"), new Jump(loc, "loop")]))
    expect(player.canLoadFromSlot(0)).toBe(false)
  })

  it("answers no for a save that jumps to a label the story no longer has", () => {
    const player = new VnPlayer(
      makeState([say("a"), new Jump(loc, "x"), say("skipped"), new Label(loc, "x"), say("b")])
    )
    autorun(player)
    press(player)
    player.saveToSlot(0)

    const renamed = new VnPlayer(
      makeState([say("a"), new Jump(loc, "x"), say("skipped"), new Label(loc, "y"), say("b")])
    )
    renamed.saves = player.saves
    expect(renamed.canLoadFromSlot(0)).toBe(false)
  })

  it("answers no for a slot with no save in it", () => {
    expect(savedOnS4().canLoadFromSlot(1)).toBe(false)
  })

  it("leaves the commands the player has seen exactly as they were", () => {
    const player = new VnPlayer(makeState(branchingScript()))
    autorun(player)
    press(player)
    player.makeDecision(1)
    autorun(player)
    player.saveToSlot(0)

    player.loadState(player.startingState)
    autorun(player)
    press(player)
    player.makeDecision(0)
    autorun(player)
    player.saveToSlot(1)

    const fresh = new VnPlayer(makeState(branchingScript()))
    fresh.saves = player.saves
    autorun(fresh)
    const seen = JSON.stringify(fresh.state.seenCommands.toJSON())

    expect(fresh.canLoadFromSlot(0)).toBe(true)
    expect(fresh.canLoadFromSlot(1)).toBe(true)
    expect(JSON.stringify(fresh.state.seenCommands.toJSON())).toBe(seen)
  })
})

describe("seeded identity", () => {
  const manifest = { ...TEST_MANIFEST, id: "a-project", title: "A Project" }

  it("copies the manifest's id and title into the starting state", () => {
    const state = seedState(manifest)
    expect(state.id).toBe("a-project")
    expect(state.title).toBe("A Project")
  })

  it("carries them through an advance", () => {
    const [state] = YamlParser.parseStory("story:\n  - a line\n  - another line\n", manifest)
    const advanced = State.advance(State.advance(state))
    expect(advanced.id).toBe("a-project")
    expect(advanced.title).toBe("A Project")
  })
})
