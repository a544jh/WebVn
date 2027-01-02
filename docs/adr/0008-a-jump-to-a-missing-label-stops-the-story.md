# A jump to a missing label stops the story

A `jump`, or a decision's option, names a label, and a renamed or mistyped label is an ordinary edit.
Nothing checked the name when the script was parsed. The story played until it reached the jump and
threw there, which left the reader on the line before with an error in the console and nothing on
screen, and the author with nothing in the gutter.

**A label the story does not have is reported as a `ParserError` at `ERROR` level, and the command that
names it stays in the story as it is.** The story still loads and still plays. When it reaches that jump,
or the reader picks that option, the stage stops it with its "Story error", the one a story that loops
endlessly gets.

## Why this is not ADR 0004

`0004-an-undeclared-reference-neutralizes-its-command.md` settles the same-looking problem the other way:
an id the manifest does not declare is a warning, and its command becomes a no-op the story walks
through. `ROUGH_EDGES.md` prescribed that shape for labels too, and it was decided against on
2027-01-02.

The difference is what the story does without the command. A `bg` that draws nothing leaves the scene
short of a picture, and the next line is still the next line. A `jump` is the script saying the next line
is *not* what comes next, so a no-op there sends the story on into whatever happens to be written below
it, usually the other branch. That reads as a story that works, telling something nobody wrote. An option
has it worse: there is no line for it to fall through to.

0004 chose `WARNING` because the story plays to the end and the marker says "something here does
nothing". Here the story does not play past the line, so the same rule gives `ERROR`, as it does for the
jump that closes a loop.

## Consequences

- **The story is not refused.** Everything up to the jump is worth previewing, which is ADR 0002's rule
  for a script, and neither export nor publish is gated on it. The author is told in red and decides.
- **A conditional jump stops the story whether or not its condition holds**, as it did before. The label
  is looked up first, so the mistake shows on every route through the line.
- **One error per command.** A line has one slot in the gutter, so a decision with two bad options gets
  one error that names both.
- **The replays stay quiet about it.** An edit's replay keeps the path up to the jump, a save that runs
  into it is an incompatible save, and a replay jump is refused, naming the label.
