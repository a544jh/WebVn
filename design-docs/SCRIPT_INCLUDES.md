# Script includes

Splitting a story across several YAML files with an `include` directive.

Status: design. The editor's two-buffer mechanism exists; nothing else here does.

## `include` cannot be a command

It has to be resolved at parse time, before `Command[]` exists, for two reasons:

- **`apply` is synchronous and pure.** Paths are replayed from the starting state, so a command that loads a file
  breaks replay.
- **The engine indexes into a flat array.** `commandIndex`, `labels`, `seenCommands` and `VnPath` all hold indices
  into it, and splicing mid-play would invalidate every one.

In return, a flattened story is indistinguishable from a single file, so the engine needs no changes. The work is
in the parser, one type and the editor.

## Syntax and scope

```yaml
story:
  - Some narration in the entry file.
  - include: chapters/ch1.yaml
  - include: chapters/ch2.yaml
```

An `include` item is replaced in place by the named file's `story:` items. It only splices story items: actors and
assets live in the manifest, so there is nothing else to merge.

`include` must not be a registered command. Items have to be expanded before `storyToCommands` runs its
evaluators.

## Flatten nodes, never text

Concatenating text would make line numbers meaningless and let YAML anchors resolve across files. Instead
`storyToCommands` takes a list of `{ item, doc, lineCounter, file }`, because both resolving an alias and finding a
line need the document the item was written in. Each file is composed once.

## `SourceLocation` gains a file

`{ file, startLine, endLine }`. `getLines` in `yamlDocument.ts` is the only place that builds one from scratch, and
command handlers just pass it through. The consumers that need work are in the editor.

## Resolution sits outside the parser

Loading is asynchronous, while the parser is synchronous and `core/` has no browser globals. So a `SourceLoader`
walks the includes from the entry file and hands the parser a complete bundle:

```ts
interface SourceLoader {
  load(path: string): Promise<string>
}
```

Implementations: OPFS for the editor, archive entries during an import, an in-memory map for tests. Hand over the
composed documents with the text rather than parsing twice. This is for text only; assets and imports go through
`AssetResolver` and `ArchiveEntry`.

## Cycles are not duplicates

A file that includes itself, directly or through a chain, is a `ParserError` naming the chain. Detect it against the
current ancestor chain, not a set of every file seen, which would reject the legal double include below.

## Labels, and what makes a double include legal

Including a file twice is allowed as long as it, and everything it includes, defines no labels. That needs no check
of its own: a labelled file included twice produces duplicate labels, which `updateLabels` already reports. What
needs building is the message. When both labels come from the same file and line, name the file and the include
sites, not the label.

Labels stay global. Scoping them per file was rejected, because jumping between files is the point of splitting a
script.

## YAML anchors do not cross files

Anchors are per document, so a shared file of anchors aliased from every chapter fails with "Unknown anchor".
Nothing inside YAML fixes this. Document it as a known limit.

## The editor is the bulk of the work

`VnEditor` already holds one CodeMirror `Doc` per buffer, swapped with `swapDoc`, with markers and an error level
per buffer. What is left is going from two buffers to N:

- `getScript()` has to return the resolved script, so the URL payload stays flat and the player never needs a
  loader.
- The tab bar is two hardcoded buffers (`BufferName`) and has to become a file switcher.
- `goToLine` and the position marker match by line alone. Both need the file, and both do nothing when the command's
  file is not the open one.
- "Clean" becomes "all buffers clean", while keeping its two meanings: the manifest's dirtiness gates its adoption,
  and the script's cleanliness must never gate a reparse.

## Index churn

Editing an included file shifts the index of every later command, so seen-command history moves in chapters the
author did not touch. Single-file edits already do this; includes make it routine. Not a blocker.

## Open questions

- Paths relative to the including file, or to the project root?
- A depth limit on nesting, independent of cycle detection.
- An include for `manifest.yaml`, for shared asset packs. A separate feature.
- An optional label prefix on `include`, so a labelled file can be included more than once.
- How the editor shows the file tree: tabs, a sidebar list or a switcher tied to the include graph.
