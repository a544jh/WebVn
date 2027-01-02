import { VnPlayerState } from "../../state"
import { JumpTarget } from "../Command"
import { ErrorLevel, ParserError } from "../Parser"

// Reports jumps to labels the story does not have, as errors. The command is left in place: as a no-op it
// would send the story into the next line, a scene nobody sent it to (ADR 0008).
// One error per command, because a line has one slot in the gutter.
export const checkJumpTargets = (state: VnPlayerState): ParserError[] =>
  state.commands.flatMap((command) => {
    const missing = command.jumpTargets().filter(({ label }) => state.labels[label] === undefined)
    if (missing.length === 0) return []
    return [new ParserError(missing.map(missingTarget).join(" "), command.getSourceLocation(), ErrorLevel.ERROR)]
  })

const missingTarget = ({ label, option }: JumpTarget): string =>
  option === undefined
    ? `This jump goes to "${label}", a label the story does not have, so the story cannot continue here.`
    : `The option "${option}" goes to "${label}", a label the story does not have, so the story cannot continue if it is picked.`
