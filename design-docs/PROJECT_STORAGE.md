# Project storage

How an author's project is held while they edit it, and how it leaves the browser.

The constraint behind everything here: no cloud, no accounts, no server. A free tool with no strings attached
cannot have a backend, so it all happens on the author's own machine.

Status: built, except for the linked folder, single-file HTML export, a player for another origin, and an export
reminder. The code is in `src/storage/`, `src/picker/` and `src/publishedFolder.ts`.

Not about player saves, which are a path through a story in localStorage. The editor *stores* a project; a *save*
is the player's.

## Where asset bytes come from

`AssetResolver` turns a logical path into a URL, asynchronously, and only `AssetLoader.loadAsset` consults it. It
resolves paths, not ids: which file an id names is a manifest question and stays synchronous in `assetPaths.ts`,
because renderers ask it mid-render.

There are two resolvers, permanently. The editor reads OPFS, because the author's project has to survive. The
player fetches URLs and never imports, because a reader wants a first frame rather than a download, and because an
import can fail on quota. Caching in the player is deferred; the browser's HTTP cache covers the common case.

The ceiling for large novels is decoded bitmap memory, about 8MB per 1080p background, held for the life of the
page because the loaders never evict. No storage choice changes that; it needs eviction in the loader.

## Storage: OPFS

OPFS, IndexedDB, the Cache API and localStorage share one quota and one eviction policy, so durability does not pick
the backend. Any browser storage is a good working copy and a bad only copy. OPFS wins because:

- A linked folder on disk is the same `FileSystemDirectoryHandle` interface, so that layer is a handle swap.
- A project is a directory tree already, in the export and in a published folder too.
- Writes stream, so an import never holds an archive in memory.

Consequences:

- **A write is atomic by itself.** The File System Standard says nothing reaches the file until the stream is
  closed. Do not add a write-then-move scheme. Writes are serialized per path, so the last queued one wins.
- **There is no atomicity across files.** Nothing needs it yet.
- **A browser without OPFS `createWritable` gets no editor**, rather than a memory-only one. Safari support is
  unmeasured. A worker with `createSyncAccessHandle()` is the fallback, if someone reproduces a need for it.
- **Two tabs on one project would race**, so each project directory has a `navigator.locks` lock, and a second tab is
  refused.
- **Object URLs are never revoked during a session**: loaders hand out clones that re-fetch their `src`.
- IndexedDB is needed for one thing only, persisting a directory handle for the linked folder.

## Layout

```
projects/
  <project-id>/
    manifest.yaml
    script.yaml
    assets/
      sprites/<actor>/<file>
      backgrounds/<file>
      audio/<file>
editor.yaml
```

Everything above `assets/` is the project describing itself, which leaves room for included scripts. `editor.yaml`
is the editor's own bookkeeping (created, last opened, exported, a rename in flight). It sits outside the projects
so an archive is exactly one project directory, and it is losable by definition.

**The id is author-chosen and names the directory**, the archive, the save key and the published zip. The charset is
`^[a-z0-9][a-z0-9_-]{0,63}$` minus Windows reserved names, because an export is extracted onto real filesystems,
some of which fold case. Ids are unique per library, not globally. Two published VNs with the same id on one origin
share their readers' saves, which includes two GitHub Pages sites of one user. That is accepted.

**Enumeration is the truth about what exists.** The library is a directory listing with no index file to disagree
with. **The manifest is the truth about what a project is.** When a directory and the id inside it disagree, the
directory is renamed to match, never the reverse. A directory without a manifest is not a project.

## Renaming

Changing `id:` in the manifest offers a rename when the manifest is adopted. No browser can move a directory, so a
rename is a recursive copy and delete:

1. Check free space, since both copies exist at once. Confirm and delete an existing destination.
2. Record `pendingRename` in `editor.yaml`.
3. Copy everything except the manifest, then write the manifest. That write is the commit point.
4. Delete the source and clear the marker.

Recovery runs whenever the picker renders and looks only at the destination's manifest: absent, the copy never
committed and is swept; present, the rename is finished. The marker alone never causes a delete.

The author's own saves move with the rename. Those of people playing an already published build cannot, and the
dialog says so.

## A library of projects

The editor holds many projects, because with one, import would mean destroying what you were working on. The runtime
stays single: nothing in a session knows other projects exist, and switching is a full teardown and a fresh boot.

## Getting a project in

Every source is a producer of an `ArchiveEntry` listing (path, size, lazy bytes) feeding one back half, which
validates, caps, locks, writes the manifest last and reports. A new source is a new producer. The caps (entry count
and total size) are checked before anything is inflated, which turns a zip bomb into a refusal.

- **Archive**: a taken id is overwritten or cancelled. Renaming on import was rejected: a copy whose manifest still
  names the original makes the next adoption offer to move it onto the original.
- **URL**: reads a published folder. The manifest is the index, since HTTP has no directory listing, so an
  undeclared file cannot be imported. The first failure ends the import. A taken id is refused, never overwritten,
  because a host can fail halfway. Assets are copied rather than referenced, or the project would depend on someone
  else's server. The host must send `Access-Control-Allow-Origin`; GitHub Pages does, though not on its redirects.
- **The demo** is a URL import of the folder the app is deployed beside, so it exercises the real path.

## Leaving the browser

**The archive, `<project-id>.webvn.zip`, is the canonical artifact**, and OPFS holds working copies. It is the only
way out that works in every browser.

- It ends in plain `.zip` so any OS opens it. Nothing would ever register a custom extension.
- The manifest sits at the archive root. Import strips a single wrapping folder, because that is what re-zipping an
  extracted project produces, and identifies an archive by its magic bytes rather than its name.
- `README.txt` is the one file that is not the project's. Its wording ships in every archive already exported and
  cannot be corrected, so it holds instructions and no architecture.
- zip.js is imported from `lib/zip-core-custom.js`: about 30KB gzipped, no workers, deflate through the platform's
  Compression Streams.
- It never carries saves: a round trip restores the project, not a playthrough.
- It is an ordinary download. `showSaveFilePicker()` is Chromium only and belongs with the linked folder.
- Imports and exports disable their control and say what they are doing, without a progress bar: the honest unit is
  entries, and the author perceives bytes.

**Publishing** writes a published folder as a zip, with the player as `index.html` so a static host plays it at the
folder's own address. The player plays the folder it is served from.

- Publish lives in the editor and not on the picker's rows, because the editor is where a missing file is marked.
- The zip carries the player the editor was deployed with. Publishing again is how a story gets a newer one.
- Nothing in a published folder is obfuscated. Its files already reach every reader, which is also why URL import
  stays although it makes copying a story easy.
- It is not fully self-contained: `player.html` loads Source Code Pro from Google Fonts, so every reader's address
  reaches Google and an offline reader gets a fallback font. Vendoring it belongs in the player, not in Publish.
- GitHub Pages caches files for ten minutes, so a folder just republished can import as the older version.

**The URL payload** has a narrower job: a small script over assets that already exist somewhere. A link to a
published folder is the better way to share a project, so the payload should not grow into one.

## Not built

- **Linked folder.** `showDirectoryPicker()` is the only way to write a directory tree out of a browser, and it is
  Chromium only. OPFS stays the master and the folder is an explicit export and import target behind a remembered
  handle. Two-way sync is rejected: conflict detection and watching is where months disappear. It also breaks the
  asset panel's assumption that nothing else writes under `assets/`.
- **Single-file HTML export**, with assets inlined as data URIs. Pleasant below about 20MB. A smaller alternative is
  for Publish to also write the manifest and script into a `story.js`, since a page opened from disk can load a
  script but cannot fetch YAML.
- **A player for another origin.** `RelativePathResolver` takes a base address already. The open part is CORS and
  what a partial failure looks like.
- **An export reminder.** Today the picker's row says when a project was last exported.
- **Project sizes in the picker.** They have to be summed from `walk`, since `navigator.storage.estimate()` covers
  the whole origin.
- **Parallel writes during an import.** Files are written one at a time.

## Rejected

- **localStorage for assets**: about 5MB per origin, strings only.
- **IndexedDB for everything**: real transactions and better DevTools, but it loses the interface shared with real
  folders.
- **Electron or Tauri**: a second distribution target, no URL sharing, and code signing costs money every year.
- **A hosted cloud**: itch.io and GitHub Pages already provide the useful part for free.

## Open questions

- `createWritable()` in current Safari, and whether zip import and export work in Firefox and Safari.
- Which hosts URL import can reach besides GitHub Pages. itch.io and Neocities are unverified.
- Re-encoding oversized images on import: offer, force or ignore?
- Content-addressed assets, which are easier to adopt before there are projects in the wild.
