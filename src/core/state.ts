import { ConsecutiveIntegerSet } from "../lib/ConsecutiveIntegerSet"
import { Command } from "./commands/Command"
import { VnPath } from "./vnPath"
export interface VnPlayerState {
  // Inert: no command reads either. `id` is the save key, held here so a reload cannot write one project's
  // progress under another's (ADR 0001).
  readonly id: string
  readonly title: string
  readonly actors: Actors
  readonly backgrounds: Record<string, string>
  readonly audioAssets: Record<string, AudioAsset>
  readonly commandIndex: number
  // Counted as commands are applied; only changes in it mean anything, see `appliedAny`.
  readonly commandsApplied: number
  readonly commands: Command[]
  readonly labels: Record<string, number>
  readonly stopAfterRender: boolean
  readonly mode: TextMode
  readonly animatableState: AnimatableState
  readonly decision: DecisionItem[] | null
  readonly variables: Record<string, VnVariableValue>
  seenCommands: ConsecutiveIntegerSet // Mutable and shared on purpose: seen stays seen across undo and saves.
}

export interface AnimatableState {
  readonly text: TextBox | null
  readonly freeformInsertionPoint: FreeformInsertionPoint
  readonly freeformText: FreeformTextBox[]
  readonly sprites: Record<string, SpriteInstance>
  readonly background: Background
  readonly audio: AudioState
}

export type TextBox = ADVTextBox | null

interface ITextBox {
  type: TextBoxType
  textNodes: TextNode[]
}

export interface ADVTextBox extends ITextBox {
  type: TextBoxType.ADV
  nameTag?: ADVNameTag
}

export interface ADVNameTag {
  name: string
  color: string
}

export enum TextBoxType {
  ADV = "adv",
}

export enum TextMode {
  ADV = "adv",
  freeform = "freeform",
}

export interface FreeformTextBox {
  x: number
  y: number
  width: number
  textNodes: TextNode[]
}

export interface FreeformInsertionPoint {
  x: number
  y: number
  width: number
}

export interface TextNode {
  text: string
  characterDelay: number
  color: string
}

export interface DefaultActor extends Actor {
  nameTagColor: string
  textColor: string
}

export interface Actor {
  name?: string
  nameTagColor?: string
  textColor?: string
  // Declared name to filename.
  sprites?: Record<string, string>
}

export const NARRATOR_ACTOR_ID = "narrator"

// The engine's own two actors, and the only lowercase actor ids allowed.
export const DEFAULT_ACTOR_ID = "default"

export interface Actors {
  default: DefaultActor
  [NARRATOR_ACTOR_ID]: Actor
  [index: string]: Actor
}

export interface DecisionItem {
  title: string
  jumpLabel: string
}

export type VnVariableValue = string | number | boolean

// Keyed by the id `show` gave it, which defaults to the actor.
export interface SpriteInstance {
  actor: string
  sprite: string
  x: number
  y: number
  anchorX: number
  anchorY: number
}

// Here because the renderer and the manifest schema both depend on it.
export const isBackgroundColor = (image: string): boolean => image.charAt(0) === "#"

export interface Background {
  image: string
  panFrom?: ViewBox
  panTo?: ViewBox
  panDuration: number
  waitForPan: boolean
  transition: string
  transitionDuration: number
  transitionOptions?: unknown
  shouldTransition: boolean
}

export interface ViewBox {
  x: number
  y: number
  h: number
  w: number
}

export interface AudioAsset {
  file: string
  title?: string
  artist?: string
}

// `bgm: stop` stops the music, so the manifest schema rejects it as an audio id.
export const STOP_AUDIO_ID = "stop"

export interface AudioState {
  bgm: string | null
  loopBgm: boolean
  sfx: string | null
}

// Commands that may run without reaching a stop before the story counts as looping.
export const LOOP_LIMIT = 10000

export class EndlessLoopError extends Error {
  constructor() {
    super(`The story loops endlessly: ${LOOP_LIMIT} commands in a row without a stop`)
    this.name = "EndlessLoopError"
  }
}

export class MissingLabelError extends Error {
  constructor(public readonly label: string) {
    super("Target label does not exist.")
    this.name = "MissingLabelError"
  }
}

// A save that no longer replays. Every refusal throws this one type, so the Load menu can catch exactly these.
export class IncompatibleSaveError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "IncompatibleSaveError"
  }
}

// Why a replay jump was refused: the walk went round a loop, hit a missing label, or never passed the target.
export type ReplayRefusal = "loop" | "label" | "short"

const REFUSALS: Record<ReplayRefusal, string> = {
  loop: "the story loops on the way there",
  label: "the story jumps to a label it does not have on the way there",
  short: "this playthrough does not pass it",
}

export class UnreachableCommandError extends Error {
  constructor(cmdIndex: number, public readonly reason: ReplayRefusal, public readonly missingLabel?: string) {
    super(`Command ${cmdIndex} is not reached by replaying: ${REFUSALS[reason]}`)
    this.name = "UnreachableCommandError"
  }
}

function advance(state: VnPlayerState): VnPlayerState {
  if (state.decision !== null) return state

  let newState = { ...state }

  newState.animatableState = {
    ...state.animatableState,
    background: { ...state.animatableState.background, shouldTransition: false },
    audio: { ...state.animatableState.audio, sfx: null },
  }
  newState.stopAfterRender = false

  if (newState.commandIndex < newState.commands.length) {
    newState.seenCommands.add(newState.commandIndex)
    newState.commandsApplied++
    newState = newState.commands[newState.commandIndex].apply(newState)
    if (newState.commandIndex === state.commandIndex) newState.commandIndex++
  }

  // prevent render loop if we reach last command in state
  if (newState.commandIndex == newState.commands.length) newState.stopAfterRender = true

  return newState
}

// The jump that closes the loop, for the editor to mark. Walks on a fresh `seenCommands`, since `advance`
// marks what it applies and this walk is not the reader's.
function loopJump(state: VnPlayerState): number | null {
  let walk: VnPlayerState = { ...state, seenCommands: new ConsecutiveIntegerSet() }
  const firstSeen = new Map<string, number>()
  for (let step = 0; step <= 2 * LOOP_LIMIT; step++) {
    const at = position(walk)
    const lapStart = firstSeen.get(at)
    if (lapStart !== undefined) return closingJump(walk, step - lapStart)
    firstSeen.set(at, step)
    walk = advance(walk)
    if (walk.stopAfterRender) return null
  }
  return null
}

function closingJump(walk: VnPlayerState, lapLength: number): number | null {
  let jump: number | null = null
  for (let i = 0; i < lapLength; i++) {
    const from = walk.commandIndex
    walk = advance(walk)
    if (walk.commandIndex <= from && (jump === null || from > jump)) jump = from
  }
  return jump
}

// The one test of whether an advance did anything; the recorder and the replay must agree on it. Object
// identity is no substitute (`advance` rebuilds the snapshot even at the end), nor is the index (a loop
// comes back to where it started).
function appliedAny(before: VnPlayerState, after: VnPlayerState): boolean {
  return after.commandsApplied !== before.commandsApplied
}

function makeDecision(id: number, state: VnPlayerState): VnPlayerState {
  if (state.decision === null) return state
  if (id < 0 || id > state.decision.length - 1) return state
  const item = state.decision[id]

  const newState = { ...state }
  if (state.labels[item.jumpLabel] === undefined) {
    throw new MissingLabelError(item.jumpLabel)
  }
  newState.commandIndex = state.labels[item.jumpLabel]
  newState.stopAfterRender = false
  newState.decision = null
  return newState
}

// Teleports the index and applies the target onto whatever is loaded, so no path can express it.
function goToCommandDirect(cmdIndex: number, state: VnPlayerState): VnPlayerState {
  if (cmdIndex < 1 || cmdIndex > state.commands.length) {
    return state
  }
  state = { ...state, commandIndex: cmdIndex - 1, decision: null }
  return advance(state)
}

// Replays from the beginning, answering decisions from `decisions`, until the target has been applied, and
// lands on the next stop. The index being past the target is not enough: a jump may have skipped over it.
function goToCommandByReplay(
  cmdIndex: number,
  startingState: VnPlayerState,
  decisions: number[]
): [VnPlayerState, VnPath] {
  try {
    return replayToCommand(cmdIndex, startingState, decisions)
  } catch (e) {
    if (e instanceof EndlessLoopError) throw new UnreachableCommandError(cmdIndex, "loop")
    if (e instanceof MissingLabelError) throw new UnreachableCommandError(cmdIndex, "label", e.label)
    throw e
  }
}

// A walk that returns to the same position with no decision answered in between goes round forever.
// A command that steers on anything but the index and the variables has to be added here.
const position = (state: VnPlayerState): string => `${state.commandIndex} ${JSON.stringify(state.variables)}`

function replayToCommand(cmdIndex: number, startingState: VnPlayerState, decisions: number[]): [VnPlayerState, VnPath] {
  let reached = false
  const step = (from: VnPlayerState): VnPlayerState => {
    if (from.commandIndex === cmdIndex - 1) reached = true
    return advance(from)
  }

  let path = VnPath.emptyPath()
  let state = runToStop(startingState, step)
  if (cmdIndex < 1 || cmdIndex > startingState.commands.length) {
    return [state, path]
  }

  let nextDecision = 0
  let steps = 0
  let visited = new Set<string>()
  while (!reached) {
    if (state.decision !== null) {
      if (nextDecision >= decisions.length) throw new UnreachableCommandError(cmdIndex, "short")
      const id = decisions[nextDecision++]
      const decided = makeDecision(id, state)
      if (decided === state) throw new UnreachableCommandError(cmdIndex, "short")
      path = path.makeDecision(id)
      state = advanceUntilStop(decided, step)
      visited = new Set()
      continue
    }

    visited.add(position(state))
    const before = state
    state = advanceUntilStop(state, step)
    if (!appliedAny(before, state)) throw new UnreachableCommandError(cmdIndex, "short")
    path = path.advance()
    if (visited.has(position(state)) || ++steps > LOOP_LIMIT) throw new UnreachableCommandError(cmdIndex, "loop")
  }

  return [state, path]
}

function advanceUntilStop(state: VnPlayerState, step = advance): VnPlayerState {
  let advances = 0
  state = step(state)
  while (!state.stopAfterRender) {
    state = step(state)
    advances++
    if (advances > LOOP_LIMIT) throw new EndlessLoopError()
  }
  return state
}

// The automatic run to the first stop, which is never recorded in a path.
function runToStop(state: VnPlayerState, step = advance): VnPlayerState {
  let advances = 0
  while (!state.stopAfterRender) {
    state = step(state)
    advances++
    if (advances > LOOP_LIMIT) throw new EndlessLoopError()
  }
  return state
}

function fromPath(startingState: VnPlayerState, path: VnPath): VnPlayerState {
  let state = runToStop(startingState)
  for (const action of path.getActions()) {
    state = action.perform(state)
  }
  return state
}

// Refuses an advance that applies nothing: the next undo could not replay it.
function savedAdvance(state: VnPlayerState): VnPlayerState {
  const next = advanceUntilStop(state)
  if (!appliedAny(state, next)) throw new IncompatibleSaveError("Saved path runs past the end of the story")
  return next
}

// A loop or a missing label is an IncompatibleSaveError too; anything else escaping would stop the Load menu
// drawing at all.
function fromShorthandPath(
  startingState: VnPlayerState,
  decisions: number[],
  remainingAdvances: number
): [VnPlayerState, VnPath] {
  try {
    return replayShorthandPath(startingState, decisions, remainingAdvances)
  } catch (e) {
    if (e instanceof EndlessLoopError) throw new IncompatibleSaveError("Saved path runs into a loop in the story")
    if (e instanceof MissingLabelError)
      throw new IncompatibleSaveError(`Saved path jumps to a label that is gone: ${e.label}`)
    throw e
  }
}

function replayShorthandPath(
  startingState: VnPlayerState,
  decisions: number[],
  remainingAdvances: number
): [VnPlayerState, VnPath] {
  let path = VnPath.emptyPath()
  let state = runToStop(startingState)
  for (const id of decisions) {
    let advances = 0
    while (state.decision === null) {
      state = savedAdvance(state)
      path = path.advance()
      advances++
      if (advances > LOOP_LIMIT) throw new EndlessLoopError()
    }
    const decided = makeDecision(id, state)
    if (decided === state) {
      throw new IncompatibleSaveError("Invalid decision id in saved path")
    }
    path = path.makeDecision(id)
    state = advanceUntilStop(decided)
  }
  while (remainingAdvances > 0) {
    state = savedAdvance(state)
    path = path.advance()
    remainingAdvances--
  }
  return [state, path]
}

export const State = {
  advance,
  appliedAny,
  makeDecision,
  goToCommandDirect,
  goToCommandByReplay,
  loopJump,
  advanceUntilStop,
  runToStop,
  fromShorthandPath,
  fromPath,
}
