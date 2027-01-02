# CLAUDE.md

Notes for Claude Code (and other agents) working in this repo. Derived from a repo-wide review; keep in sync when the architecture shifts.

## What this is
A client-side visual novel engine + authoring tool. TypeScript, webpack. The "real" renderer uses direct DOM + Canvas2D APIs (no UI framework). Script language is YAML, parsed by the `yaml` lib. Commands self-register via side-effect imports.

Two entry points:
- `src/index.ts` → editor + live-preview player. Boots a project out of OPFS through `src/editorBoot.ts`;
  a browser without OPFS, or a second tab on the same project, gets a refusal and no editor.
- `src/playerIndex.ts` → standalone player. Boots through `src/playerBoot.ts`: with no `?vn=` it plays the
  published folder it is served from (`manifest.yaml` and `script.yaml` beside it), and with
  `?vn=<base64 gzip YAML>` it plays the payload. Never touches OPFS, so it works in any browser.

## Commands
- `npm install` — install
- `npm run dev` — webpack-dev-server
- `npm run build` — production build
- `npm run typecheck` — `tsc --noEmit`. Vitest transpiles via esbuild and does **not** typecheck, so this is the only fast type gate; `npm run build` also typechecks, via ts-loader.
- `npm run lint` — ESLint over `**/*.{ts,mts}`; the `.mts` is `vitest.config.mts`
- `npm run prettier` — prettier check, over the same files plus every `.css` (widened 2027-01-01, after `labelPanel.css` shipped without a trailing newline that no gate reached)
- `npm test` — the fast gate: vitest projects `unit` (node, `test/unit/`) and `browser` (headless Chromium via Playwright, `test/browser/`). ~30s on CI (32.7s on master's run of 2026-09-29: 52 files, 698 tests). The ~6s this used to say was measured on 2026-08-22, over 8 files.
- `npm run test:demo` — the `demo` project (`test/demo/`): full playthroughs of the demo story in real Chromium, waiting on real transitions. ~32s, nearly all of it spent waiting on those transitions, which makes it the likeliest place for a timing flake - so it is deliberately **not** part of `npm test`, and has its own CI job. Run it when you touch the renderer, the commands, or the demo's YAML in `test-assets/`.
- `npm run test:all` — all three projects. `npm run test:unit` / `npm run test:browser` / `npm run test:demo` run one; `:headful` variants (`test:browser:headful`, `test:demo:headful`) show the browser; `npm run test:watch` watches the fast gate. Browser and demo tests need Playwright's Chromium installed (`npx playwright install chromium`).

## CI
`.github/workflows/ci.yml` runs on pushes to `master`, on every pull request, and on manual
dispatch. Three parallel jobs, roughly two minutes wall clock, then a deploy that only fires on
`master`:

- **check** — `npm ci`, then lint, prettier, typecheck, build.
- **test** — the fast gate (`npm test`). Playwright's Chromium is cached on `package-lock.json`;
  the apt system libraries are not in that cache, so `install-deps` still runs on a cache hit.
- **demo** — `npm run test:demo`, kept as its own job because it waits on real CSS transitions for
  ~35s and is the likeliest place for a timing flake on a shared runner. A flake there should read
  as "demo red" rather than poisoning the fast gate. If it does turn flaky, the ladder is
  `--retry=1`, then restricting the job to `push`.
- **deploy** — publishes the demo, `needs: [check, test, demo]` and gated on
  `github.event_name == 'push' && github.ref == 'refs/heads/master'`, so pull requests never reach
  it. See below.

Things worth knowing before editing it:
- **Nothing in CI exercises `npm run dev`.** webpack-dev-server changes must be verified by hand.
- **The test jobs deliberately have no build step.** Vitest serves `test-assets/` straight from the
  repo root, so `dist/` never enters the test path — verified by running the demo suite with `dist/`
  deleted.
- **Deploy does not rebuild.** `check` uploads `dist/` as the `dist` artifact (on PRs too, where it
  is just a downloadable preview build) and `deploy` downloads it, so the bytes that go live are the
  ones that were linted, typechecked and built. Do not add a second `npm run build` to `deploy`.
- **A red test or demo job uploads vitest's failure screenshots**, as `browser-failure-screenshots`
  and `demo-failure-screenshots` - the only picture of a headless stage that went wrong. vitest 5
  writes them to `.vitest/attachments/failure-screenshots/<test file>/`, which is gitignored and
  hidden, hence `include-hidden-files: true`. Both steps pointed at `src/**/__screenshots__/` from
  the day CI was written until 2026-09-30: the tests moved to `test/` six hours later, vitest 5
  moved the screenshots again, and `if-no-files-found: ignore` kept the step quiet about finding
  nothing. If vitest moves them once more, "No files were found" in that step's log is the only
  sign.

## Demo deployment
`deploy` clones [a544jh/webvn-demo](https://github.com/a544jh/webvn-demo), replaces its contents
with `dist/`, and pushes to `main` — which GitHub Pages serves at
<https://a544jh.github.io/webvn-demo/>. That repo is pure build output: no source, no CI, nothing
hand-written. Anything committed there by hand is gone on the next master push.

- **The copy is a mirror, not an overlay.** Everything but `.git` is deleted before `dist/` is
  copied in, so files the build stops emitting also disappear from the demo. (The first run prunes
  the stale `app.js.LICENSE.txt` / `playerIndex.js.LICENSE.txt` left by the 2023 hand-deploy.)
- **A `.nojekyll` marker is written on every deploy** so Pages serves the output verbatim instead of
  running it through Jekyll.
- **An unchanged build is a no-op.** The step stages the tree, and exits 0 without committing if the
  diff is empty — so re-running a deploy never adds a hollow commit.
- **Auth is a deploy key, not a token.** `DEMO_DEPLOY_KEY` holds the private half; the public half
  is registered with write access on `webvn-demo`, so it reaches that one repo and nothing else.
  `GITHUB_TOKEN` is read-only here (top-level `permissions:`) and has no access to the demo repo at
  all. To rotate, generate a new keypair and replace both halves.
- **That secret is an environment secret on the `demo` environment, not a repository secret.** Only
  a job declaring `environment: demo` can read it, so the other three jobs — and any workflow added
  later — cannot. Keep the environment's deployment branch rule limited to `master`: the job's `if:`
  is only yaml and anyone with write access can push a branch that edits it, whereas the environment
  rule is enforced by GitHub. Do not also create a repository secret of the same name. (Environments
  on a Free plan work because this repo is public.)
- **One deploy at a time, newest wins.** The job's own `deploy-demo` group (`cancel-in-progress:
  false`) keeps two deploys from ever running at once, and the default `queue: single` allows one
  pending entry, so a third arrival cancels and replaces the one waiting. Do not reach for
  `queue: max` (up to 100 pending) here — it would let an older build deploy over a newer one. None
  of this makes a deploy uninterruptible: the workflow-level group is keyed on `github.ref`, which
  every master push shares, so a newer push cancels the older run with its deploy job in it. That is
  the behaviour to want, and it is the other half of why ordering holds — exempting master from
  cancellation would let two runs race to completion and serialize on `deploy-demo` in test-finish
  order. A cancelled `git push` is not corrupting either: the ref update is atomic server-side, and
  the newer run deploys regardless.
- **Host keys come from `api.github.com/meta` over TLS**, not `ssh-keyscan`, so a fresh runner is not
  trusting whatever answers on port 22. **That call is authenticated with `github.token`, and it is
  about rate limiting rather than access**: `/meta` is public and needs no scopes, but an
  unauthenticated request is on the 60-per-hour limit keyed to the runner's shared IP, and `curl -f`
  turns the resulting 403 into a failed deploy - which happened on 2026-09-18, where the identical
  commit deployed on a re-run a minute later. The token is still read-only and still has no access to
  the demo repo, so `DEMO_DEPLOY_KEY` remains the only thing that can write anything.

## Top-level layout
```
src/
  core/            state, player, VnPath, save, commands/*  (no DOM imports)
  yamlParser/      YamlParser.ts (script) + parseManifest.ts (manifest.yaml) — the parser actually used
  storage/         OPFS: primitives, project store, storing, the one-tab lock, the editor's resolver,
                   the .webvn.zip archive (the only file that imports zip.js)
  editorBoot.ts    opening a project out of the store, shared by src/index.ts and the test harness
  sessionTools.ts  the editor's tool row as far as a suite can reach it: the manifest gate, Publish
  playerBoot.ts    the standalone player's boot, out of src/playerIndex.ts for the same reason
  publishedFolder.ts  what a published folder holds, shared by the player, publish and URL import
  domRenderer/     DomRenderer + sub-renderers (textbox, sprite, bg, audio, decision, menus)
  reactRenderer/   incomplete React experiment — NOT wired up, do not rely on it
  pegjsParser/     earlier PEG.js grammar — NOT wired up
  editor/          CodeMirror editor, plus the asset panel beside the stage: the walk of what a
                   project declares, the files nothing declares, the panel that draws both, and the
                   Add asset and Declare dialogs
  picker/          the front door: the project library as a page, shown before any editor
  AppShell.ts      which view is up, the ordering that swap depends on, and the queue it runs in
  projectUrl.ts    which project is open, in the address bar: ?project=<directory>
  chrome/          what the editor and the picker both wear: the chrome font, the --vn-editor-* tokens,
                   Lucide icons, the dialogs, the one button style, the download anchor
  assetLoaders/    image/audio preloaders
  lib/             ConsecutiveIntegerSet
  types/           global .d.ts augmentations of lib.dom
test/              one directory per vitest project — the directory is what picks it
  unit/            node, no DOM
  browser/         real Chromium, fast gate
  demo/            real Chromium, full demo playthroughs, not in the fast gate
  helpers/         vnHarness.ts (DOM boot + queries), commands.ts (building commands),
                   testManifest.ts (TEST_MANIFEST, the manifest a test does not care about),
                   opfs.ts (scratch directories, and pointing the store at one),
                   navigation.ts (a fake address bar, which AppShell requires rather than
                   defaulting to the browser's)
  fixtures/        not a vitest project: small published folders the browser suites fetch, served
                   from the repo root beside test-assets/ rather than inside it, which CopyPlugin ships
experiments/       abandoned side tracks (elm, pixi, etc.) — shipped in repo, ignored by lint
test-assets/       the demo project — manifest.yaml, script.yaml and assets/, copied to dist/ by CopyPlugin
```

## Architecture — the parts worth understanding

### Immutable state + path replay
- `VnPlayerState` (src/core/state.ts) is almost entirely `readonly`. `State.advance(state)` returns a new snapshot.
- It also carries the project's `id` and `title`, seeded from the manifest and inert: no command reads either
  and `advance` writes neither. `id` is the save key, and holding it here is what stops a reload from writing
  one project's progress under another's — see ADR 0001's 2026-08-29 amendment before moving it back out.
- `VnPath` (src/core/vnPath.ts) records *user actions* (`Advance`, `MakeDecision`, `GoToCommand`) — not state snapshots. Saving stores this path in shorthand (decisions + trailing advances). Loading replays from `startingState` by reapplying actions.
- Consequence: commands must be **pure** with respect to state. Any nondeterminism (random, time, network) breaks replay. If you add one, seed it from state.
- **An action is recorded only when the advance applied a command, and replay asks the same question.**
  `State.advance` counts the commands it applies into `commandsApplied`, and `State.appliedAny` compares two
  counts. `VnPlayer` records on it and `Advance.tryPerform` replays on it, so the two cannot disagree - and
  loading a save refuses on it, since a saved advance that applies nothing is one the next `undo` could not
  replay. Each cheaper test has been tried and lost something. Object identity: `advance` hands back a fresh snapshot
  even at the end of the story - it rebuilds one, clearing the frame's transition and sfx flags, before
  finding no command left - so advancing there recorded actions no replay could walk, and the next `undo`
  threw "path does not match the story" out of `VnAction.perform`. The index: a loop comes back to the index
  it left having run every command in it, so skip mode and the scroll wheel going round a `label`/`jump` pair
  recorded nothing, and the next `undo` stepped over the lap. Reaching the end without clicking past it takes
  a script edited shorter under a `seenCommands` that still remembers the longer one, which is why
  `isNextCommandSeen` is bounded by `commands.length` as well.
  - **A replay jump has arrived when its target was *applied*, not when the index is past it.** A `jump`
    over the target leaves the index past a line this playthrough never ran, and landing there put the
    playhead in another label's section and said nothing (found 2027-01-01: clicking the label of the
    branch not taken stayed in the one that was). So the walk carries on, since the story may come back
    to it, and is refused as `short` if it ends first. `VnPlayer` makes the jump on a fresh
    `seenCommands` before the real one, because a refused walk may have run the whole story.
  - **`goToCommandByReplay` asks two questions, and neither is the index alone.** Whether the story ended
    is `appliedAny`, like everything else here. Whether its walk is getting anywhere is `position` - the
    index *and* the variables - because the index alone misses a loop with two stops in it, which alternates
    and never repeats, while a loop that counts its way out comes back to the same line with a different
    count. A command is a pure function of the state and only the index and the variables steer, so a
    position seen again with no decision answered in between is a walk going round forever. That refuses
    the jump with `UnreachableCommandError` and the player keeps its state and path; it used to spin to
    the cap and adopt a path of ten thousand advances as though it had arrived.

### Command registration
- Every command module (e.g. `core/commands/text/TextBox.ts`) calls `registerCommandHandler("textbox", handler)` at import time.
- `core/player.ts` imports each command module purely for side effects. **If you add a new command, add its import to `player.ts`** — otherwise the YAML parser won't see it. This also means tree-shakers that drop "unused" side-effect imports would silently strip commands. Don't change webpack config in a way that enables aggressive side-effect elimination.
- Handler signature: `(obj: unknown, location: SourceLocation) => Command | ParserError`. Prefer `makeZodCmdHandler(schema, Ctor)` for new commands.
- Command keys must start with a lowercase letter. Capitalized keys are reserved for actor names in the `Name: "text"` (Say) shorthand.

### The editor's two buffers
- `VnEditor` is **one CodeMirror instance holding a `Doc` per buffer**, swapped with `swapDoc`, with a
  crude tab bar over it. That is CM5's own multi-buffer model and the 5.x spelling of the
  `EditorState`-per-file shape `design-docs/EDITOR.md` migrates to, so it is *ported* at the CM6
  migration rather than deleted; `design-docs/SCRIPT_INCLUDES.md` wants the same mechanism for N
  script files, and the tab bar is what grows into that file switcher.
- **Everything that means "the script" says so by name.** `parseDocument`, `goToLine`, the position
  marker and the render callback take `scriptDoc`, never "whatever is on screen" - a render while the
  manifest tab is up would otherwise move the manifest's cursor. Marker helpers take a `Doc`.
- **A detached `Doc` can still be marked.** `@types/codemirror` puts `setGutterMarker`/`clearGutter`
  on `Editor` only; CM5 defines both on `Doc.prototype`, and marker data lives on the line handle, so
  markers survive a swap. `src/types/codemirror.d.ts` declares them back. Load-bearing: adopting a
  manifest remarks the *script's* gutter while the *manifest* buffer is visible.
- **The manifest is adopted on blur, and only when its own buffer is dirty.** Blur is a much broader
  event than "I finished editing" - clicking the preview fires it - so an unguarded adoption would
  reload the story out from under the author. Note the two dirty flags point opposite ways: the
  manifest's dirtiness gates its adoption, and the script's cleanliness must never gate the reparse,
  because the script is untouched and its meaning changed anyway.
- Adopting means: parse; on failure mark the gutter and the tab and keep the last valid manifest (ADR
  0002); on success reparse the script against it, reload assets, then `reloadStory` + `render(false)`.
  A generation counter guards the `await` in the middle, the same hazard `renderGeneration` covers.
- **A tab wears the worst level marked in its own gutter** - `vn-editor-tab-error` red,
  `vn-editor-tab-warning` orange, nothing when the buffer is clean. One rule for both buffers, in
  `refreshTab`, which is why the tab cannot drift from the gutter it summarises: `markErrors` raises
  the level and `clearMarkers` resets it, so nothing else has to remember. It says the right thing in
  both buffers for free. On the manifest, red is a buffer that did not parse and was therefore never
  adopted - the preview is running a *different* manifest - and orange one adopted with a file
  missing under it. On the script, red is a story that could not be built as written (`story`
  missing, a bad anchor, a stray `---`) or that cannot be played past the line marked (a loop, a jump
  to a label it does not have) and orange one built with lines that do nothing (an
  unrecognized command, options that failed their schema, an undeclared reference). **The script tab
  matters most while the manifest is on screen**: since ADR 0004, fixing an id the script names is a
  manifest edit, so the buffer being edited is not the buffer holding the complaint.
- A missing file is marked at WARNING against the line that declared it, located by
  `declarationLocations(text, keys)`, because a filename is the one thing an author cannot check by
  reading the two documents. Not an error: the manifest is adopted anyway, and declaring art before
  it is drawn is the normal authoring order. Export is greyed out only while the manifest does not
  *parse*, because that is what the player refuses; a story that declares a file nobody has drawn yet
  still plays.
- **A programmatic write to a buffer says so, through `changeBuffer`.** `Editor.on("change")` fires
  only for the doc that is swapped in, and the two writes this class makes - the asset panel's
  declaration splice and the rename revert - edit the manifest while the *script* tab is usually up.
  So the storer heard nothing: the file was written, the line was spliced, and neither was stored
  (measured 2026-09-18). A `Doc`-level listener does not close it either, because CM5 signals a
  detached doc through `signalLater`, which defers past the `loadingBuffer` guard and would make
  every boot's own read look like typing. **The callbacks also hear whether the author typed it**, and
  that flag is why telling them directly rather than through an event is the right shape twice over:
  an event cannot say who raised it, and the host needs the answer to know whether there is anything
  to coalesce - see `ProjectStoring`'s `storeNow` under Project storage.
- `import * as CodeMirror from "codemirror"` is a namespace object under vite/esbuild and the callable
  itself under webpack. `src/editor/codeMirror.ts` unwraps it; call through that, not the namespace.

### The asset panel - the column of what a project declares
`src/editor/assetPanel.ts` plus its own `assetPanel.css`, and `src/editor/declarations.ts` and
`src/editor/undeclaredFiles.ts` under it. `.scratch/asset-panel/`, landed 2026-09-18, and its ticket
06 on 2026-10-11; the design canvas its spec links is binding for pixels.
- **A view of the MANIFEST first.** `declarations.ts` is the walk of the declarations: three fixed
  groups (Backgrounds, Audio, Actors), one level of nesting under an actor, ids as leaves, read off
  `VnPlayerState` where `seedState` copied the declarations. It is **its own module for one reason**:
  `design-docs/EDITOR.md`'s completion table wants the same enumeration surfaced a second way, and
  two walks would come to disagree about what a project contains. The one place the state and the
  manifest disagree is settled in it - `seedActors` merges `default` and `narrator` in on every boot,
  so the walk drops the engine's two unless they declare sprites.
- **And then the files nothing declares** - CONTEXT.md's _undeclared file_ - which the spec first
  refused to show and ticket 06 reversed: invisible, a file like that was permanent, rode into every
  export and blocked its own name in Add asset. `undeclaredFiles.ts` sorts them **into the group
  their folder names**, reading the layout back through `assetPaths.ts`'s `locateAsset` rather than
  spelling a folder itself, after the declared rows: a nested `backgrounds/old/x.png` stays a
  background, a sprite folder whose actor the manifest does not declare is a branch saying "not
  declared" - `default` and `narrator` too, until they declare a sprite, by `declaresActor`'s one
  rule in `declarations.ts` - and what no group answers is `Other files`, drawn only when it has
  something. **Only `assets/` is listed** - the root
  is the project describing itself and where the storer writes, so a walk there can catch a
  `.crswap`. A row is muted and says "not declared"; nothing about it is orange, and **counts stay
  counts of declarations**. **A second module, never folded into `declaredGroups`**: the completions
  must not offer a file as an id, so the panel is the only place the two walks meet.
- **The listing is read at mount and after every panel job, succeeded or failed - not per adoption.**
  An adoption changes what is declared and never what is on disk, and the draw subtracts against the
  current state, so a hand-typed declaration moves its row with no walk. That is enough only because
  nothing else writes under `assets/` while the project lock is held; the linked folder of tranche 5
  breaks it and will need a trigger. **A listing lands only if it was asked for after the one on
  screen**, so an older one cannot land over a newer one while a newer one that failed does not stop
  an older one still newer than what is shown; a failed listing keeps the last one rather than
  drawing an empty project, and "Nothing declared yet." waits for the first listing, since before it
  "nothing" is only what is not known yet.
- **Five writes, one rule: every one of them is gated on the manifest parsing.** While it does not
  parse the panel shows the last manifest that *was* adopted (ADR 0002's other half, said in the
  title strip), so a row may name a declaration the buffer no longer has - add and declare have
  nowhere safe to splice, remove would destroy the wrong file, replace would overwrite a file the
  current manifest does not point at, and removing an undeclared file could take one the buffer now
  declares. Preview writes nothing and is not gated. The gate is **a field the draw reads** rather
  than `src/index.ts`'s `gateOnManifest`: that helper pushes a callback per button, and this panel
  `replaceChildren`es its own root, so the callback would point at a replaced element and fight the
  busy state. The busy state is the same field, the way `ProjectPicker`'s is.
- **Declare is Add asset with only the id left to ask**, copying nothing - the path fixes the kind,
  the actor and the filename - and a sprite under an undeclared actor declares the actor too.
  **Its refusal names the fix when the id is declared and missing its file**, because that is the
  commonest way in (`file:` edited by hand) and the basename prefill lands on exactly that id. What
  already declares an id is `declaredLeaf`, read off the walk, for Declare and Add asset alike.
  Removing an undeclared file is the file alone, still confirmed and still called remove.
- **`src/storage/` reaches it as three functions, not as an import** (`AssetFiles`), which keeps the
  store out of `src/editor/` - the division that has `VnEditor` report a rename and `AppShell` act
  on it. `editorBoot` is where the two meet and the only place that knows the directory.
- **The list scrolls, and the height it scrolls within is `#vn-session-column`'s in `chrome.css`.**
  The panel's own `flex: 1; min-height: 0; overflow-y: auto` is inert without a definite height above
  it, and `align-items: stretch` does not supply one: a flex line's cross size is the *largest* of
  its items' content heights, so the column grew the row rather than being bounded by it and a long
  list ran down the page (measured 1956px, reported 2026-09-19). The column says `height: 720px`, a
  literal mirroring `#vn-div` for the reason `#vn-editor`'s `width: 1280px` is one - `--vn-*` is the
  stage's namespace. `createPanelRoot` mounts the panel in that column, because on `body` those
  three declarations mean nothing and no suite could see the bug.
- **Add writes the file first and the declaration second; remove is the reverse.** Declaring first
  would flash the missing-file orange and correct itself, which trains an author to ignore the one
  colour that means something; a file deleted while its declaration still stands *is* that orange,
  so removing lands the declaration first and the adopt never sees the gap. **Both orderings are
  about the project on disk, so the declaration half must not be debounced** - it goes through
  `ProjectStoring.storeNow`, and before that it sat in memory for 2000ms while the file half was
  already written.
- **The manifest edit is textual, and it lives in `src/yamlParser/manifestEdit.ts`.** `declareAsset`
  and `undeclareAsset` locate with the parser and splice with lines, because a round trip through
  the parser eats the author's comments - the same reason the `?vn=` payload carries the raw buffer.
  The innermost group that already exists is where an entry goes, at that group's own indent, and
  anything below it is minted. **It refuses rather than mangles**: a flow-style manifest, or any
  group whose value shares its line, is `editor.ts`'s rename-revert guard reached from a new
  direction. Pure, so `test/unit/manifestEdit.test.ts` is where every case lives. **Locating compares
  keys as strings**, through `nodeAt`/`sameKey` in `parseManifest.ts`: a key path is the strings
  JavaScript made of the manifest, while the document keeps what YAML read - `3:` is a number, `true:`
  a boolean - so the strict lookup it replaced could not remove a sprite named `3` (2026-10-12).
- **Replace is a cache-invalidation problem, and that is the whole of it.** `loadAsset` early-returns
  on a path it already holds, *before* it consults the resolver, and `OpfsAssetResolver` never
  revokes - so new bytes under an unchanged path change nothing on screen. Hence
  `Renderer.loadAssets(state?, { rebuild })` and `AssetLoader.clear()`, which **clears rather than
  replaces** the loaders: the three sub-renderers were handed those objects in their constructors.
  `clear()` is not eviction and revokes nothing - `test/browser/objectUrlLifetime.test.ts` pins why.
  The panel goes through `VnEditor.reloadAssets` rather than the renderer, so it never learns which
  renderer it has, and because the manifest gutter has to be *rebuilt*: a file that has arrived is no
  longer missing, and a gutter can only forget a marker by being cleared.
- **A load that failed is not a file that is missing, and the panel's listing is what tells them
  apart.** The loaders report a path that did not load, which is also an image declared as audio, a
  format this browser cannot play, or a corrupt file. Both rows are orange; one present in the
  listing says "won't load" and keeps Preview and Replace, and only an absent one says "file missing"
  and offers Add file.
- **What a picked file is, the panel decodes rather than reads off `File.type`.** That type is the
  browser's guess from the extension, empty for one it does not know and silent about whether this
  browser plays the format. `src/assetLoaders/probe.ts` runs the loaders' own `loadImage` and
  `loadAudio` over it, so what the panel lets in is what the loaders will load. Add asset's Kind offers
  only what the file decoded as - Background or Sprite for an image, Audio alone, disabled, for a
  sound - and a file that is neither is refused before the dialog opens; Replace refuses bytes that do
  not decode as the row's kind. Neither copies anything on a refusal. So "won't load" now arrives only
  by Declare, an import or another browser.
- **Preview is `AssetResolver`'s second consumer** - `window.open(await resolver.resolve(path))`.
  That interface's comment used to say "consulted in exactly one place"; it was a fact about callers
  rather than a rule about them.
- Its tests are `test/browser/AssetPanel.test.ts`, `AddAsset.test.ts`, `RemoveAsset.test.ts`,
  `ReplaceAsset.test.ts` and `UndeclaredFiles.test.ts`, plus `test/unit/undeclaredFiles.test.ts` for
  which group a file lands in. `ReplaceAsset` is store-backed throughout, because the cache it is
  about is invisible through an in-memory stand-in. **The store-less harness's listing follows its
  writes**, since the panel reads it again after every job, and two hooks reach the rest:
  `whileWriting` changes the buffer mid-copy, which is the only way to a half-done add, and `list`
  answers listings late or out of order. **A picked file needs real bytes** - `test/helpers/pickedFiles.ts`
  has a PNG and a WAV - since the probe refuses three made-up ones before any dialog opens.

### The URL payload
- **Not to be confused with `index.html?project=<directory>`**, which names a project in *this*
  browser's store and carries nothing. `?vn=` is on `player.html` and carries a whole story, so it
  works anywhere; see "The open project is in the URL" under Project storage, and CONTEXT.md's
  _Payload_ and _Project link_.
- `?vn=` carries a **two-document YAML stream, manifest first**, gzipped and base64'd. `src/scriptUrl.ts`
  keeps the vocabulary `CONTEXT.md` sets: `encodeText`/`decodeText` are the transport over any text,
  `encodePayload`/`decodePayload` are the manifest-and-script pair. A
  single-document payload is refused rather than read as a script against a default manifest -
  `docs/adr/0003-the-url-payload-carries-the-manifest.md` says why, and says it because the next
  reader will want to accept one for backwards compatibility.
- The two-document form is **transport only**: `decodeProject` splits the stream with
  `splitDocuments` and hands each half to its own parser, so per-buffer gutters stay trivially
  correct. Both parsers refuse a multi-document input rather than taking `docs[0]` in silence.
- The payload carries the **raw manifest buffer text**, not a re-serialisation - round-tripping
  through the parser eats comments.
- **The demo no longer boots through it.** With no `?vn=` the player fetches the published folder it
  is served from - see "The published folder" below - and the deployed demo is such a folder. A
  payload's assets still resolve against that folder.

### Manifest and the parser contract
- A project declares itself in `manifest.yaml`: `formatVersion`, `id`, `title`, `actors`, `backgrounds`,
  `audioAssets`. The three asset declarations are **keyed maps, not lists**: the script names an id and
  the manifest says which file it is, so the manifest is a symbol table rather than a preload index.
  `src/domRenderer/assetPaths.ts` is the one place an id becomes a path. Two functions per asset kind:
  `xFilePath(file)` for preloading and `xAssetPath(declarations, id)` for rendering, which has an id.
  The second is defined in terms of the first, so the directory prefix is written once and what is
  preloaded cannot drift from what is asked for. `locateAsset(path)` is the same layout read
  backwards, for the asset panel's undeclared files. Do not re-spell `"assets/audio/"`,
  `"assets/backgrounds/"` or `assets/sprites/<actor>/` anywhere else — **and note the `assets/` level**,
  which is the project layout the store writes: everything above it is the project describing itself.
  That prefix belongs here and **not** in an `AssetResolver`, because it is part of the layout rather
  than part of where bytes come from. `declaredAssets(state)` is the one walk of all three declarations,
  yielding each path with the manifest key it was declared under; `loadAssets` preloads what it
  yields and reports failures out of the same list, so what is preloaded, what is asked for and what
  an error points at cannot come apart.
  `VnManifest` (src/core/manifest.ts) is that declaration as a type, and `seedState(manifest)` copies it
  into a starting `VnPlayerState`. It is an **input**, never a live field — nothing playback points into it.
- **The two parsers deliberately disagree about failure.** `parseStory` always returns a playable state, with
  errors alongside; `parseManifest` returns `[VnManifest | null, ParserError[]]` and yields nothing at all
  when validation fails, because a manifest that does not validate has no identity to load the project under.
  See `docs/adr/0002-a-bad-manifest-is-fatal-a-bad-script-is-not.md` before "fixing" the asymmetry.
- **A reference the manifest does not answer warns and neutralizes its command.** After
  `storyToCommands`, `parseStory` runs `checkReferences` (`src/core/commands/references.ts`) over the
  built list. Each command declares the ids it names through `Command.references()` - exempting its
  own reserved values, so `#` stays with `bg` and `stop` with `bgm` - and an id no declaration
  answers becomes a `ParserError` at WARNING against the script line, with the command replaced by a
  `NoOp` holding it. The pass maps rather than filters: **the list keeps its length**, because
  `VnPath` records actions against command indices and every save is a path, so a dropped command is
  every later save replaying into the wrong scene. Declaring the id and reparsing mints the real
  command back at the same index. `Say` is the exception, via `survivesUndeclaredReference()`: the
  line is still said, in `default` styling with the raw id as its name tag. A new command that names
  an id has to override `references()` or its typos go unreported;
  `docs/adr/0004-an-undeclared-reference-neutralizes-its-command.md` has the reasoning, including the
  two alternatives it beat.
- **A jump to a label the story does not have is an error, and its command is left alone** - the
  opposite of the bullet above, on purpose: a no-op there would send the story on into the next line,
  which is the one place the script said not to go. `checkJumpTargets`
  (`src/core/commands/controlFlow/jumpTargets.ts`) runs once `updateLabels` has the labels, over each
  command's `Command.jumpTargets()`, and reports at ERROR, one error per command because a line has one
  gutter slot. Playing into it is the stage's Story error. A new command that sends the story to a label
  has to override `jumpTargets()` or its typos go unreported.
  `docs/adr/0008-a-jump-to-a-missing-label-stops-the-story.md`.
- `seedState` takes a required manifest. A no-arg call would mint an identity-less state, which is the thing
  `id` exists to prevent; tests use `TEST_MANIFEST` from `test/helpers/testManifest.ts`.
- The manifest schema is the one place the **actor-key casing rule** is stated as data. `YamlParser` decides a
  `Name: "text"` line is a Say by testing the key's casing, so a lowercase actor is one no script can speak
  as; `default` and `narrator` are the engine's own two exceptions.
- **`formatVersion: 1` is required**, and is checked *before* the rest of the schema. That ordering is
  load-bearing: a v0 manifest declares its assets as lists, so reading one under the v1 schema produces a
  shape error per declaration and buries the single message that explains all of them. A version failure
  is therefore the only error reported. The field arrived with asset ids, which is the compatibility break
  it was always waiting for; the next break bumps it.
- **Strict inside an entry, lenient at the top level.** An unknown key in an audio entry or an actor is a
  parse error, because `artistt:` should not silently produce a track with no artist, nor `sprits:` an
  actor declaring no sprites. An unknown key at the top level is still stripped, because that is how a
  later format announces itself. The two rules differ because the two situations do.
- **`stop` and a leading `#` are engine-level reserved values**, so they live in `src/core/state.ts`
  (`STOP_AUDIO_ID`, `isBackgroundColor`) rather than in the schema or the renderer. `Bgm.apply` acts on
  one and `BackgroundRenderer` on the other while the schema rejects both, and a rule spelled in two
  layers is a rule that drifts.

### Renderer contract
- `Renderer` interface in `src/Renderer.ts` is minimal: `render(animate)`, `loadStory(state, animate)`, `onRenderCallbacks`, `onFinishedCallbacks`, `onLoopCallbacks`, `loadAssets(state?, options?)`.
- **The three throws on an id that will not resolve are invariant guards, not a failure mode.**
  `BackgroundRenderer`, `SpriteRenderer` and `AudioRenderer` still throw on an undeclared id, but the
  parse pass above guarantees none reaches them. All four wordings come from `undeclaredMessage` in
  `core/manifest.ts`, so a guard that does fire says what the author was already told. A *missing*
  file is a different matter and still reaches them - see below.
- **Where an asset's bytes come from is one interface, `AssetResolver`, and only `loadAsset` consults
  it.** `RelativePathResolver` is what the player, the deployed demo and every test use permanently;
  `OpfsAssetResolver` is the editor's. The **logical path stays the loader's key everywhere** —
  `registerAsset`, `getAsset`, `loadAll` and every failure report are untouched — which is what keeps
  the three render-time call sites synchronous map lookups. They have to be: two are structurally
  synchronous, and making them async pushes `await` into `DomRenderer.render`. The resolver is consulted
  *inside* `loadAsset`, after its already-loaded early return, so re-registering the whole project on
  every adopt-on-blur costs nothing; resolving ahead in `loadAssets` would be N reads per keystroke
  pause. `DomRenderer`'s two optional dependencies (`container`, `resolver`) travel in an options object.
- **`loadAssets` reports rather than refuses.** It resolves with the *declarations* whose file could
  not be loaded - the path, plus the key the manifest declares it under - scoped to the state it was
  given, since the loaders keep every path they have ever been handed and an old typo is not this
  story's. The key is what survives the trip: a loader only ever sees a path, and without it the
  editor could name the file but not mark the line. Declaring an asset before the art exists is the
  normal authoring order, so a missing file is not a reason to refuse a story; it is also invisible
  until the story reaches it and a sub-renderer throws on the null, hence the report. Making the
  renderers *survive* one is a separate change with its own blast radius.
- **Starting a story is `loadStory(state, animate)`, and nothing boots itself.** It swaps the story into the player and renders in one synchronous step; the auto-advance in `render` then walks to the first stop, painting every frame. Those two steps must not be separated by an `await` — `render` bumps `renderGeneration`, and that bump is the only thing that stops a pass still in flight from auto-advancing the story that replaced it. A bare `player.loadState` followed by an awaited asset load is exactly the bug this replaced. `animate` is the caller's choice: the player passes `true` so an intro or title screen plays out, the editor passes `false` so reloading a script lands on the first stop without replaying the opening.
- `DomRenderer` owns: input handling, menu orchestration, skip/auto, localStorage save, asset loading, render loop, scaling on fullscreen. It's ~800 lines and growing — candidates for extraction if you touch it.
- **A story that cannot go on stops in a stage dialog, "Story error", with Go back and Start over.** Two
  things get there: the loop guard, and a jump or an option whose label does not exist (2027-01-02;
  that threw, and the story just stayed where it was). Every step the renderer makes the player take
  goes through `walkOrStop`, which is where both are caught. `LOOP_LIMIT` in
  `core/state.ts` is one number for every walk: the render loop counts its own auto-advances against
  it, counting only while the story keeps going without a stop, and the player's walks throw
  `EndlessLoopError`, which `walkOrStop` turns into the same error for skip mode, the scroll wheel and
  undo. The dialog sits in an otherwise empty menu, so the stage takes no taps - a tap would run the loop
  again - and right-click does not close it. **The next render takes it down, whoever asks**: Go back,
  Start over, or the editor reloading a script the author just fixed. Go back is an undo, which lands
  on the line last read because only advances made from a stop are recorded; it is greyed when the
  path is empty, since that undo replays into the same loop. Measured at 37ms to the error, so the
  browser suite drives the real limit. **In the editor that took over ten seconds until 2026-10-11**,
  because `VnEditor` moved CodeMirror's position marker and cursor on every one of the ten thousand
  frames - two operations a frame, in a chain of promises that never lets the page breathe - which
  froze the editor and left `EditorLoops.test.ts` a second inside its timeout. It now marks the
  playhead as moved and draws it once: at a stop, when the loop guard fires, or in the next task. **The editor is told where**: `onLoopCallbacks` carries the
  index of the jump that closes the loop (`State.loopJump`, a walk on a fresh `seenCommands`), and
  `VnEditor` marks that line as an error, so the script tab goes red.
- **No core replay reports a loop itself; the stage does.** An edit's replay (`replayAsFarAsPossible`)
  treats a step that now walks into a loop as a step that no longer applies, exactly as it treats a
  deleted line, and a story looping before its first stop keeps nothing and runs nothing - the render
  after it shows the Story error. A save that replays into one is an incompatible save, and a replay
  jump refuses with `UnreachableCommandError`, which the editor marks against the clicked line.
  **A jump to a label the story does not have goes the same way through all three** (2027-01-02).
- **Fullscreen is `enterFullscreen()`, and the button that calls it is not the renderer's.** The mechanism — request, orientation lock, the scale that letterboxes the fixed-size scene, and the `fullscreenchange` listener that undoes it — lives in `DomRenderer`; the `#vn-btn-fullscreen` chrome sits outside the vn root in both HTML files, so each entry point keeps one line of wiring. The element scaled *into* is the constructor's `container` option, defaulting to the root: it too is outside the root, so the renderer is told it rather than walking up to `parentElement`, and a renderer mounted without a container (every test — `createVnRoot` puts `#vn-div` straight under `<body>`) scales to 1 and pads nothing. Nothing automated covers any of this: `requestFullscreen` needs user activation, so verify by hand with `npm run dev`.
- Sub-renderers receive `animate: boolean`. When `animate` is false, they must jump straight to end-state, which means removing listeners and cancelling in-flight transitions (most use `cloneNode()` to drop listeners — follow that pattern).
- Sub-renderers read prev state via `renderer.getCommittedState()`. `DomRenderer.committedState` is set synchronously **before** the `Promise.all(...).then()` runs, so reads inside scheduled microtasks see the *new* state. Always capture `prev` synchronously at the top of a sub-renderer's `render`.
- Renders can overlap: a rapid click triggers `render(false)` while an animated render's promises are still pending. `DomRenderer.render` stamps each pass with `renderGeneration` and the completion callback bails if superseded — completion side effects (`finished = true`, auto-advance) must stay behind that guard, since sprite `transitionend` promises can resolve long after their render was replaced.
- **The generation guard only shows its worth while the story is still moving.** Once the player is parked on a stop, a stale auto-advance is a no-op anyway, so most overlapping-render scenarios pass with the guard deleted — including the two sprite cases in `test/browser/DomRendererRapidClick.test.ts`, which were cited here as its regression net and are not. **The real net is the demo suite**: delete the guard and five of its decision tests fail, because the decision click's effect is lost and the story stays on the prompt. Reaching that window through clicks needs a scene's worth of animations still pending underneath, which is why it takes the demo story to do it. Nothing in the fast gate covers it, and an attempt at a fast-gate test was dropped rather than kept: every reproduction small enough for that suite — a click during a sprite walk, `advanceFast` over it, a decision click on a minimal branching story, two overlapping renders mid-flight — behaves the same with the guard deleted, and the only version that failed had to induce the overlap in a way no caller does. **If you rewrite the render loop, run `test:demo`** — `npm test` will not tell you that guard is gone.

### Project storage — where an author's project lives
`src/storage/`, all of it browser-only and none of it imported by `core/`. Tranche 1 of
`design-docs/PROJECT_STORAGE.md`, landed 2026-08-30.
- **`opfs.ts` is the filesystem layer and knows nothing about projects.** Every function takes the
  directory handle it works under, so nothing holds global state. **`writeFile` is a plain write, on
  purpose**: the File System Standard is normative that nothing reaches the file until the stream is
  closed, so a write is already atomic and a tmp-then-`move()` scheme on top is redundant - it shipped
  briefly and was dropped 2026-08-30, because the tmp file was itself written with `createWritable`
  (hedging a primitive with itself) and a crash between `close()` and `move()` left a stray `.tmp`
  that the walk, the listing and an export all picked up. Read `writeNow`'s comment before adding one
  back. Writes are still **serialized per path**, which is a separate concern: it makes the *last
  queued* write win, which is what a debounced store wants. `isSupported()` gates the whole editor.
  **`walk` skips an entry that vanished between its listing and its read.** Chromium's `createWritable`
  writes through a `<name>.crswap` beside the target, and that swap file is enumerable while the write
  is open, sorting before its target - so a walk overlapping a write in the same directory can list it
  and then be refused `NotFoundError` reading it. That was the rename suite's one-in-eleven flake
  (`.scratch/browser-suite-isolation/`). A swap file still open when it is read is *not* hidden, so a
  walk still has to run over a tree nothing is writing into.
- **`projectStore.ts` is `projects/<id>/{manifest.yaml,script.yaml,assets/}` plus `editor.yaml`.** Two
  truths that are easy to conflate: **enumeration** is the truth about what exists (`listProjects` walks
  the directory; there is no index file, ever), and **the manifest** is the truth about what a project
  *is* (nothing rewrites an id to match a directory - the fix for a disagreement is to rename the
  directory, which is the rename ticket's). Reads and writes are addressed by **directory**, never by
  id. A directory with no manifest is not a project and is skipped; one whose manifest does not *parse*
  **is** listed, with a null id, because that is an author's project with a typo in it. `editor.yaml`
  deliberately has no schema version: it is defined as losable, and "unparseable reads as empty" is the
  migration strategy.
- **`OpfsAssetResolver` mints one object URL per path and never revokes.** The loaders never evict and
  `getAsset` hands out a `cloneNode()` that re-fetches its `src`, so a revoked URL is an element that
  silently never loads. `test/browser/objectUrlLifetime.test.ts` pins both halves of that.
- **`ProjectStoring.ts` is the debounce**, 2000ms, plus flushes on blur, on `visibilitychange` to
  hidden, and on `pagehide` (never `unload`). **The debounce is the guarantee and every flush is a
  bonus** — no unload-time hook can promise an async OPFS write completes, so do not lengthen the
  interval on the theory that the flushes cover it. It stores **the buffer, not the parse**: a manifest
  that does not parse is still the author's work and is the edit they most want back. **A keystroke
  coalesces and a write the editor made itself does not**: `changed` debounces and announces
  `unstored`, `storeNow` does neither, and the asset panel's splice and the rename revert take the
  second because there is no next keystroke to wait for. Each of those is half of a pair whose other
  half is already on disk, so debouncing it put the project in exactly the state the panel's add-then-
  declare and declare-then-remove orderings exist to prevent, for two seconds, on every add and
  remove (reported 2026-09-19 as the badge going orange, which was the symptom). Its indicator is a
  filled badge, not coloured text - green stored, `orange` unstored, `red` failed, the two problem
  colours being the literal ones `setErrorMarker` paints the gutter with. **Its three page listeners
  come off in `stop()`**, which `editorBoot`'s `close()` calls on every Back to projects and every
  rename: one page load meant one storer until the picker brought a second boot into the same page,
  and a superseded storer that kept listening loses the newer text under the older one. Its
  constructor comment has the measurement.
- **`projectLock.ts` takes a `navigator.locks` lock keyed on the directory, before the boot writes
  anything.** A second tab is refused rather than racing the first one's writes. Ordering is the point:
  the picker's walk writes nothing, the lock is taken, and only then is `lastOpened` recorded.
- **`editorBoot.ts` is the boot, lifted out of `src/index.ts` so tests exercise the one that ships.** It
  returns either a booted editor or a refusal — four reasons, one surface, the fourth being a
  directory that is no longer a project (a bookmark to a deleted one, or a picker row racing a
  delete in another tab); it is asked with the lock in hand, because a delete takes the same lock.
  It hands back an `openProject` thunk rather than opening the buffers itself, because the export
  gate has to be listening before the load reports how the manifest fared.
- **`close()` is beside it, and it is what makes a second boot in one page safe.** Flush, stop the
  storer, tear the renderer down, empty the editor's root, release the lock — the thing that built
  the session takes it down. `DomRenderer.teardown()` restores the vn root to the markup it was
  handed rather than emptying it, because the action bar is page markup the renderer only queries;
  emptying it would leave the next session without one. It also tears down the **two sub-renderers
  that own something outside the root**: `AudioRenderer` plays through detached `<audio>` clones that
  never enter the document (so a looping track survived every other kind of teardown — it shipped
  that way and played over the picker), and `BackgroundRenderer` reschedules `requestAnimationFrame`
  while a transition or pan has frames left. `test/browser/CloseProject.test.ts` covers
  the whole of it, including the measured stale-storer loss end to end.
- **Vocabulary**: the editor **stores** a project, the store **writes** files, and a **save** is the
  player's. `CONTEXT.md` has the entry, with `save`, `autosave` and `persist` on its _Avoid_ list.
- **The editor chrome has one button style, `.vn-chrome-button` in `chrome.css`**, worn by all five:
  Back to projects, Fullscreen, Copy player link, Export ZIP, Publish. Before tranche 3 only the first had any
  CSS and the other two rendered as browser-default buttons, which the design canvas had been drawing
  as chrome they never were. `line-height: 1` is the load-bearing declaration - default leading is
  ~16px and a 14px icon is not, so an iconless button and an icon one sit at different heights - and
  it is why the rule is **icons on every tool or none** - Publish, the fourth tool in the row, wears
  Lucide's globe. "Copy player link" is what
  `#vn-btn-export-url` became: `CONTEXT.md` reserves *export* for the archive, and the link button now
  sits beside the thing that is one. Not "Share link", which that glossary entry has also spent.
- **`src/picker/` is the front door, and it is a view rather than a third html entry.** The app stays
  one page: `index.html` holds `#vn-picker` and `#vn-session`, `src/AppShell.ts` swaps them with
  `hidden`, and opening a project never reloads. The picker walks `projects/` on every render — enumeration is
  the truth, there is no index file — orders by `created`, oldest first, so the list never moves under
  the author, and hands a directory to `bootEditor`. `editor.yaml` holds `created` and `lastOpened`
  as two maps keyed by directory; `createProject` dates a project and `forgetProject` un-dates a
  deleted one, so a reused id cannot inherit its predecessor's place. Rows still show when each was
  last opened — recency as information, not as the sort. OPFS cannot supply creation order: measured,
  Chromium enumerates by descending name with no insertion component, and the standard defines no
  order at all. Its
  layout comes from the design canvas `.scratch/project-library/design.md` links, which is binding
  for pixels — read it before changing what the picker or the dialogs look like. It has a `stop()` and a generation guard for the same reason `ProjectStoring` has a
  `stop()`: a superseded view that kept listening is a bug, not untidiness. Its font, icons and
  status colours come from `src/chrome/`.
- **`bootEditor` is *told* which directory to open.** `chooseProject`/`claimProject` are gone with
  `openProject.ts`: their two jobs — which directory, and seed the demo if the library is empty —
  are the author's pick and the picker's Add demo project button. A cold boot always lands on the
  picker; `lastOpened` orders the list and no longer decides anything. `bootEditor` records it after
  the lock, so a rename gets it free.
- **Add demo project is a URL import** of the demo the app is deployed beside - `seedDemoProject` is
  gone, as its own comment always said it would be. The picker is **told** the demo's address
  (`PickerOptions.demoFolder`, threaded through `AppShellOptions.demoFolder`), required for the reason
  `navigation` is; the entry point passes its own directory and the suites pass `NO_DEMO`, an address
  nothing answers, except `test/browser/DemoProject.test.ts` - **the one suite that adds the real
  demo**, because `webvn-demo` is a fixed directory and its lock is origin-wide. The button is always
  shown, and a second press is URL import's taken-id refusal naming delete and rename. The picker
  therefore never needs the demo's id, and neither bundle carries the demo.
- **`--vn-editor-font-mono` is the chrome's own monospace**, carrying the same face as the stage's
  `--vn-font` and spelled separately on purpose: a chrome rule reading `--vn-font` lets a theme swap
  restyle the picker, which is the coupling the two namespaces exist to prevent. `debugPanel.css` is
  the documented exception and keeps `var(--vn-font)`.
- **The dialogs are `src/chrome/dialog.ts`, built on `<dialog>` + `showModal()`.** Not
  `window.confirm`/`window.prompt`: an id needs the schema's message beside the field it belongs to,
  and the platform supplies the backdrop, top layer, focus trap and Escape for free. `validate`
  refuses a confirm and keeps the dialog up with what was typed still in it. Two hosts, so it belongs
  to neither: the picker opens these with no editor mounted, a rename will open one from inside an
  editor.
- **`createProject(id, files)` takes files; `mintProject(id, title)` makes a new one.** The minted
  manifest is `stringify`d, not interpolated — `validateProjectId` accepts `true`, `false` and
  `null`, which YAML reads as scalars, so an interpolated `id: true` produced a manifest that does
  not parse; and a title is free text where a quote or a newline would break hand-rolled quoting.
  `createProject` writes the manifest **first**, so a project being made never presents as the
  manifest-less residue a crashed rename leaves.
- **`AppShell.ts` owns the swap, and one ordering in it is load-bearing: the session is revealed
  *before* `bootEditor` runs.** `BackgroundRenderer`, `SpriteRenderer` and `FreeformTextRenderer`
  each read the root's `clientWidth`/`clientHeight` in their **constructors**, and the background
  canvas is sized from what they read — so a renderer built inside a `hidden` subtree gets a 0x0
  canvas that never paints and a scene size of zero that mispositions every sprite. Nothing throws;
  the only symptom is a blank stage. Shipped once, 2026-09-05. `DomRenderer`'s constructor now logs
  when its root measures zero, and `test/browser/AppShell.test.ts` pins the ordering.
- **The picker's own long operations run in that queue too**, through the `InTurn` callback it takes
  beside `openProject` - both imports, export, delete and adding the demo, each of which holds a project lock
  while it writes. Without it the work outlives the view that started it: a Back closes the picker
  mid-import, the picker rebuilt on the way back knows nothing about it, the result is reported to a
  stopped view, and opening the row the import is rewriting refuses the author with "already open in
  another tab" about their own tab. **A job must never call `openProject`**, which queues in its own
  right - asking for a turn from inside one is a chain that cannot resolve; `ProjectPicker.create`
  is written around that. The busy state is a field the draw reads, not a poke at a live control, and
  it disables every button on the page.
- **Every view swap runs in a queue, one at a time.** `AppShell.queue` chains them, and it is what
  makes back-and-forward safe: two swaps in flight interleave, and the older one's `showPicker`
  lands *after* the newer revealed the session — hiding it again under a renderer that has not
  measured itself, which is the 0x0 canvas above reached from a new direction. A queue rather than
  the generation guard `DomRenderer.render` and `ProjectPicker` use for their version of this: those
  two can drop a superseded pass because painting is all it would have done, while a swap holds a
  lock and a storer and has to finish. A rename is queued too, dialogs included, so a `popstate`
  cannot close the session it is about to move — unqueued it closed that session twice and drew the
  list, which is what `RenameProject.test.ts`'s "wins a race with a Back" pins. **A queued swap reads
  the URL at its turn**, not when the navigation fired: a back-and-forward burst collapses instead of
  tearing the project down, and a rename landing while a Back waits behind it wins, the Back being
  swallowed rather than left drawing the picker under a URL naming the renamed project.
- **That swap lives outside `src/index.ts` for the same reason `editorBoot.ts` does.** The entry
  point self-boots on import and looks its elements up by id, so no suite can reach it — put
  stateful logic there and it ships untested. Every other browser suite mounts through
  `createVnRoot`, straight onto a visible body, so none of them can see a hidden-mount bug either.
- **The open project is in the URL: `index.html?project=<directory>`, `src/projectUrl.ts`.** A
  reload, and webpack-dev-server's reload-on-save, land back in the project rather than at the front
  door. It carries the **directory**, because that is what `bootEditor` is told and what a project
  whose manifest does not parse still has. A bare URL is still the picker, so ticket 02's "a cold
  boot always enters the picker" stands — `lastOpened` deciding is the app guessing, a URL deciding
  is the author having said. Three ways a directory arrives and one routine for two of them: the
  first load and every back/forward go through `goTo`, which **records nothing back** to the URL
  (it does replace it with the bare one when the link will not open), while `openProject` and
  `backToProjects` are the author's own gestures and push *after* doing the work. That split is what
  stops a `popstate` pushing an entry for the move it is reacting to. A rename **replaces** rather
  than pushes, overwriting the entry that named the old directory — that entry and no other, so an
  older entry naming the same project survives a rename and walks back into the boot's fourth
  refusal. A URL naming a project that will not open lands on the picker with the reason in its
  banner and the URL replaced with the bare one, because the invariant worth keeping is that the URL
  matches the view; the refusal carries its own **advice** line alongside its reason, since the
  picker appending one hard-coded sentence to every reason read as "There is no project called "x".
  Close it there." the moment a second reason existed. `AppShellOptions.navigation` is **required**,
  not defaulted to `browserNavigation()`: the browser suites run in a page whose URL is vitest's.
  `.scratch/project-library/issues/06-the-open-project-in-the-url.md` has the format comparison.
- **Renaming is the directory following the manifest's id, and never the reverse.** The trigger is
  manifest adoption: `VnEditor.onManifestAdoptedCallbacks` reports, `AppShell.rename` compares the id
  to the directory and acts — storage stays out of `src/editor/`. Two orderings matter. The store's
  (`renameProject`) is overwrite-delete → marker → copy everything but the manifest → **write the
  manifest, which is the commit point** → delete the source → clear the marker and carry
  `created`/`lastOpened` across. The session's is ask → **let the storer land** → check room → ask
  about an overwrite → take the destination lock → **close** → move → reopen: the storer before the
  size because the blur that started the rename also flushed the manifest and the size walk must not
  overlap that write (see `walk` above), the lock before the close so a refusal never strands the
  author, and the close before the copy so a live storer cannot write into the tree mid-copy.
  `bootEditor` takes an already-held lock for exactly this caller. **A rename that fails past the
  last refusal closes whatever is open and gives the destination lock back** before falling back to
  the picker; it used to null the session and leave the old directory locked for the life of the
  page, which is what turned one failing rename test into a whole failing file.
  The session is carried across, not just the files: `VnPlayer.restorePath` replays the old path
  against the rebuilt player (a rename does not touch the script, so it replays whole), and the
  session's global save is written by hand under the old id before the move — a close flushes the
  buffers and not the save data, and `seenCommands` moves on every undo and decision without one.
- **`opfs.ts`'s `writeFile` streams a Blob** (`blob.stream().pipeTo(writable)`; `pipeTo` closes the
  stream itself, so no `close()` after). `copyTree` is the one recursive copy — a rename's today,
  export and import's later — and it goes through `writeFile`, so it is serialized per path like
  every other write rather than being a second way to put bytes on disk.
- **`recoverProjects.ts` runs before the picker's list walk, on every render.** It finishes a rename
  whose tab was killed, and sweeps directories with no `manifest.yaml`. **The destination's manifest
  is the only question it asks**: absent means the copy never committed (drop the marker, let the
  sweep take the half-copy), present means the tail is what did not finish (`completeRename`, which
  the rename itself also calls — so a crashed rename becomes what an uninterrupted one would have
  been). The marker is a hint and can never on its own cause a delete; both deletes take the lock on
  what they are about to remove, because between commit and delete *both* directories are valid
  projects and a rename in flight elsewhere holds a manifest-less destination. A manifest that does
  not parse is **not** swept — that is an author's project with a typo in it. Neither is a manifest
  with no script: that is the state `createProject` passes through between its two writes, and
  deleting on it would be a wrong delete. **Every step is wrapped so recovery can never stop the
  picker drawing** — a browser interrupted mid-delete still holds the tree and throws
  `NoModificationAllowedError`, and that rejection used to reach the entry point's catch and replace
  the whole library with "Something went wrong". A failure leaves the marker standing and the next
  render retries.
- **`navigator.storage.persist()` is asked on the first store**, at most once per page load
  (`src/storage/persistence.ts`), and the answer is reported rather than assumed — the picker shows
  `persisted()`, re-read on every render. `megabytes()` lives beside it, because every caller of one
  is a caller of the other.

### The archive - how a project leaves the browser and comes back
`src/storage/archive.ts`, tranche 3 of `design-docs/PROJECT_STORAGE.md`, landed 2026-09-06. UI-free,
and **the only file in the repo that imports zip.js**, so "does the zip library reach the player
bundle?" is answerable by reading one import list. (It does not: checked against `dist/playerIndex.js`
when this landed, and `npm run build` prints every bundle's size.) The library is pinned to
`@zip.js/zip.js/lib/zip-core-custom.js` - `.scratch/project-archive/spec.md` says why, the package's
`exports` map types the deep specifier (see `moduleResolution` under Build tooling caveats), and
`webpack.config.js` says why `import.meta.url` is defined away.
- **The invariant is the whole format: an archive always holds a project that parses and has a
  script.** Export refuses to build one from a project whose manifest does not parse or whose script
  is missing; import refuses one that fails the same test. Neither degrades, warns and continues, or
  lands a partial project. That is ADR 0002's line drawn at the format boundary, and it inherits the
  asymmetry exactly: **the manifest gates the archive, the script never does** - a manifest declaring
  files nobody has drawn yet, a script with parse errors and a script naming undeclared ids all travel
  freely. Read `docs/adr/0005-an-archive-holds-a-project-that-parses.md` before touching either gate.
- **`planImport(entries, available)` is the seam, and it is pure.** `ArchiveEntry` is
  `{ path, size, blob() }` - the size from the central directory, the bytes lazy - so normalization,
  every refusal, both caps and the README skip are settled over a listing with no zip library and no
  OPFS in the way (`test/unit/archive.test.ts`), and a refused archive inflates nothing at all. The
  design doc specifies an `AsyncIterable` here and is amended: a one-pass iterable cannot answer what
  the archive sums to or what its manifest says before the first write.
- **The caps are arithmetic over what the archive claims** - 5,000 entries, and 2 GB or the free space
  `availableBytes()` reports, whichever is lower - checked before anything is inflated, which is what
  makes a zip bomb a refusal rather than a race with the quota.
- **Import writes the manifest LAST, which contradicts `createProject` deliberately.** An import is a
  copy, not a mint: a manifest written first would leave a crash mid-import looking like a valid
  project with files silently missing. `renameProject` commits the same way. That single write is the
  commit point, and it buys the crash recovery for free - `recoverProjects` already sweeps
  manifest-less directories - which is exactly why an import holds the destination's lock for the
  duration: a live import is in that state, and the sweep takes the lock on what it deletes.
- **Anything that claims an id drops its saves.** `deleteSaveData(id)` fires on every import rather
  than only on an overwrite: the player writes to the same `vn-save-<id>` keyspace, so even a fresh
  directory can collide with a published build's saves, and a save describing another story sits in
  Load as one that will not load. **Claiming is the commit, not the attempt**: an overwrite drops them up front,
  having just destroyed the project they described, but a new directory drops them only once its
  manifest lands - so an import refused partway, above all a URL import on a flaky network, leaves a
  reader's saves where they were. `exported` goes with them; `created` is *kept* on an overwrite and
  minted only for a new directory, because it is what the picker orders by and the row must not move.
- **Export flushes or locks, and which one is not a choice.** The **open** project is covered by
  `session.storing.flush()` - the debounce is 2000ms, and a walk must not overlap a write (see
  `walkFrom`) - and **another** project is covered by its project lock. `takeProjectLock` is
  `ifAvailable`, so a session asking for the lock it already holds would refuse itself. Do not add a
  `.crswap` filter: it would be a second rule for a hazard these two already close.
- **`README.txt` is the one place an archive is not exactly the project tree**, generated at the root
  and skipped on import by exact path, so a README an author put in their own project round-trips.
  Import skips the player a published zip carries the same way (`NOT_THE_PROJECT`), which is what
  makes a published zip import as exactly the project it was built from. **And what macOS Finder's
  Compress adds is skipped before anything else looks at the listing** - the `__MACOSX/` folder of
  AppleDouble `._` stubs and every `.DS_Store` (`isFinderMetadata`). `__MACOSX` beside the project's
  folder meant there was no single wrapper to strip, so every zip of a project folder made in Finder
  was refused as having no manifest until 2026-10-12; the escape check still runs over those entries
  first. Its
  wording ships inside every archive already exported and cannot be corrected later: no architecture
  in it, and an instruction rather than a prohibition. The app URL is hardcoded, because an archive
  outlives any one deployment of the app.
- **Delivery is `<a download>` over an object URL** (`src/chrome/download.ts`), in every browser,
  because being the mechanism the platform offers everywhere is the archive's whole justification.
  Nothing automated covers the anchor - a headless browser will not show you a file arriving in
  Downloads - so it is verified by hand, like `enterFullscreen` and `npm run dev`.

### The published folder - how a reader gets a project
Tranche 4 of `design-docs/PROJECT_STORAGE.md`, specified in `.scratch/published-folder/`. A published
folder is `manifest.yaml`, `script.yaml` and every file the manifest declares, with the player beside
them as `index.html` - the shape `dist/` already has. `src/publishedFolder.ts` is what the three
things touching it share. ADR 0007 is its invariant: it is complete.
- **The player plays the folder it is served from.** `src/playerBoot.ts` is the boot, lifted out of
  `src/playerIndex.ts` for the reason `editorBoot.ts` was: an entry point that boots itself on import
  cannot be reached by a suite. It is **told** the folder's address - the page's own directory in
  production, the served `test-assets/` in `test/browser/PlayerBoot.test.ts` - and hands it to
  `RelativePathResolver` as its base, so a payload's assets resolve against it too. It returns a
  booted player or a refusal; the entry point is left with the fullscreen button and the error line.
- **It sets `document.title` from the manifest**, for a folder and a payload alike, rather than
  publish templating `index.html` - publish copies the player's files byte for byte.
- **Three refusals, one line**: `manifest.yaml` or `script.yaml` would not load, or the manifest does
  not parse. On `file:` the first two say the folder has to be opened from a web host, because a page
  there may not `fetch()` its neighbours while `<img>` still loads - so the YAML is what fails.
  **Checked by hand, since nothing automated opens a page from disk**: `npm run build`, open
  `dist/player.html` from `file:`, and read that message. Also by hand: serve `dist/` statically and
  open `player.html` - the demo plays and the tab says "WebVn Demo".
- **One list serves both directions**: `publishedFiles(manifest)` is the manifest, the script and every
  declared path, deduplicated. Publish writes exactly it and URL import fetches exactly it, so a
  third kind of file - an included script - joins in one place.
- **URL import is a producer, not a second import.** `src/storage/urlImport.ts` turns an address into
  the `ArchiveEntry` listing the zip reader makes from a file and hands it to `importProject`, which
  is where the lock, the save drop, the manifest-last commit and `created` stay written once. It
  imports no zip.js. It asks for the back half's one option, `{ refuseTaken: true }`: **a URL import
  never overwrites**, and a taken id comes back as its own result kind, `taken`, because the two
  surfaces that reach it word it differently. That refusal is what makes streaming safe - the
  destination is always new, so a host failing halfway has destroyed nothing, and what it wrote is a
  manifest-less directory the picker's `recoverProjects` sweeps on its next render. No new cleanup.
- **The order is the spec's and it is load-bearing**: `manifest.yaml`, its parse, `script.yaml`, the
  entry cap - all before the back half, and all refused in URL import's own words. The back half then
  takes the lock and checks the id **before any declared file is fetched**; each file is fetched by
  its entry's `writeTo`, against the manifest response's final URL, piped straight into OPFS through
  `metered` - a running byte total across the whole import, since a host does not reliably say sizes
  up front - and a `Watchdog` that abandons a file delivering nothing for 30 seconds. The first file
  that fails ends the import and is the only one named. A 200 served as `text/html` is a missing
  file: that is a single-page-app host answering with its front page.
- **What an address means is a pure function** (`publishedFolderAt`), refused beside the dialog's
  field; what the network says lands in the picker's banner, under the site's host name where an
  archive's filename goes. Both wordings are the design canvas's *Published folder* page.
- **A host without CORS headers and a host that is not there fail as the same `TypeError`**, by
  design, so a failed manifest request is asked again in `no-cors` mode (`answers`): that resolves,
  opaque, whenever the host answered at all, and rejects only when nothing could be reached. The two
  banners follow. **The CORS one cannot say whether a manifest is there** - an opaque response hides a
  404 as well as a 200 - so it says the address may be wrong and names `Access-Control-Allow-Origin`.
  A redirect without the header fails the same way, which is why a typed `/name` gets its `/` before
  anything is fetched: GitHub Pages' own `/name` to `/name/` redirect carries none. **A suite reaches
  that case through `commands.serveWithoutCors()`**, a browser command in `vitest.config.mts` that
  serves `test/fixtures/published/` from Node, bound to `127.0.0.1` on a port of its own, with no CORS
  headers. Not vite's server under its other host name: that passed locally and failed on CI, where
  `localhost` resolved to `::1` and nothing listened on `127.0.0.1` at all.
- Its suites fetch `test/fixtures/published/<case>/`, each a way for a folder to be wrong, with ids
  named after the suite. **Checked by hand**: the 30-second stall (a local server that sends headers
  and then nothing), and a real cross-origin import from GitHub Pages.
- **Publish is `publishProject(directory, playerFolder)` in `archive.ts`**, which stays the only module that
  imports zip.js. It writes `README.txt`, the player, then `publishedFiles` - never a tree copy, so an
  undeclared file never reaches a reader - into `<project-id>-published.zip`. It refuses as export
  does for a manifest that does not parse or a missing script, and **refuses while any declared file
  is missing, naming every one** (`kind: "missing"`), since here the author is reading and each is
  theirs to fix. It records nothing in `editor.yaml`: a published zip is not a backup.
- **The player's files are `PLAYER_FILES` in `src/publishedFolder.ts`**: `player.html` served,
  `index.html` published, and `playerIndex.js`. Publish is **told** the folder to fetch them from
  (`PUBLISHED_PLAYER_FOLDER` beside the editor page - see the published player under Build tooling
  caveats; stand-ins in `test/fixtures/player/` for the suite) and copies them
  byte for byte. **If the build ever splits the player into more chunks, that list must follow, and
  nothing automated would notice** - every published folder would ship without the chunk. The list
  only grows on the import side: a name that stops being published keeps being skipped.
- **The button is in `src/sessionTools.ts`, not the entry point**, so a suite reaches it: `wirePublish`
  gates it on the manifest parsing (`gateOnManifest`, which Copy player link and Export ZIP share),
  and `publishSession` flushes the storer, publishes, delivers, and opens one of two `noticeDialog`s -
  "Published", saying to put the files on a static web host, or "Not published", listing every
  missing file. Dialogs rather than the message line because the refusal is a list. **Checked by
  hand**: a real build's Publish fetches the player, and the zip, extracted onto a static server,
  plays from its `index.html`.

### Save/load
- `VnGlobalSaveData` contains `seenCommands` (interval-encoded integer set) + `saves[]`. `seenCommands` is intentionally **global and mutable** — once a command is seen, it stays seen across undo, save slots, and replays. This is standard VN behavior: skip-mode only fast-forwards through text the player has already read. It lives on `VnPlayerState` for convenience but is not part of the immutable snapshot contract; don't try to "fix" it without a real reason.
- Save slots are `{ timestamp, path: number[] }` where `path` is `[...decisions, remainingAdvances]`.
- Persisted via `saveToLocalStorage(id, data)` under key `vn-save-<id>`, where `id` is the manifest's.
- **An id is reusable, so anything that changes or destroys one has to move or drop its saves.** A
  save left under a freed id is inherited by the next project to claim it, and its paths describe a
  story that project does not have — its replay is refused, so Load offers the reader a save they
  never made and cannot load. `moveSaveData(from, to)` carries them on a rename and **clears `to` when
  `from` has none**, which is what stops a renamed-onto project adopting the saves of the project it
  destroyed; `deleteSaveData(id)` is delete's half, keyed on the manifest's id rather than the
  directory, and an import's, where it fires on every import rather than only on an overwrite.
  The two-level prefix is `design-docs/PROJECT_STORAGE.md`'s: localStorage is origin-wide, so an
  author-chosen id needs a keyspace separate from the app's own, and it leaves `vn-editor-*` free.
  The key comes off the state - `seedState` copies the manifest's `id` and `title` in, so a reload
  carries the key with it and no caller can swap the story without swapping the key (ADR 0001's
  2026-08-29 amendment; the threaded `setSaveId` it replaced had a silent wrong-key failure mode).
  An in-session id change is a project rename by the crudest definition: later writes go to the new
  key, nothing migrates, nothing re-reads the old one.
- **A save that no longer replays is an _incompatible save_, and every refusal is one type.**
  `fromShorthandPath` throws `IncompatibleSaveError` for an option that is gone, a decision or lines
  the story no longer has, and a replay that now walks into a loop or jumps to a label that is gone -
  anything it let through would stop the Load and Save menus drawing at all. `VnPlayer.canLoadFromSlot` is a
  trial replay, **on a fresh `seenCommands`**: `advance` marks what it applies as seen and skip mode
  trusts the marks, so checking a save must not mark its route read. The Load menu asks it per slot
  per draw and draws a dead save inert with its delete live - with no button role rather than a
  disabled one, since aria-disabled would disable the delete inside it; the click still catches the refusal,
  because in the editor the story can be reloaded under an open menu. `loadFromSlot` and `undo` both
  assign nothing until their replay succeeds, so a refusal leaves the player where it was.
- **The menus ask through the stage, never the browser.** `DomRenderer.ask` draws a stage dialog
  (`menus/StageDialog.ts`) inside the open menu and resolves with the answer's index, or null when it
  is backed out of. A `window.confirm` or `alert()` leaves fullscreen, which is what it replaced, and
  the browser suites stub both to throw. The save list is hidden rather than covered while a question
  is up - every stage surface is translucent - and right-click backs out of the question before the
  menu. Its classes are `vn-stage-dialog-*`, never the chrome's `vn-dialog-*`: the editor puts both
  on one page. Deleting a save stores it at once, like saving does.
- `loadFromLocalStorage` does **not** validate shape beyond `JSON.parse`. Only `ConsecutiveIntegerSet.fromJSON` uses Zod. Be defensive if you add fields.

## Conventions
- Prettier config: `printWidth: 120`, `semi: false`. ESLint extends `eslint:recommended`, `@typescript-eslint/recommended`, `prettier`.
- File names: PascalCase for classes (`TextBoxRenderer.ts`), camelCase for modules of functions (`booleanExpression.ts`, `transitionFactories.ts`).
- No emojis in code or commits.
- CSS lives next to the renderer that uses it and is imported via `import "./x.css"` (handled by style-loader).

## Known rough edges — read before changing
See [ROUGH_EDGES.md](./ROUGH_EDGES.md) for the running list of typos, design smells, and dead code paths that propagate through imports. Skim it before changing the affected areas; consider fixing rather than working around.

## Design docs — decisions not yet built
`design-docs/` holds architecture that has been reasoned through but not implemented. It is not documentation of
the current code, so do not read it as describing what exists - with one exception: as parts of a doc get built,
the section describing each is marked **Landed** with a date in place, rather than deleted. Those markers are
the only sentences in `design-docs/` that describe the present tense, and they exist so a reader can tell a
prescription that is still waiting from one that is now code.

**They are binding, not merely topical.** Each one already *decides* things, often in more detail than a reader
skimming for its subject expects — mechanisms, key formats, UI triggers, and enumerated audits of existing code.
Before deciding something in their territory, check whether they have already decided it: this has been
rediscovered the expensive way more than once, most recently in `.scratch/manifest-editor/`, which re-derived a
mechanism `SCRIPT_INCLUDES.md` prescribes outright. The list below says what each one settles, not just what it
covers.

- [PROJECT_STORAGE.md](./design-docs/PROJECT_STORAGE.md) — how an author's project (script, assets, metadata) is
  stored while editing and how it leaves the browser: OPFS as the working copy, a `.webvn.zip` archive as the
  canonical artifact, a library of projects rather than one, and four ingestion paths sharing one back half
  behind a `SourceLoader`. Read it before touching the asset loaders, `src/domRenderer/assetPaths.ts`, the
  editor's boot path, or anything that writes to localStorage.
  **Already decides:** the save key is `vn-save-<id>` and why the prefix exists; renaming a project orphans the
  old key deliberately rather than migrating; the rename dialog is triggered from the manifest *on editor blur*,
  and blur's weaknesses (incidental focus changes, never fires on a tab close) are named there. Its `assets/`
  layout is now what the code builds.
  **Its first six tickets landed 2026-08-30** and are now `src/storage/` - see "Project storage" above, and
  `.scratch/project-storage/` for the reasoning behind each. What is left of the doc is everything that
  follows from having a store: the picker, rename, import, export and the nag. That spec still carries the
  vocabulary rule that the editor **stores** a project while a **save** is the player's.
- [SCRIPT_INCLUDES.md](./design-docs/SCRIPT_INCLUDES.md) — splitting a story across YAML files with an
  `include` directive, resolved at parse time rather than as a command. Read it before changing
  `SourceLocation`, `storyToCommands`, `updateLabels`, or the editor's buffer handling.
  **Already decides:** the multi-buffer mechanism — one `CodeMirror.Doc` per file swapped with `swapDoc`, a file
  switcher, markers filtered to the open buffer plus an indicator that a *different* buffer has errors, and
  "clean" redefined as all buffers clean. **Half of that landed with manifest editing** and the section says
  which half; what is left is the part that is about N files rather than two, enumerated there with line
  numbers, so that audit does not need doing again.
- [EDITOR.md](./design-docs/EDITOR.md) — autocompletion, command documentation, list continuation and
  find-in-file for the script editor, and the CodeMirror 6 migration under them (5.x was archived in April
  2026). Read it before touching `src/editor/`, the command registry, or the `codemirror` dependency.
  **Already decides:** the 5.x-to-6 API mapping, one row per call the editor makes — including `swapDoc` to
  `view.setState()`, which is what makes a `Doc`-per-buffer editor a port at migration time rather than a
  deletion.

Sequencing across the three lives in [TODO](./TODO), which folds the dependency graph between them into the
backlog rather than leaving an ordering nobody wrote down.

## Things that are NOT used — do not rely on them
- `src/reactRenderer/` — partial, no decisions/sprites/bg/audio. Left in the repo per README but not reachable from either entry point.
- `src/pegjsParser/` — superseded by `YamlParser`. Not imported anywhere that ships.
- `experiments/` — side tracks, listed in `.eslintignore`.

If you're tempted to import from any of these, don't.

## Commit / branch workflow
- Develop on the branch specified by the task instructions (for agent-driven work this is usually `claude/<something>`).
- Create a NEW commit rather than amending; never skip hooks (`--no-verify`) or force-push without explicit user approval.
- Do not open a pull request unless explicitly asked.
- Commits end with the Claude Code session link footer when made by an agent.

## Typical tasks and where to start

- **Add a new command (e.g. `wait`, `setVar`)**: create `src/core/commands/<area>/YourCommand.ts`, define a Zod schema, subclass `Command`, call `registerCommandHandler`. Then add a side-effect import in `src/core/player.ts`. If it names an
  asset or actor id, override `references()` so a typo is a warning rather than a crash, exempting
  any value the engine has spoken for. If it decides where the story goes next from anything besides
  `commandIndex` and `variables` - whether a line has been seen, a seeded random - add that to `position`
  in `src/core/state.ts`. The replay jump and `State.loopJump` treat a position seen twice, with no
  decision answered in between, as a loop, so a command that steers on something else would make them
  call a working story a loop. Add an example line to the demo's `test-assets/script.yaml` - the player plays it as the published folder it is served from, Add demo project imports it, and `src/demoStory.ts` hands it to the suites - and extend `test/demo/DemoStory.test.ts` to cover it.
- **Add a new background transition**: create in `src/domRenderer/bgTransitions/`, call `registerTransition(name, factory, optionsSchema)`. The schema is wired into the `bg` command's options automatically.
- **Add a new renderer sub-component**: follow `SpriteRenderer` / `BackgroundRenderer` — constructor takes `vnRoot`, `renderer`, optional asset loader; `render(...)` returns a Promise that resolves when animations complete. Each takes its slice of `animatableState` plus, where it resolves asset ids, the declarations that slice does not carry (`render(sprites, actors, animate)`, `render(bg, backgrounds, animate)`, `render(audio, audioAssets)`) — a narrower dependency than handing every sub-renderer the whole `VnPlayerState`. Be careful with the `animate=false` path (drop listeners, cancel transitions).
- **Touch anything about where files live**: read "Project storage" above first, then
  `design-docs/PROJECT_STORAGE.md` for the parts still unbuilt. `src/storage/opfs.ts` is the only place that
  talks to OPFS, `src/storage/projectStore.ts` is the only place that knows the `projects/<id>/` layout, and
  `src/domRenderer/assetPaths.ts` is the only place that builds an `assets/` path. The browser suites share
  one origin and run their files in parallel, so a test that writes into OPFS needs `test/helpers/opfs.ts`'s
  scratch directory rather than the root. **A scratch directory is not enough on its own: the project
  directory *names* must be unique across browser suites too.** `navigator.locks` is origin-wide and knows
  nothing about scratch roots, so two suites using the same directory name contend for one
  `vn-project-<directory>` lock even though their files are nowhere near each other. `RecoverProjects` and
  `RenameProject` both used `old-name`/`new-name`, and both take locks on exactly those directories - a boot
  refused as "already open in another tab", then every later test in the file timing out. It reproduced
  roughly one run in three, only with the whole browser project running, and never with either suite alone.
  Name a suite's directories after the suite.
- **Change the save format**: bump/validate in `loadFromLocalStorage`; keep an eye on `toShorthandPath` and `fromShorthandPath` — those two plus `ConsecutiveIntegerSet.toJSON/fromJSON` define what persists.
- **Touch the asset panel**: read "The asset panel" above, then `.scratch/asset-panel/` for the spec,
  the tickets and what each landed against them - plus the design canvas the spec links, which
  is binding for pixels. `src/editor/declarations.ts` is the only walk of the three declarations in
  tree shape, `src/editor/undeclaredFiles.ts` the only thing that decides where a file nothing
  declares is drawn, `src/yamlParser/manifestEdit.ts` the only place a declaration is spliced into or
  out of manifest text, and `src/editor/assetPanel.ts` the only thing that draws them. Nothing covers
  a preview tab actually opening - `window.open` is stubbed in the suite - so check that by hand,
  like `enterFullscreen` and `npm run dev`.
- **Touch the archive**: read "The archive" above, then `.scratch/project-archive/` for the tickets
  and the three decisions taken against the design doc. `src/storage/archive.ts` is the only place
  zip.js is imported and the only place that knows what a `.webvn.zip` holds; `test/unit/archive.test.ts`
  is where a refusal, a cap or the normalization rule is pinned, and the two browser suites are where
  the writing is. Nothing covers the `<a download>` or the bundle split - check both by hand.
- **Add tests**: the directory a test sits in is what picks its vitest project — `test/unit/` (node), `test/browser/` (real Chromium — CSS transitions/animations actually fire, so render promises resolve like in production), `test/demo/` (whole-story playthroughs, which only `npm run test:demo` runs). Nothing keys off the filename, so a browser test misfiled under `test/unit/` runs in node and dies on a missing `document`. Put a test in the demo project only if it needs to walk a long stretch of a story — anything narrower belongs in `browser` so it stays in the fast gate. Start from `test/helpers/vnHarness.ts`: `startEditor(manifestText, script)` mounts player, renderer and editor over one root (with `typeManifest`/`blurEditor` to drive an adoption), `startVn(script)` parses a YAML story, mounts a `DomRenderer` into a fresh root and resolves at the first stop (pass `{ manifest }` when the script names assets or actors - `TEST_MANIFEST` declares none, and an undeclared asset now throws in the renderer), `nextStop(renderer, player)` waits for the next one, and `textBoxText`/`spriteElems`/`liveSprites`/`decisionItems` read the result out of the DOM. Node-side suites build commands through `test/helpers/commands.ts` instead. `ConsecutiveIntegerSet`, `VnPath` and the core state machine are covered; `test/browser/DomRenderer.test.ts` is the smoke test for the DOM render path; `test/demo/DemoStory.test.ts` covers the demo end to end. Sub-renderer promises must resolve even when there is nothing to animate, or the render loop stalls (see the empty-children guard in `DecisionRenderer.render`).

## Build tooling caveats
- Package manager is **npm** (`package-lock.json`). Do not reintroduce `yarn.lock`; the two are not interchangeable here. npm enforces peer dependencies and yarn 1 ignored them outright, so the same `package.json` resolves to a different tree under each. That is also why `yaml` must stay at a version vite accepts for its optional `yaml: "^2.4.2"` peer: drop below it and npm refuses to hoist `vite`, which breaks `@vitest/browser` with `Cannot find package 'vite'` in every test file.
- `webpack-dev-server` is on v6 and `webpack-cli` on v7, against webpack 5 (still the latest major — there is no webpack 6). Five things about that config are load-bearing:
  - `devServer.static` serves **one directory off disk, `dist/published-player/`, unwatched**, and
    nothing else. v4+ replaced v3's `contentBase` (which defaulted to the CWD) with `static.directory`,
    defaulting to `./public` - a directory this repo does not have. Everything else is served from
    memory by webpack-dev-middleware: the html goes through `file-loader` via the `import "./index.html"`
    side effects and `test-assets` through CopyPlugin, so both land in the compilation. Unwatched,
    because a watched static directory reloads every open page when it changes and the published
    player's build rewrites it on every rebuild.
  - `process.env.WEBPACK_SERVE` gates `devtool: "eval-source-map"`. v3 set `WEBPACK_DEV_SERVER`; v4+ sets `WEBPACK_SERVE`. Getting this wrong does not error — dev builds just silently lose their source maps.
  - dev-server 6 requires **node >= 22.15**. CI pins `node-version: 22`, which resolves above that, but dropping the CI node version would break `npm run dev` only, and nothing in CI would notice.
  - **The config is three builds, and the third is the player Publish copies**: `editor` (`app.js`),
    `player` (`playerIndex.js` beside the demo, which `npm run dev` serves and live-reloads), and
    `published-player`, the same entry built into `dist/published-player/` - always in production mode
    and with `devServer: false`, so it carries none of the live-reload client and hot-update code the
    dev server adds to every build it serves. That code, copied into a published folder, connected
    back to the dev server from wherever the folder was opened, and after the next rebuild reloaded
    the page forever (reported 2026-09-28). **`devServer: false` also means webpack-dev-middleware
    neither serves that build nor keeps it in memory**, so under `npm run dev` it is written to disk
    and served by `devServer.static` above - which is why a split config with `devServer: false` on
    the *served* player is not the fix: `player.html` 404s. Only `editor` carries `devServer` options,
    because webpack-cli starts a server per config that has them. Under `npm run build` the two player
    bundles come out byte-identical. The cost is under `npm run dev`: the dev server tells pages to
    reload only once every build has finished, so a save touching player or shared code waits for a
    production build as well - measured at 3 to 4 extra seconds.
  - **Only the `editor` build type-checks**; the two player builds set ts-loader's `transpileOnly`.
    ts-loader reports on every file `tsconfig.json` takes in, not only the ones a build bundles -
    checked by planting a type error in `src/playerBoot.ts`, which only the player imports, and
    watching the editor's build fail on it. Three checks side by side took `npm run build` from 16s
    to 41s; it is 29s with one. The output is the same either way, bar the module ids webpack derives
    from the loader string.
- The `resourceQuery: /raw/` rule (`type: "asset/source"`) is what makes `import yaml from "./x.yaml?raw"`
  work in the build. It matches vite's native `?raw` suffix on purpose, so a module has one spelling that
  works in webpack and in all three vitest projects; the ambient module declaration for it is
  `src/types/yamlRaw.d.ts`. **Dormant since tranche 4**: its one user, `src/demoStory.ts`, became a test
  fixture that no shipped module imports, so nothing in either bundle goes through it.
- Nothing automated covers `npm run dev` — verify it by hand after touching webpack config. HMR is on by default in v4+; with no `module.hot` handling in the app a source edit triggers a full page reload.
- **`import.meta.url` is defined away by `DefinePlugin`**, and that is about zip.js rather than about
  us: `lib/zip-core-base.js` opens with `setDefaultConfiguration({ baseURI: import.meta.url })`, and
  webpack resolves that to an absolute `file://` path on the machine that built the bundle and emits
  it as a string literal - so a deploy would publish the CI runner's checkout path. Pinning to
  `zip-core-custom.js` does *not* avoid it (that entry re-exports the base one); what pinning avoids
  is the consequence, since `workerURI: null` means nothing is ever resolved against `baseURI`.
  Nothing of ours uses `import.meta`. Verified by grepping `dist/app.js` for `file:///`.
- `@types/react` is in `dependencies` but should be `devDependencies`.
- `src/types/screenOrientation.d.ts` declares `ScreenOrientation.lock` back into `lib.dom`, which dropped it in TS 5.9. It is a global augmentation (no imports/exports), picked up because `tsconfig.json` has no `include`. Both fullscreen call sites `.catch()` the rejection non-mobile browsers give.
- `tsconfig.json` targets `es6` / `module: es6`. `allowJs: true` is needed for `pegjsParser/parserWrapper.js` only.
- **`moduleResolution: "bundler"`** makes TypeScript look an import up the way webpack and vite already do, reading a package's `exports` map. It was `"node"` until 2026-09-29, which predates those maps and walks `node_modules` by path instead, so a name that exists only in a map was invisible to the type checker while both bundlers resolved it fine. Two names need it. `vitest/browser`, where the browser suites get `commands` and `userEvent`, is defined only in vitest's map and does not resolve under `"node"` at all - vitest 5 took away the `@vitest/browser/context` path that did. And `@zip.js/zip.js/lib/zip-core-custom.js`: `"node"` resolved it to the library's JavaScript source, and a hand-written `src/types/zipJs.d.ts` pointed it back at the package's types; `"bundler"` gets there through the map, so that file is gone. It changes what the type checker sees and nothing else - `dist/` came out byte-identical under both when it landed.
- `skipLibCheck: true` is load-bearing, not cosmetic: several dependencies ship `.d.ts` files that error under the TypeScript we build with - `@types/codemirror` names a `lib.dom` type TypeScript no longer defines, and `fdir`, under tinyglobby, imports `picomatch`, which has no types. Without it `tsc --noEmit` reports 5 errors under TS 5.9, every one of them inside `node_modules` (21 under `"node"`, which also lost vite's and vitest's declarations). It does not weaken checking of our own code against those libraries.

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/<feature-slug>/` in this repo, committed alongside the code. See [docs/agents/issue-tracker.md](./docs/agents/issue-tracker.md).

### Triage labels

The five canonical triage roles, each label string equal to its name. See [docs/agents/triage-labels.md](./docs/agents/triage-labels.md).

### Domain docs

Single-context: one [CONTEXT.md](./CONTEXT.md) at the repo root, and `docs/adr/`. Both exist. See
[docs/agents/domain.md](./docs/agents/domain.md).

`CONTEXT.md` is the glossary, and it is opinionated: terms carry an `_Avoid_` list naming the words this project
does *not* use for that concept. Check a term against it before coining one, and add resolved terms as they
settle rather than in a batch. Two distinctions it draws that are easy to trip over: a **script** is the text and
a **story** is the command sequence parsed from it; a command is **applied** to a state, while a manifest is
**adopted** by the editor.

The ADRs, newest first:
- `0008-a-jump-to-a-missing-label-stops-the-story.md` - a label no `label:` defines is an ERROR on the
  line that names it and a Story error when it is played into. Why it does not follow 0004: a jump that
  does nothing sends the story into the next line, which is a scene nobody sent it to.
- `0007-a-published-folder-is-complete.md` - publish refuses to write a published folder missing a
  declared file, and URL import refuses to read one. Why that is not a contradiction of 0005, which
  lets an archive carry exactly that: a backup is the author's, a published folder is for other
  people, and the round trip - what publish writes, import reads back - is the reason that covers
  every declared file.
- `0006-removing-an-asset-deletes-its-file.md` - the asset panel's remove takes the declaration *and*
  the file, confirmed and irreversible. Why leaving the bytes is not the safer default: one left
  behind rides into every archive the author exports. Tolerable because ADR 0004 makes a reference
  to a removed id a warning rather than a crash. Amended 2026-10-11: its other argument, that such a
  file is invisible, went when the panel began listing undeclared files, and the decision stands
  without it.
- `0005-an-archive-holds-a-project-that-parses.md` — a `.webvn.zip` always contains a manifest that parses and
  a script; export refuses to build one that does not and import refuses to accept one, which is 0002's line
  drawn at the format boundary. Why the archive refuses what the store deliberately tolerates.
- `0004-an-undeclared-reference-neutralizes-its-command.md` — an id no declaration answers becomes a WARNING
  and a `NoOp` at the same index, rather than a dropped command or a crash.
- `0003-the-url-payload-carries-the-manifest.md` — the `?vn=` payload is a two-document YAML stream, manifest
  first, and a single-document payload is refused rather than defaulted.
- `0002-a-bad-manifest-is-fatal-a-bad-script-is-not.md` — why `parseStory` always returns a state and
  `parseManifest` may return none.
- `0001-manifest-seeds-the-initial-state.md` — why the manifest seeds `VnPlayerState` rather than living beside
  it, why `id` and `title` live on the manifest rather than a wrapping type (2026-08-28 amendment), and why
  `seedState` copies them into the state anyway (2026-08-29 amendment).
