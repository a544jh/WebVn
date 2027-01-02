import { Reference } from "../manifest"
import { VnPlayerState } from "../state"
import { SourceLocation } from "./Parser"

// A label a command can send the story to, and the option that does it when it is a decision's.
export interface JumpTarget {
  label: string
  option?: string
}

export abstract class Command {
  private location: SourceLocation
  constructor(location: SourceLocation) {
    this.location = location
  }
  public getSourceLocation(): SourceLocation {
    return this.location
  }
  public apply(state: VnPlayerState): VnPlayerState {
    return state
  }
  // The ids this command expects the manifest to declare. A command names its own reserved values
  // here - `#` a colour, `stop` silence - rather than the pass knowing them, so what a value means
  // stays with the command that gives it meaning.
  public references(): Reference[] {
    return []
  }
  // The labels this command can send the story to. Not references: those are the manifest's to answer,
  // and a label is the story's own - see controlFlow/jumpTargets.ts.
  public jumpTargets(): JumpTarget[] {
    return []
  }
  // Whether the command still does something worth doing when one of its references is undeclared. False
  // for a command that is nothing but its reference, which the pass then replaces with a NoOp; true
  // for `Say`, whose text does not depend on the actor it names. See
  // docs/adr/0004-an-undeclared-reference-neutralizes-its-command.md.
  public survivesUndeclaredReference(): boolean {
    return false
  }
}
