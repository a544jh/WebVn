import { z } from "zod"
import { VnPlayerState } from "../../state"
import { Command } from "../Command"
import { ErrorLevel, makeZodCmdHandler, ParserError, registerCommandHandler, SourceLocation } from "../Parser"
import "./Jump"

const LabelCommandSchema = z.string()

type LabelCommand = z.infer<typeof LabelCommandSchema>

export class Label extends Command {
  public name: string

  constructor(location: SourceLocation, cmd: LabelCommand) {
    super(location)
    this.name = cmd
  }

  public apply(state: VnPlayerState): VnPlayerState {
    return { ...state, stopAfterRender: false }
  }
}

registerCommandHandler("label", makeZodCmdHandler(LabelCommandSchema, Label))

// A duplicate label warns on its own line, and jumps resolve to the first definition.
export function updateLabels(state: VnPlayerState): [VnPlayerState, ParserError[]] {
  const newState = { ...state }
  // No prototype, so a label named `constructor` or `toString` does not read as already defined.
  const labels: Record<string, number> = Object.create(null)
  const errors: ParserError[] = []
  state.commands.forEach((command, index) => {
    if (command instanceof Label) {
      const label = command.name
      const first = labels[label]
      if (first === undefined) {
        labels[label] = index
      } else {
        const firstLine = state.commands[first].getSourceLocation().startLine
        errors.push(
          new ParserError(
            `Label ${label} is already defined at line ${firstLine}.`,
            command.getSourceLocation(),
            ErrorLevel.WARNING
          )
        )
      }
    }
  })
  newState.labels = labels
  return [newState, errors]
}
