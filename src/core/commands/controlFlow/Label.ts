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
//
// The level is WARNING, not ERROR: the story comes back playable either way, and the script tab's
// own rule says red is a story that could not be built as written while orange is one built with
// lines that do nothing - a second definition of a label is exactly a line that does nothing.
export function updateLabels(state: VnPlayerState): [VnPlayerState, ParserError[]] {
  const newState = { ...state }
  // Not `{}`. A plain object answers `constructor`, `toString` and friends from its prototype, so
  // a label named after one of those would find the prototype's member at the duplicate check
  // below, read as already defined, and hand that function to `commands[...]` - throwing a
  // TypeError out of the parser, the exact failure this function was rewritten to never do. The
  // map is read at state.ts's jumpLabel lookup and `VnEditor.goToLabel` too; both are hardened by
  // this one line.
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
