import { VnPlayerState } from "../../state"
import { JumpTarget } from "../Command"
import { ErrorLevel, ParserError } from "../Parser"

// Checking that every label the story can be sent to is one it has, once the commands are built and
// the labels collected. docs/adr/0008-a-jump-to-a-missing-label-stops-the-story.md.
//
// **An ERROR, and the command is left as it is**, where an undeclared id is a WARNING and a no-op
// (references.ts): a story that went on to the next line instead would be in a scene nobody sent it to.
// So the story still loads and plays up to that jump, where the stage shows its Story error.
//
// One error per command, naming every target that is missing: a line has one slot in the gutter, so a
// second error against the same decision would hide the first.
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
