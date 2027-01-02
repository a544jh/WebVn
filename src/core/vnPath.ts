import { EndlessLoopError, MissingLabelError, State, VnPlayerState } from "./state"

export interface PathStep {
  kind: "advance" | "decision" | "directJump"
  // Times for an advance, the chosen option for a decision, the target index for a direct jump.
  value: number
}

export class VnPath {
  private readonly path: VnAction[]

  private constructor(arr: VnAction[]) {
    this.path = arr
  }

  public static emptyPath(): VnPath {
    return new VnPath([])
  }

  public advance(): VnPath {
    const last = this.path[this.path.length - 1]
    if (last instanceof Advance) {
      const newLast = new Advance(last.times + 1)
      const newArr = this.path.slice(0, -1)
      newArr.push(newLast)
      return new VnPath(newArr)
    } else {
      return new VnPath([...this.path, new Advance(1)])
    }
  }

  public makeDecision(id: number): VnPath {
    return new VnPath([...this.path, new MakeDecision(id)])
  }

  public goToCommandDirect(id: number): VnPath {
    return new VnPath([...this.path, new GoToCommandDirect(id)])
  }

  public containsDirectJump(): boolean {
    return this.path.some((action) => action instanceof GoToCommandDirect)
  }

  public undo(steps: number): VnPath {
    let stepsLeft = steps
    const arr = [...this.path]
    while (stepsLeft !== 0) {
      const last = arr[arr.length - 1]
      if (last instanceof Advance) {
        if (last.times <= stepsLeft) {
          arr.pop()
          stepsLeft -= last.times
        } else if (last.times > stepsLeft) {
          arr.pop()
          arr.push(new Advance(last.times - stepsLeft))
          stepsLeft = 0
        }
      } else if (last !== undefined) {
        arr.pop()
        stepsLeft -= 1
      } else {
        return new VnPath([])
      }
    }
    return new VnPath(arr)
  }

  public getSteps(): PathStep[] {
    return this.path.map((action) => action.describe())
  }

  public getActions(): VnAction[] {
    return this.path
  }

  public getDecisions(): number[] {
    return this.path.filter((v) => v instanceof MakeDecision).map((d) => (d as MakeDecision).id)
  }

  // Only the decisions made before the first direct jump: after it, the answers belong to decisions a replay
  // from the top never asks, and one that happens to be in range would take a branch nobody picked.
  public getReplayableDecisions(): number[] {
    const firstJump = this.path.findIndex((action) => action instanceof GoToCommandDirect)
    const playthrough = firstJump === -1 ? this.path : this.path.slice(0, firstJump)
    return playthrough.filter((v) => v instanceof MakeDecision).map((d) => (d as MakeDecision).id)
  }

  public getRemainingAdvances(): number {
    const last = this.path[this.path.length - 1]
    if (last instanceof Advance) {
      return last.times
    }
    return 0
  }

  // Replays against a story that may have been edited, keeping the prefix that still applies. A step that now
  // walks into a loop or a missing label no longer applies; the stage reports it, not this.
  public replayAsFarAsPossible(startingState: VnPlayerState): [VnPlayerState, VnPath] {
    const first = orBroken(() => State.runToStop(startingState))
    if (first === null) return [startingState, VnPath.emptyPath()]
    let state = first
    const kept: VnAction[] = []
    for (const action of this.path) {
      const applied = action.tryPerform(state)
      if (applied === null) break
      state = applied[0]
      kept.push(applied[1])
      // A partly applied action means the story ran out inside it, so nothing after it can apply.
      if (applied[1] !== action) break
    }
    return [state, new VnPath(kept)]
  }

  // The save format: [...decisions, advances made after the last of them].
  public toShorthandPath(): number[] {
    if (this.containsDirectJump()) {
      throw new Error("Can't get shorthand of path containing a direct jump")
    }
    return [...this.getDecisions(), this.getRemainingAdvances()]
  }
}

abstract class VnAction {
  // The state reached and the part of the action that applied, or null when none of it does.
  public abstract tryPerform(state: VnPlayerState): [VnPlayerState, VnAction] | null

  public abstract describe(): PathStep

  public perform(state: VnPlayerState): VnPlayerState {
    const applied = this.tryPerform(state)
    if (applied === null || applied[1] !== this) {
      throw new Error("Could not replay action - path does not match the story")
    }
    return applied[0]
  }
}

class Advance extends VnAction {
  constructor(public readonly times: number) {
    super()
  }

  public describe(): PathStep {
    return { kind: "advance", value: this.times }
  }

  public tryPerform(state: VnPlayerState): [VnPlayerState, VnAction] | null {
    let done = 0
    for (let i = 0; i < this.times; i++) {
      const next = orBroken(() => State.advanceUntilStop(state))
      if (next === null || !State.appliedAny(state, next)) break
      state = next
      done++
    }
    if (done === 0) return null
    // A shortened run is worth keeping: a path is usually one long Advance.
    return [state, done === this.times ? this : new Advance(done)]
  }
}

class MakeDecision extends VnAction {
  constructor(public readonly id: number) {
    super()
  }

  public describe(): PathStep {
    return { kind: "decision", value: this.id }
  }

  public tryPerform(state: VnPlayerState): [VnPlayerState, VnAction] | null {
    // makeDecision no-ops on an out-of-range id; continuing would let the replay diverge from the path.
    const decided = orBroken(() => State.makeDecision(this.id, state))
    if (decided === null || decided === state) return null
    const next = orBroken(() => State.advanceUntilStop(decided))
    return next === null ? null : [next, this]
  }
}

class GoToCommandDirect extends VnAction {
  constructor(public readonly id: number) {
    super()
  }

  public describe(): PathStep {
    return { kind: "directJump", value: this.id }
  }

  public tryPerform(state: VnPlayerState): [VnPlayerState, VnAction] | null {
    const jumped = State.goToCommandDirect(this.id, state)
    if (jumped === state) return null
    return [jumped, this]
  }
}

// Null when the step goes round a loop or jumps to a label the story does not have.
function orBroken(step: () => VnPlayerState): VnPlayerState | null {
  try {
    return step()
  } catch (e) {
    if (e instanceof EndlessLoopError || e instanceof MissingLabelError) return null
    throw e
  }
}
