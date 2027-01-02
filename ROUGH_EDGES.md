# Known rough edges

Read before changing the affected area, and fix rather than work around where you can.

- **`exists()` in `opfs.ts` answers false on any error**, not only when the file is absent, and `recoverProjects.ts` deletes a directory on that answer. If looking up a manifest ever failed for another reason, the author would lose the project. Only `NotFoundError` should count as absent.
- **A story that reaches a declared file which did not load breaks the stage.** The background, sprite and audio renderers throw, and nothing catches it: the editor reports no error and the render never finishes. Publish refuses such a folder, so this is an authoring problem.
- **Asset panel writes are not in the `AppShell` queue**, so going back to the picker can close the session in the middle of one.
- **`hide` with an id that is not on screen does nothing and never warns.**
- **Save slots are labelled with an ISO timestamp and the raw path.**
- **The stage's Return button is small on a touch screen** and sits over the action bar.
- **Dead code:** `animations.css` has unused keyframes. `src/reactRenderer/` and `src/pegjsParser/` are not wired up.
- **Duplicated bootstrap:** the `declare global { Window }` augmentation is copied between `src/index.ts` and `src/playerIndex.ts`.
- **Corrupt saves load:** `loadFromLocalStorage` validates nothing beyond `JSON.parse`, so a save of the wrong shape loads and fails later. `loadSaveData` swallows a parse failure as if there were no saves.
- **Audio can load forever.** `loadAudio` waits for `canplaythrough` or `error`, and mobile Safari may fire neither until something plays. The asset panel's probe has a timeout; the loaders deliberately do not, since a slow event there is a slow connection. Unverified on a real iPhone.
- **`{and: <non-array>}` parses as true, and `{or: <non-array>}` as false.** `getBoolExprList` in `booleanExpression.ts` returns `[]` where it should return a `ParserError`.
- **Comparison operators do not type-check.** `["$name", "<", 5]` coerces like raw JS, while the `set` command's arithmetic throws on mixed types.
- **`ConsecutiveIntegerSet.toJSON` returns its internal array by reference.** Callers stringify immediately, so nothing breaks today.
- **Sub-renderers have no generation guard.** `DomRenderer.render` discards a superseded pass, but two animated passes suspended over the same text box can both resume and append into it, doubling the line. Unreachable today, because the only await there is a microtask and the browser drains those before the next click. It becomes reachable as soon as a genuinely async step appears. The fix is to thread the generation into the sub-renderers and check it before each DOM write.
- **A cancelled transition never resolves its promise and stalls the render loop.** No real input is known to reach it. See [docs/tickets-open.md](./docs/tickets-open.md).
- **An unanimated background render reports finished one frame before it paints**, which shows as a white flash whenever the editor loads a script. The `!animate` branch of `BackgroundRenderer.render` should paint before returning. Tests that look at the canvas wait one frame.
- **Object URLs accumulate across projects.** `OpfsAssetResolver` never revokes one, which is required within a session, since a loader's clones re-fetch their `src`. But closing a project does not give them back either. The resolver could revoke its own list on session teardown.
- **The asset panel can swallow a click.** It redraws wholesale on manifest adoption, which fires on blur, so clicking Preview while the manifest buffer is dirty and broken can replace the button mid-click. Pressing again works.
- **An SVG renamed to lose its `.svg` in Add asset passes the probe, then will not load**, because the stored file's type comes from its name. PNG and WAV decode by content, so renaming those is harmless.
- **CodeMirror 5 teardown is unverified.** It has no `destroy()`, and nobody has checked whether it leaves document-level handlers behind. The CodeMirror 6 migration settles it.
- **`listProjects` treats an unreadable manifest as no project.** Chromium refuses to read a file that is being written, so a picker in one tab can briefly drop a project being stored in another. The next render has it back. The fix is to tell absent from unreadable with `exists`.
