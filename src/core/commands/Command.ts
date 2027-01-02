import { Reference } from "../manifest"
import { VnPlayerState } from "../state"
import { SourceLocation } from "./Parser"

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
  // The ids this command expects the manifest to declare, leaving out its own reserved values (`#`, `stop`).
  // A command that names an id and does not override this has its typos go unreported.
  public references(): Reference[] {
    return []
  }
  // The labels this command can send the story to. One that jumps and does not override this has its typos
  // go unreported.
  public jumpTargets(): JumpTarget[] {
    return []
  }
  // True when the command is still worth applying with an undeclared reference (Say); otherwise it becomes a NoOp.
  public survivesUndeclaredReference(): boolean {
    return false
  }
}
