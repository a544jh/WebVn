import { Command } from "./Command"

// Stands in for a command naming an undeclared id. Substituted rather than dropped because saves are paths of
// command indices: removing a command would shift every later index and break every save.
export class NoOp extends Command {
  constructor(public readonly replaced: Command) {
    super(replaced.getSourceLocation())
  }
}
