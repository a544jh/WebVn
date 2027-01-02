# Editor

Autocompletion, command documentation, list continuation on Enter and find-in-file for the script editor, and
the CodeMirror 6 migration underneath them.

Status: design, nothing here is implemented yet.

## CodeMirror 5 is archived

The CodeMirror 5 repository became read-only in April 2026: no more releases, security fixes included. The
migration to CodeMirror 6 is a question of when, not whether, and nothing new should be built on 5.x that would
have to be built again.

## The four features, and which of them care

**Find in file.** Three addon imports and a stylesheet on 5.x, `search()` and `searchKeymap` on 6. Do it now on
5.x; it is disposable.

**List continuation on Enter.** A custom Enter binding on either. The hard part is deciding what to insert: a new
item under `story:` wants `- `, a line inside a `bg:` mapping wants indentation only. That is the same question
autocompletion has to answer.

**Autocompletion.** A flat list of command keys is close to useless. What earns its place is context:

| Cursor position | Should offer |
| --- | --- |
| item in `story:` | command keys, plus actor names for the `Name: "text"` shorthand |
| inside a `bg:` mapping | `image`, `transition`, `duration`, `pan` |
| a `transition:` value | registered transition names |
| a `jump:` value | label names from `state.labels` |
| an `image:` / `sprite:` / `audio:` value | asset ids from the manifest |

CodeMirror 5 exposes only a stream tokenizer, so finding the YAML context means indentation-and-regex
heuristics, which are weakest in exactly the nested positions above. `@codemirror/lang-yaml` gives a syntax tree
that answers it directly. This is the one feature where the library changes what is possible, and so it is the
argument for migrating.

**Documentation popup.** A field on the completion object in 6, hand-rolled in 5.x.

## Derive the completions, do not list them

`makeZodCmdHandler` in `Parser.ts` closes over a Zod schema that already knows every command's arguments, but
the registry keeps only the handler. Keep both, and one registration feeds parsing, the completion list and the
popup, with `.describe()` carrying the doc text. `Background.ts` already does this for transitions with
`registeredSchemas`. Completions then cannot go stale when a command is added. Do this regardless of the
migration.

Asset ids and actor names come from `src/editor/declarations.ts`, the walk the asset panel uses. Undeclared files
must not be offered as ids.

## What the migration costs

`src/editor/editor.ts` is the only consumer, but it is a rewrite rather than a port: in CodeMirror 6 state is
immutable, changes are transactions and features are extensions.

| 5.x | 6 |
| --- | --- |
| `cm.getDoc().getValue()` | `view.state.doc.toString()` |
| `cm.getDoc().setValue(s)` | dispatch a change spanning the whole document |
| `cm.getDoc().setCursor(...)` | dispatch a `selection` |
| `cm.on("blur", ...)` | `EditorView.domEventHandlers` or an update listener |
| `isClean()` / `markClean()` | no equivalent; track it yourself |
| `setGutterMarker(line, ...)` | a `gutter()` extension, `GutterMarker` classes, and a `StateField` holding a `RangeSet` |
| `swapDoc` | hold an `EditorState` per file, `view.setState()` |

The gutter is the conceptual jump: markers become state the extension renders, rather than DOM written by line
number. The bundle would also carry two YAML parsers, Lezer's for the editor and `yaml` for commands, which can
disagree at the edges. That is acceptable, but should be a deliberate choice.

Migrate before [script includes](./SCRIPT_INCLUDES.md) need more buffers, so multi-buffer is built once. One
`EditorState` per file is the direct successor of today's one `Doc` per buffer.

## Rejected

- **Monaco**: around 2MB, worker-based, and far more editor than YAML authoring needs.
- **Ace**: the same vintage as CodeMirror 5, with the same migration waiting.
- **Staying on 5.x**: fine for the two cheap features, not for autocompletion.

## Order

1. Find-in-file on 5.x.
2. Retain schemas in the command registry.
3. Migrate to CodeMirror 6. Behavioural tests written first survive it; assertions on `.CodeMirror-*` do not.
4. Autocompletion and the documentation popup.
5. Enter handling.
6. Includes, reusing the per-file `EditorState` model.

## Open questions

- How much completion context really needs the syntax tree. Story-item position may be cheap to detect.
- Whether `.describe()` text is enough documentation, or the popup wants prose and an example per command.
- Whether errors move inline with `@codemirror/lint`. A better fit for `ParserError`, but a separate change.
