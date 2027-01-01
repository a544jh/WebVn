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

// Rebuilds the label map on every parse. A duplicate label reports a ParserError at its own line
// and keeps the first definition - jumps to the label resolve to it. It used to throw a bare
// Error, which took the whole parse down with it; design-docs/SCRIPT_INCLUDES.md prescribes the
// returned errors, because with includes two files both defining `start` becomes an ordinary
// mistake and an uncaught throw out of the parser takes down the editor. The message names the
// first definition's line, so the mark at the duplicate and the sentence beside it carry both
// source locations between them.
export function updateLabels(state: VnPlayerState): [VnPlayerState, ParserError[]] {
  const newState = { ...state }
  const labels: Record<string, number> = {}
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
            ErrorLevel.ERROR
          )
        )
      }
    }
  })
  newState.labels = labels
  return [newState, errors]
}
