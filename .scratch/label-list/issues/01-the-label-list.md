# 01: The label list

Status: ready-for-agent

Blocked by: `.scratch/asset-panel/issues/01-the-asset-panel.md`, for the column it sits in - that
ticket builds the column as two stacked panels with the asset panel taking the remaining height, so
this one fills a space that is already there.

## What to build

A second panel under the assets one, listing every `label:` in the story with the line it is on.
Clicking one takes the playhead there. Drawn on all four artboards.

## Most of this already exists

`state.labels` is `Record<string, number>` - name to command index - rebuilt by `updateLabels` on
every parse. A command carries its `SourceLocation`, so a label's line is
`commands[index].getSourceLocation().startLine`.

`VnEditor.goToLine(line)` already does the rest, including the part that is not obvious: when the
script buffer is dirty it reloads the story first and truncates the path to what still replays,
because a path describing the old script would be waiting to break the next undo. Today only a
gutter click reaches it.

**So the whole ticket is a list and one new public method.** `goToLabel(name)` on `VnEditor`:
resolve the name through `this.player.state.labels`, turn the index into a line, call the private
`goToLine`. Keep the resolution inside `VnEditor` rather than having the panel compute a line - the
panel should name a label, not a position, and `state.labels` is the map that turns one into the
other.

## When it redraws

`renderer.onRenderCallbacks`, which is what `wireDebugPanel` already uses for the same shape of
problem. Two things change under it and both arrive on a render: the set of labels (on a reparse)
and which one the playhead is inside (on every move).

Not `onManifestAdoptedCallbacks` - that is ticket 01's trigger and labels have nothing to do with
the manifest.

## The current label

The last label at or before `state.commandIndex`. Marked with **a rule and weight over a quiet
fill**, and the rule is `--vn-editor-marker-position` - the playhead's own blue, the same the script
gutter paints on the same line. It is one fact, so it should not be stated in a second vocabulary,
and none of the three status colours is spent on it.

Before the first label there is no current label and nothing is marked. That is a real state - a
story whose first label is at line 31 spends its opening in it - and not an error.

Amended 2027-01-01, as landed: the rule is the last label *before* `commandIndex`, not at-or-before
it as the first paragraph says. At a stop the field points at the next command, so a label sitting
exactly at `commandIndex` is one the story is about to pass through, not one it is inside
(`aa710e5`); `currentLabel()`'s comment keeps the reasoning.

## What the list is, and is not

**It is as fresh as the last parse.** It says what the preview is running, not what the buffer says.
An author who types a new `label:` does not see it until the script is reparsed, which is the same
contract `setPositionMarker` already has, and stating it here is what stops someone "fixing" it with
a parse per keystroke.

Empty state: `This script has no labels.` - centred and muted, the `.vn-picker-empty` treatment. A
short story with no labels is completely ordinary, so this is a statement and not a warning.

## The jump mode question, which is NOT settled here

`goToLine` honours the replay/direct radio, so a label click inherits it. Replaying to a label the
current path cannot reach is meaningless - the replay walks from the top answering recorded
decisions and stops where they run out, which for an unreachable label is somewhere that is not it.

**This ticket does not change that.** It ships the list against today's behaviour. The follow-up is
a `GoToLabel` action recorded on `VnPath`: a label is the only jump target that survives an edit,
where `GoToCommandDirect`'s raw index silently means a different command after an insertion. That is
a `core/` change with its own blast radius - `VnPath`, `PathStep`, `getReplayableDecisions`,
`goToCommandByReplay` - and it wants its own ticket outside this tranche.

Recorded here so the next reader can tell this was decided rather than overlooked.

Amended: the silence was settled the same day, in `b3d0e03` - a replay jump that stops short of its
label now refuses with `UnreachableCommandError` (reason `short`) instead of landing somewhere that
is not it, and `1645035` says the refusal out loud in the message line beside the tools. What
remains open is the part this section always kept: a `GoToLabel` action recorded on `VnPath`, still
its own ticket outside this tranche.

A sync bug in the wiring found after this landed, in Firefox: the radio is page markup that outlives
any one session, and every boot mints a fresh editor at its `replay` default, so a refresh - Firefox
restores the checked radio before any script runs, measured - or a Back and back in left the radio
wearing a mode the editor was not in. `wireJumpMode` now reads the radio's state into the editor at
wiring time as well as listening for changes; the radio wins because it is what the author can see.

## The canvas arrived, and its pixels are adopted except one

Landed 2027-01-01. The design canvas was unreachable when this ticket shipped - the header of
labelPanel.css says so, and `#vn-label-panel`'s 240px was flagged in chrome.css as a judgment call
taken without it. The canvas has now arrived (the published WebVn.html, which draws the panel in all
twenty editor artboards, consistently) and its pixels are adopted: the 188px panel height, the row's
`3px 10px 3px 7px` padding, the trailing `line N` at 11px in place of a bare count at 12px, and the
current row's 700 weight. Two things the canvas says and this keeps its own way: the current row
keeps its quiet fill (the canvas draws rule + weight only; the fill is what makes the current label
findable in a long list - decided with the designer 2027-01-01), and the list stays scrollable
rather than the canvas's `overflow: hidden`, which is static-drawing tidiness a real list cannot
have. Everything else the canvas drew - column widths, the tool row, the badge, the tab colours -
the panel already matched.

## The refusal, said out loud

Landed 2027-01-01, after the first test session in the dev server. A refused replay jump marked the
script's gutter and turned its tab orange, and that is too quiet: an author who clicked a label in
the panel is often looking at the stage or the list, not the gutter, and the refusal read as
"nothing happened". `VnEditor.onJumpRefusedCallbacks` now carries the same sentence the gutter
says - both wordings, picked by the reason as before - and `src/index.ts` wires it to the message
line beside the tool buttons, the session's one-sentence surface already shared by Copy player link
and Export ZIP. The gutter marker stays: it is the same news against the line, not a second
vocabulary.

## What the review changed

Landed 2027-01-01, from the review of the pull request.

- **The rows are kept across renders**, edited in place and never replaced. Replacing them on every
  render reset the list's scroll, dropped the focus, and made ten thousand frames of a looping story
  take seconds. **And the press does not move the focus; the click does.** The editor's blur renders
  and scrolls, and in the middle of a click that lost it, so the first click on a label did nothing
  whenever the script had the focus. A suite sees this only with a real mouse (`userEvent`), since
  `row.click()` has no press.
- **`goToLabel` reloads a dirty buffer before it looks the name up, and jumps to the command** rather
  than to a line read off the old parse. It no longer goes through `goToLine`; both go through
  `goToCommand`.
- **A replay that jumps over the label is refused too.** `short` covered only the decisions running
  out; the label of the branch not taken still landed in the other branch. Looking for it past the jump
  can run the walk into a `jump` to a label that does not exist, which threw out of the click; that is
  a third reason, `label`, and its message names the label.
- **A refusal is over once it is not news.** `onJumpRefusedCallbacks` is `onJumpRefusalCallbacks` and
  is called with null when a later jump gets there or the script is parsed again, which takes the
  marker and the message down together. A blur's own jump back to the playhead is not one the author
  asked for, so it is never reported. The wiring is `wireJumpRefusal` in `src/sessionTools.ts`, where
  a suite reaches it, and it clears the line only while the line still says the refusal.

## One dependency worth knowing about

`updateLabels` throws a bare `Error("Label x already exists in story.")` on a duplicate label
(`Label.ts:33`). A list keyed on `state.labels` is only as reliable as that map, and
`SCRIPT_INCLUDES.md` already prescribes turning the throw into a returned `ParserError` and calls it
*"worth doing now regardless of whether any of this is built"*. Not a blocker - a duplicate label
takes the whole parse down today, so the list is never asked to draw one - but the fix belongs
before anything else leans on that map.

Landed: `d8dd0cb` turned the throw into the returned `ParserError` - first definition wins, the
duplicate reports at its own line. The level is WARNING (`d712323`): the story comes back playable
either way, and the script tab's rule says orange is a story built with lines that do nothing.

## Tests

`test/browser/`, through `startEditor`:

- a script with three labels lists all three with their lines
- clicking one moves the playhead, and the position marker follows
- the label the playhead is inside is the marked one, and it changes as the story advances
- a script with no labels shows the empty state
- a reparse that adds a label adds a row
