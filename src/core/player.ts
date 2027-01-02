import { IncompatibleSaveError, State, VnPlayerState } from "./state"
import { VnPath } from "./vnPath"
import "./commands/controlFlow/Decision"
import "./commands/controlFlow/Label"
import "./commands/controlFlow/Jump"
import "./commands/text/TextBox"
import "./commands/text/FreeformPos"
import "./commands/text/Mode"
import "./commands/controlFlow/variables"
import "./commands/sprites/Show"
import "./commands/sprites/Hide"
import "./commands/backgrounds/Background"
import "./commands/audio/Bgm"
import "./commands/audio/Sfx"
import { ConsecutiveIntegerSet } from "../lib/ConsecutiveIntegerSet"
import { VnGlobalSaveData, VnSaveSlotData } from "./save"

export class VnPlayer {
  public state: VnPlayerState
  public path: VnPath
  public startingState: VnPlayerState
  public saves: VnSaveSlotData[]

  constructor(state: VnPlayerState, saveData?: VnGlobalSaveData) {
    this.state = state
    this.path = VnPath.emptyPath()
    this.startingState = this.state
    this.saves = saveData?.saves ?? []
    if (saveData) this.state.seenCommands = ConsecutiveIntegerSet.fromJSON(saveData.seenCommands)
  }

  // Records only an advance made from a stop that applied something: replay asks the same `appliedAny`, and a
  // recorded action it cannot walk makes the next undo throw.
  public advance(): void {
    const newState = State.advance(this.state)
    if (this.state.stopAfterRender && State.appliedAny(this.state, newState)) {
      this.path = this.path.advance()
    }
    this.state = newState
  }

  public advanceUntilStop(): void {
    const newState = State.advanceUntilStop(this.state)
    if (this.state.stopAfterRender && State.appliedAny(this.state, newState)) {
      this.path = this.path.advance()
    }
    this.state = newState
  }

  public makeDecision(id: number): void {
    const newState = State.makeDecision(id, this.state)
    if (newState !== this.state) this.path = this.path.makeDecision(id)
    this.state = newState
  }

  // Recorded, so undo can pop it; it also makes the path unsaveable until it is popped.
  public goToCommandDirect(cmdIndex: number): void {
    this.state = State.goToCommandDirect(cmdIndex, this.state)
    this.path = this.path.goToCommandDirect(cmdIndex)
  }

  // Tried on a fresh `seenCommands` first: a refused jump may have walked the whole story, and the reader saw
  // none of it.
  public goToCommandByReplay(cmdIndex: number): void {
    const decisions = this.path.getReplayableDecisions()
    State.goToCommandByReplay(cmdIndex, { ...this.startingState, seenCommands: new ConsecutiveIntegerSet() }, decisions)
    const [state, path] = State.goToCommandByReplay(cmdIndex, this.startingState, decisions)
    this.state = state
    this.path = path
  }

  // Assigns nothing until the replay has succeeded, as does `loadFromSlot`.
  public undo(): void {
    const path = this.path.undo(1)
    this.state = State.fromPath(this.startingState, path)
    this.path = path
  }

  // Bounded, because `seenCommands` survives a reload and can point past the end of a script edited shorter.
  public isNextCommandSeen(): boolean {
    if (this.state.commandIndex >= this.state.commands.length) return false
    return this.state.seenCommands.contains(this.state.commandIndex)
  }

  public saveToSlot(slot: number): void {
    const save = {
      path: this.path.toShorthandPath(),
      timestamp: new Date().getTime(),
    }
    this.saves[slot] = save
  }

  public loadFromSlot(slot: number): void {
    const save = this.saves[slot]
    if (save === undefined) throw new Error("No save at slot " + slot)
    const [state, path] = replaySave(this.startingState, save)
    this.state = state
    this.path = path
  }

  // A trial replay, on a fresh `seenCommands` so that checking a save does not mark its route as read.
  public canLoadFromSlot(slot: number): boolean {
    const save = this.saves[slot]
    if (save === undefined) return false
    try {
      replaySave({ ...this.startingState, seenCommands: new ConsecutiveIntegerSet() }, save)
      return true
    } catch (e) {
      if (e instanceof IncompatibleSaveError) return false
      throw e
    }
  }

  // The script was edited: keeps the path, as far as it still replays against the new story.
  public reloadStory(state: VnPlayerState): void {
    // Carried over by hand, since every seed mints its own set.
    state.seenCommands = this.state.seenCommands
    const [newState, keptPath] = this.path.replayAsFarAsPossible(state)
    this.state = newState
    this.startingState = state
    this.path = keptPath
  }

  // Puts back a path from another session of the same story, after a rename has rebuilt the player.
  public restorePath(path: VnPath): void {
    this.path = path
    this.reloadStory(this.startingState)
  }

  public loadState(state: VnPlayerState): void {
    state.seenCommands = this.state.seenCommands
    this.state = state
    this.startingState = state
    this.path = VnPath.emptyPath()
  }

  public getGlobalSaveData(): VnGlobalSaveData {
    return {
      seenCommands: this.state.seenCommands.toJSON(),
      saves: this.saves,
    }
  }
}

const replaySave = (startingState: VnPlayerState, save: VnSaveSlotData): [VnPlayerState, VnPath] =>
  State.fromShorthandPath(startingState, save.path.slice(0, -1), save.path.slice(-1)[0])
