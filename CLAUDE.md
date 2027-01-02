# CLAUDE.md

Notes for agents working in this repo. Keep it short: say what the code cannot, and change it when the architecture moves.

A client-side visual novel engine and its authoring tool, in TypeScript with webpack. The renderer uses the DOM and Canvas2D directly, with no UI framework. Scripts are YAML.

Two entry points:
- `src/index.ts`: the editor with a live preview. Opens a project out of OPFS through `src/editorBoot.ts`.
- `src/playerIndex.ts`: the standalone player, through `src/playerBoot.ts`. Plays the published folder it is served from, or the `?vn=` payload. Never touches OPFS.

Where to read more:
- [CONTEXT.md](./CONTEXT.md): the glossary. Use its terms, and check its _Avoid_ lists before naming anything.
- [docs/ADR.md](./docs/ADR.md): architecture decisions, referred to as "ADR 0004".
- [design-docs/](./design-docs): project storage (built, bar the linked folder), script includes and the editor's CodeMirror 6 migration (both unbuilt). They are binding: check them before deciding something in their area.
- [ROUGH_EDGES.md](./ROUGH_EDGES.md): known defects. [TODO](./TODO) and [docs/tickets-open.md](./docs/tickets-open.md): what is next.

## Commands
- `npm run dev`: webpack-dev-server. Nothing automated covers it; check by hand after touching webpack config.
- `npm run build`, `npm run typecheck`, `npm run lint`, `npm run prettier`. Vitest does not typecheck.
- `npm test`: the fast gate, vitest projects `unit` (node) and `browser` (headless Chromium). About 30s.
- `npm run test:demo`: full playthroughs of the demo on real transitions. Run it when you touch the renderer, the commands or `test-assets/`: it is the only thing that notices a broken render-generation guard.
- `:headful` variants show the browser. Browser tests need `npx playwright install chromium`.

## Layout
```
src/
  core/            state, player, paths, saves, commands/*  (no DOM)
  yamlParser/      script and manifest parsers, and manifestEdit.ts, which splices declarations as text
  domRenderer/     DomRenderer and its sub-renderers, menus, assetPaths.ts
  assetLoaders/    image and audio preloading, AssetResolver, the probe for picked files
  storage/         OPFS: primitives, project store, storing, lock, archive, URL import, recovery
  editor/          CodeMirror editor, asset panel, label list and their dialogs
  picker/          the project library page, shown before any editor
  chrome/          what editor and picker share: tokens, icons, dialogs, buttons, download
  AppShell.ts      swaps picker and session, one swap at a time
  editorBoot.ts    opens and closes a project session
  playerBoot.ts    the player's boot
  sessionTools.ts  the editor's tool row: manifest gate, Publish
  publishedFolder.ts  what a published folder holds; shared by player, publish and URL import
  projectUrl.ts    ?project=<directory>
  scriptUrl.ts     ?vn= encoding
test/              unit/, browser/, demo/: the directory picks the vitest project. helpers/, fixtures/
test-assets/       the demo project, copied to dist/
```
Not used, do not import from: `src/reactRenderer/`, `src/pegjsParser/`, `experiments/`.

## Architecture

### State and replay
- `VnPlayerState` is immutable and `State.advance(state)` returns the next one. `VnPath` records the reader's actions, not states; saving, undo and loading all replay it from the starting state.
- So commands must be pure: no randomness, time or network. A command that decides where the story goes from anything but `commandIndex` and `variables` must be added to `position` in `state.ts`, or loop detection misfires.
- An action is recorded only if the advance applied a command, and replay asks the same `State.appliedAny`. Do not substitute the index or object identity.
- Paths and saves hold command indices. Never drop or reorder commands while parsing; replace them with a `NoOp`.
- `seenCommands` is deliberately global and mutable. A trial replay must run on a fresh one.
- A replay that fails throws a typed error (`IncompatibleSaveError`, `UnreachableCommandError`) and leaves the player where it was.

### Commands and parsing
- Each command module calls `registerCommandHandler` at import time, and `core/player.ts` imports it for that side effect. Do not enable side-effect elimination in webpack.
- Command keys start lowercase; a capitalized key is an actor speaking (`Name: "text"`).
- The manifest is a symbol table: the script names ids, the manifest maps them to files, and `assetPaths.ts` is the only place that builds an `assets/` path.
- `parseStory` always returns a playable state; `parseManifest` returns null on failure (ADR 0002). An undeclared id warns and neutralizes its command (ADR 0004). A jump to a missing label is an error and stays in the story (ADR 0008).
- `formatVersion` is checked before the rest of the schema. Unknown keys are errors inside an entry and ignored at the top level.

### Renderer
- `loadStory(state, animate)` swaps the story and renders in one synchronous step. Never put an `await` between them: the render bumps `renderGeneration`, which is all that stops an older pass from advancing the new story.
- Renders overlap. Completion side effects stay behind the generation guard.
- Sub-renderers read the previous state from `renderer.getCommittedState()` synchronously at the top of `render`. With `animate: false` they jump to the end state and drop listeners, usually by `cloneNode()`. Their promises must resolve even with nothing to animate, or the story stalls.
- They measure the root in their constructors, so the root must be visible and laid out first. A hidden one gives a blank stage and no error.
- Every step the renderer makes the player take goes through `walkOrStop`, which turns an endless loop or a missing label into the stage's Story error.
- The stage never uses `confirm` or `alert`, which leave fullscreen; it asks through `DomRenderer.ask`.
- `loadAssets` reports missing files and never refuses a story over them. Loaders are keyed by logical path and skip a path they hold, so replaced bytes need `{ rebuild: true }`.

### Editor
- One CodeMirror 5 instance with a `Doc` per buffer, script and manifest. Code that means "the script" uses `scriptDoc`, never whatever is on screen.
- The manifest is adopted on blur, only when its buffer is dirty, and only if it parses. Otherwise the last valid one stays. Adopting reparses the script, reloads assets, then reloads the story.
- A tab shows the worst level marked in its own gutter. Green is stored, orange needs attention but works, red did not parse or failed. Do not use these colours for anything else.
- The editor's own writes to a buffer go through `changeBuffer` and are stored at once; typing is debounced.
- The asset panel shows what the manifest declares (`declarations.ts`) plus files nothing declares (`undeclaredFiles.ts`). Keep the two walks apart, so completions never offer a file as an id. All its writes are gated on the manifest parsing. Add writes the file and then the declaration; remove does the reverse.
- `src/editor/` does not import storage; `editorBoot.ts` passes in what it needs.

### Project storage
Details and reasons are in [design-docs/PROJECT_STORAGE.md](./design-docs/PROJECT_STORAGE.md).
- `opfs.ts` is the only file that talks to OPFS, `projectStore.ts` the only one that knows the `projects/<id>/` layout, and `archive.ts` the only one that imports zip.js.
- Listing the directory says which projects exist; the manifest says what each one is. Address projects by directory, not id. A directory that disagrees with its manifest's id is renamed to match.
- The editor *stores* a project; a *save* is the player's. Storing is debounced by 2s, with flushes as a bonus. It stores the buffer, even when it does not parse.
- Closing a project flushes, stops the storer, tears down the renderer and releases the lock. Anything that listens or plays outside the vn root has to be taken down there.
- View swaps and the picker's long jobs share one queue in `AppShell`. A job in it must never call `openProject`.
- A rename and an import write the manifest last, as the commit point, and `recoverProjects.ts` sweeps whatever has none. `createProject` writes it first.
- Ids are reusable, so anything that frees or claims one must move or delete its saves (`vn-save-<id>`).
- Before reading a project's tree, flush the storer if it is the open one, or take its lock if it is another.
- Archives always hold a manifest that parses and a script (ADR 0005); published folders hold every declared file (ADR 0007). `publishedFiles` is the one list publish writes and URL import reads. If the player's build gains a chunk, add it to `PLAYER_FILES`; nothing would notice.

### Chrome
- `--vn-*` tokens are the stage's and a theme may replace them; `--vn-editor-*` are the authoring tool's. Neither uses the other's.
- Source Sans 3 and Lucide icons (stroke width 1.75, `currentColor`) for the chrome; Source Code Pro and css.gg for the stage.
- Dialogs come from `chrome/dialog.ts`, and every tool button carries an icon.
- The [design canvas](https://claude.ai/code/artifact/c6d9544c-a7dd-49b4-b778-9e22a0e80f71) draws the picker, the asset panel, the dialogs and the stage menus. Look at it before changing how any of them look. Where it and shipped code disagree, the code has usually moved.

## Typical tasks
- **Add a command**: a file under `src/core/commands/` with a Zod schema and `makeZodCmdHandler`, and an import in `core/player.ts`. Override `references()` if it names an asset or actor, and `jumpTargets()` if it sends the story to a label; otherwise typos go unreported. Add a line to `test-assets/script.yaml` and cover it in `test/demo/DemoStory.test.ts`.
- **Add a background transition**: `src/domRenderer/bgTransitions/`, calling `registerTransition(name, factory, optionsSchema)`.
- **Change the save format**: `toShorthandPath`, `fromShorthandPath` and `ConsecutiveIntegerSet.toJSON/fromJSON` define what persists.
- **Add a test**: start from `test/helpers/vnHarness.ts` (`startVn`, `startEditor`, `nextStop`). Tests that touch OPFS use the scratch directory in `test/helpers/opfs.ts`, and name their project directories after the suite: locks are origin-wide and suites run in parallel. Put a test in `test/demo/` only if it walks a long stretch of a story.
- **Check by hand**, since nothing automated covers it: `npm run dev`, fullscreen, file downloads, the asset preview tab, and a published folder on a static server.

## Build and CI
- npm only. Keep `yaml` at a version vite accepts as a peer, or the browser tests cannot find `vite`.
- webpack builds three configs: `editor` (the only one that type-checks), `player`, and `published-player`, the copy Publish ships, which is always a production build without the dev server's client.
- dev-server 6 needs node 22.15 or newer. `skipLibCheck` and `moduleResolution: "bundler"` are both required.
- CI runs lint, prettier, typecheck and build, `npm test`, and the demo suite. On `master` it then deploys that same `dist/` to [a544jh/webvn-demo](https://github.com/a544jh/webvn-demo), replacing its contents. The deploy key is a secret of the `demo` environment, which is limited to `master`; do not add it as a repository secret. Failure screenshots are uploaded as artifacts.

## Conventions
- Prettier with `printWidth: 120` and no semicolons. PascalCase files for classes, camelCase for modules of functions. CSS sits next to what uses it.
- No emojis in code or commits.
- Comment only what the code cannot say: an ordering that must hold, a platform quirk, a choice that looks like a mistake. One to three lines, with no history, dates or ticket references. The same goes for these documents.
- New commits rather than amends. No `--no-verify`, no force-push without approval, and no pull request unless asked.
