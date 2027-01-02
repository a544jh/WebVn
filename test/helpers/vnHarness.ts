import * as CodeMirror from "codemirror"
import { expect } from "vitest"
import { VnPlayer } from "../../src/core/player"
import { ParserError } from "../../src/core/commands/Parser"
import { VnPlayerState } from "../../src/core/state"
import { YamlParser } from "../../src/yamlParser/YamlParser"
import { DomRenderer } from "../../src/domRenderer/DomRenderer"
import { TEST_MANIFEST } from "./testManifest"
import { seedState, VnManifest } from "../../src/core/manifest"
import { AssetPanel } from "../../src/editor/assetPanel"
import { AssetResolver, RelativePathResolver } from "../../src/assetLoaders/AssetResolver"
import { VnEditor } from "../../src/editor/editor"
import { LabelPanel } from "../../src/editor/labelPanel"
import { bootEditor, RefusedBoot } from "../../src/editorBoot"
import { ProjectLock } from "../../src/storage/projectLock"
import { ProjectStoring } from "../../src/storage/ProjectStoring"
import { deleteSaveData } from "../../src/core/save"

// Shared setup for the browser-backed suites: mounting a VN into a fresh DOM root, waiting for
// the render loop to come to rest, and reading what ended up on screen.

export const SCENE_WIDTH = 1280
export const SCENE_HEIGHT = 720

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Long enough for a render that should not happen to have happened. **For asserting an absence** -
// that nothing was written, that no row appeared - where there is by definition no condition to wait
// for. Waiting for something to *happen* is `waitFor` below.
export const settle = (): Promise<void> => sleep(50)

// Waits until a condition holds, rather than for a length of time.
//
// The picker's actions and the editor's rename are started from click handlers and adoption
// callbacks, so a test has no promise to await and used to guess with a fixed sleep. A guess is both
// slower than it needs to be - every one of them pays its full length on every run - and a flake
// waiting for a slow machine to be slower than the guess. This asks the question the test actually
// has: it returns as soon as the answer is yes, and fails saying what it was still waiting for.
// **The timeout is generous on purpose, and 4000 was not.** Unlike a sleep, this costs nothing until
// it fires: a condition that holds in 50ms returns in 50ms whatever the limit says. So the limit is
// only ever a bound on how long a *failure* takes to report, and setting it near the expected time
// buys nothing while turning a loaded machine into a red build. CI proved that within an hour of
// this being written - two rename tests timed out on a two-core runner running four browser suites
// at once, having passed every local run. It sits under vitest's own 15s test timeout so that the
// message names the condition rather than the test.
export const waitFor = async (
  what: string,
  holds: () => boolean | Promise<boolean>,
  timeoutMs = 10000
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await holds()) return
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${what}`)
    await sleep(10)
  }
}

export const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()))

// The #vn-div markup the standalone player ships (src/player.html). DomRenderer wires the action
// buttons up in its constructor, so they have to be in the root before it is built.
const VN_ACTIONS_HTML = `
<div id="vn-actions">
  <div role="button" class="vn-action vn-action-back"><i class="gg-back-button"></i>Back</div>
  <div role="button" class="vn-action vn-action-menu"><i class="gg-menu"></i>Menu</div>
  <div role="button" class="vn-action vn-action-auto">Auto<i class="gg-play-button"></i></div>
  <div role="button" class="vn-action vn-action-skip">
    Skip<span style="width: 20px; transform: translateX(14px)"><i class="gg-play-forwards"></i></span>
  </div>
</div>`

// Wiping the saves a suite owns, and **only** those. `localStorage` is origin-wide and the browser
// suites share one origin, so `localStorage.clear()` takes out the save data of whatever file is
// running beside this one - their `beforeEach` calls interleave milliseconds apart, which is the
// hazard test/helpers/opfs.ts already names for OPFS and which locks have their own version of.
// Measured as save assertions failing in a suite nothing was touching.
//
// Through `deleteSaveData` rather than a second spelling of `vn-save-<id>`: the key format is
// src/core/save.ts's, and a copy here is the copy that drifts.
export const clearSaves = (...ids: string[]): void => ids.forEach(deleteSaveData)

// A clean slate for one test: an empty document, no saves under the id a test that does not care
// uses, and a scene-sized root to mount into. Pass `actions` for the player's action bar, which only
// the tests that click Back/Menu/Auto/Skip need. A suite with ids of its own clears them itself.
export const createVnRoot = (options: { actions?: boolean } = {}): HTMLDivElement => {
  clearSaves(TEST_MANIFEST.id)
  document.body.innerHTML = ""
  const root = document.createElement("div")
  root.id = "vn-div"
  root.style.width = `${SCENE_WIDTH}px`
  root.style.height = `${SCENE_HEIGHT}px`
  if (options.actions) root.innerHTML = VN_ACTIONS_HTML
  document.body.appendChild(root)
  return root
}

// Resolves the next time a render pass finishes with the player stopped (i.e. waiting for input).
export const nextStop = (renderer: DomRenderer, player: VnPlayer): Promise<void> =>
  new Promise((resolve) => {
    const callback = () => {
      if (!player.state.stopAfterRender) return
      renderer.onFinishedCallbacks.splice(renderer.onFinishedCallbacks.indexOf(callback), 1)
      resolve()
    }
    renderer.onFinishedCallbacks.push(callback)
  })

// One click's worth of story: advance, and wait for the next stop. A render that throws never comes
// to rest, so a stop that arrives is also the proof that none did.
export const advanceVn = async (started: { player: VnPlayer; renderer: DomRenderer }): Promise<void> => {
  const stop = nextStop(started.renderer, started.player)
  started.renderer.advance()
  await stop
}

export interface MountedVn {
  player: VnPlayer
  renderer: DomRenderer
  firstStop: Promise<void>
}

// Boots a story the way the standalone player does: build the renderer, then hand it the story with
// loadStory, which plays it to its first stop. The stop is hooked up before that call rather than
// after, so nothing can be missed by a boot that finishes early.
export const mountVn = (root: HTMLDivElement, state: VnPlayerState): MountedVn => {
  const player = new VnPlayer(state)
  const renderer = new DomRenderer(root, player)
  const firstStop = nextStop(renderer, player)
  renderer.loadStory(state, true)
  return { player, renderer, firstStop }
}

export interface StartedVn extends MountedVn {
  root: HTMLDivElement
}

export interface StartedVnWithErrors extends StartedVn {
  errors: ParserError[]
}

// For a script whose errors are the point: an id the manifest does not declare is reported and its
// command neutralized, and a jump to a label that does not exist is reported and left, so such a story
// still mounts and still plays - in the second case, up to that jump.
export const startVnWithErrors = async (
  script: string,
  options: { actions?: boolean; manifest?: VnManifest } = {}
): Promise<StartedVnWithErrors> => {
  const root = createVnRoot(options)
  const [state, errors] = YamlParser.parseStory(script, options.manifest ?? TEST_MANIFEST)
  const mounted = mountVn(root, state)
  await mounted.firstStop
  return { root, errors, ...mounted }
}

// Parses a script and plays it up to its first stop - the whole boot the browser suites do. Pass a
// `manifest` when the script names assets or actors; TEST_MANIFEST declares none. A test's own
// script is expected to parse clean, undeclared ids included.
export const startVn = async (
  script: string,
  options: { actions?: boolean; manifest?: VnManifest } = {}
): Promise<StartedVn> => {
  const started = await startVnWithErrors(script, options)
  expect(started.errors).toEqual([])
  return started
}

// appendTextNodesToDiv assigns each character to `span.innerText`, and the innerText setter
// turns a "\n" into a <br>. textContent alone would silently drop multiline text nodes and
// freeform line breaks, so put them back.
export const boxText = (box: Element): string =>
  [...box.children].map((span) => (span.querySelector("br") === null ? span.textContent : "\n")).join("")

export const textBoxText = (root: HTMLDivElement): string | null => {
  const box = root.querySelector(".vn-adv-textbox")
  return box === null ? null : boxText(box)
}

export const nameTag = (root: HTMLDivElement): HTMLDivElement | null => root.querySelector(".vn-adv-nametag")

export const spriteElems = (root: HTMLDivElement): HTMLImageElement[] =>
  [...root.querySelectorAll("#vn-sprite-renderer img")] as HTMLImageElement[]

// Only the sprites the renderer still considers live - elements mid fade-out have their id deleted.
export const liveSprites = (root: HTMLDivElement): Record<string, HTMLImageElement> => {
  const result: Record<string, HTMLImageElement> = {}
  for (const elem of spriteElems(root)) {
    if (elem.dataset.vnSpriteId !== undefined) result[elem.dataset.vnSpriteId] = elem
  }
  return result
}

export const decisionItems = (root: HTMLDivElement): HTMLDivElement[] =>
  [...root.querySelectorAll("#vn-decision-renderer .vn-decision-item")] as HTMLDivElement[]

// Mounting the editor, which nothing did before - TODO item T's "nothing mounts VnEditor; every
// editor change is verified by hand". Player, renderer and editor over one document, seeded from
// the manifest text the test supplies, so a test declares only the actors and assets it needs.
export interface StartedEditor {
  root: HTMLDivElement
  editorRoot: HTMLDivElement
  // The asset panel's root, so a suite reads the column the way the session draws it.
  panelRoot: HTMLElement
  // The label panel's root, under it in the same column, for the same reason.
  labelPanelRoot: HTMLElement
  player: VnPlayer
  renderer: DomRenderer
  editor: VnEditor
  assetPanel: AssetPanel
  labelPanel: LabelPanel
}

// A root for the editor's own markup, beside the vn root createVnRoot mints.
const createEditorRoot = (): HTMLDivElement => {
  const editorRoot = document.createElement("div")
  document.body.appendChild(editorRoot)
  return editorRoot
}

// And one for the column, holding both panels. They carry the ids src/index.html gives them,
// because the rules that put them in the column are `#vn-asset-panel`'s and `#vn-label-panel`'s in
// chrome.css - the same reason createVnRoot names the stage `vn-div`.
//
// **Inside a `#vn-session-column`, which is the other half of the same argument.** Those rules are
// `flex: 1; min-height: 0` for one and `flex: none; height: 188px` for the other, and they mean
// nothing outside a flex column with a height - mounted straight onto `body` the panels were as
// tall as their content, so no suite could see whether a list scrolls or whether the panels stay
// the height of the scene. The column's own rule is what supplies the height, so no stage is needed
// here to get it.
const createPanelRoot = (): { assetPanelRoot: HTMLElement; labelPanelRoot: HTMLElement } => {
  const column = document.createElement("div")
  column.id = "vn-session-column"
  const assetPanelRoot = document.createElement("div")
  assetPanelRoot.id = "vn-asset-panel"
  const labelPanelRoot = document.createElement("div")
  labelPanelRoot.id = "vn-label-panel"
  column.append(assetPanelRoot, labelPanelRoot)
  document.body.appendChild(column)
  return { assetPanelRoot, labelPanelRoot }
}

// The resolver a store-less editor suite gets. The editor's own reads out of OPFS and the player's
// is relative to the page; a test page's URL is vitest's, under which a project-relative path
// resolves to nothing at all - so a declared file would always be missing and the *present* half of
// every assertion would be unreachable. This points at what vitest serves out of the repo root, so a
// test chooses which half it is exercising by naming a file test-assets/ has or has not got.
export const servedAssets = (): AssetResolver => ({
  resolve: (path: string) => Promise.resolve("/test-assets/" + path),
})

export const startEditor = async (
  manifestText: string,
  script: string,
  options: {
    resolver?: AssetResolver
    taken?: string[]
    written?: Map<string, Blob>
    removed?: string[]
    // A remove that is refused, the way OPFS refuses one on a file something still holds - for the
    // suites that check a failed write still leaves the panel agreeing with the folder.
    refuseRemove?: boolean
    // Runs inside a write, after the bytes land and before it resolves - the window in which an author
    // could change the manifest buffer while Add asset was copying a file.
    whileWriting?: () => void
    // Answers the panel's listings in place of the files present, told which listing this is (from 1)
    // and what is present now - for the suites about a listing that arrives late or out of order.
    list?: (call: number, present: ReadonlySet<string>) => Promise<Set<string>>
  } = {}
): Promise<StartedEditor> => {
  const root = createVnRoot()
  const editorRoot = createEditorRoot()
  const { assetPanelRoot: panelRoot, labelPanelRoot } = createPanelRoot()

  const [manifest, errors] = YamlParser.parseManifest(manifestText)
  expect(errors).toEqual([])
  if (manifest === null) throw new Error("the test's own manifest does not parse")
  // The id this editor is about to write saves under, which `createVnRoot` cannot know: it is the
  // suite's, not `TEST_MANIFEST`'s.
  clearSaves(manifest.id)

  const player = new VnPlayer(seedState(manifest))
  const resolver = options.resolver ?? new RelativePathResolver()
  const renderer = new DomRenderer(root, player, { resolver })
  const editor = new VnEditor(editorRoot, player, YamlParser, renderer, manifest)
  // A store-less editor's files: whatever a test handed in, and a write that records rather than
  // lands anywhere. A suite whose subject is the writing boots through the store instead.
  //
  // **The listing follows the writes**, because the panel reads it again after every job and draws
  // the files nothing declares out of it: a listing that stayed what the test handed in would show a
  // removed file still there and a written one not yet.
  const written = options.written ?? new Map<string, Blob>()
  const removed = options.removed ?? []
  const present = new Set(options.taken ?? [])
  let listings = 0
  const assetPanel = new AssetPanel(panelRoot, {
    player,
    editor,
    resolver,
    files: {
      list: () => {
        listings += 1
        return options.list?.(listings, present) ?? Promise.resolve(new Set(present))
      },
      write: (path, data) => {
        written.set(path, data)
        present.add(path)
        options.whileWriting?.()
        return Promise.resolve()
      },
      remove: (path) => {
        if (options.refuseRemove === true) return Promise.reject(new DOMException(path, "NoModificationAllowedError"))
        written.delete(path)
        removed.push(path)
        present.delete(path)
        return Promise.resolve()
      },
    },
  })

  const labelPanel = new LabelPanel(labelPanelRoot, { player, editor, renderer })

  const firstStop = nextStop(renderer, player)
  await editor.loadProject(manifestText, script)
  await firstStop
  return { root, editorRoot, panelRoot, labelPanelRoot, player, renderer, editor, assetPanel, labelPanel }
}

// The other way in: boot the editor out of the OPFS project store, which is what src/index.ts does.
// It calls the same `bootEditor` that ships rather than a copy of it, so what this exercises is the
// production boot sequence minus the element lookups and the refusal surface.
export interface StartedStoredEditor extends StartedEditor {
  kind: "booted"
  directory: string
  storing: ProjectStoring
  lock: ProjectLock
}

// A real tab releases its project lock by going away, and a test file is one tab for its whole run -
// so the previous boot's lock is released here rather than in every afterEach. A test that wants to
// watch a refusal takes the lock itself and asserts on `bootStoredEditor`.
let heldLock: ProjectLock | null = null

// **And the previous boot's storer, for the same reason and a second one.** Every suite calls this
// before `clearOpfsStore`, and `removeRecursive` over a tree with a write still open in it is
// refused with `NoModificationAllowedError` - so a test that ended on a blur (which flushes) could
// take down the *next* test's setup. Measured at roughly one run in twelve in
// `test/browser/ReplaceAsset.test.ts`, whose gate test types into the manifest and blurs, and whose
// next test is the first of a fresh `describe`. Note the flush is not about anything still *pending*
// - the blur already queued it - but about the write in flight: with an empty queue `flush()` hands
// back the chained promise, which is exactly the write that has to land before the tree can go.
let heldStorer: ProjectStoring | null = null

// Releases the lock the last store-backed boot took, which a real tab does by going away, once its
// writes have landed. A suite that takes the lock itself, to watch a boot be refused, has to call
// this first.
export const releaseStoredEditorLock = async (): Promise<void> => {
  const storer = heldStorer
  const lock = heldLock
  heldStorer = null
  heldLock = null
  if (storer !== null) await storer.flush()
  if (lock !== null) await lock.release()
}

export const startEditorFromStore = async (directory: string): Promise<StartedStoredEditor> => {
  const booted = await bootStoredEditor(directory)
  if (booted.kind === "refused") throw new Error("the editor refused to boot: " + booted.reason)
  return booted
}

// The same boot, handed back whichever way it went, for the tests that are about the refusal. The
// directory is named rather than chosen: since the picker became the front door, `bootEditor` is
// told which project to open and nothing in the boot path decides for it.
export const bootStoredEditor = async (directory: string): Promise<StartedStoredEditor | RefusedBoot> => {
  await releaseStoredEditorLock()

  const root = createVnRoot()
  const editorRoot = createEditorRoot()
  const { assetPanelRoot: panelRoot, labelPanelRoot } = createPanelRoot()

  const booted = await bootEditor(
    { vnDiv: root, vnEditorDiv: editorRoot, vnAssetPanelDiv: panelRoot, vnLabelPanelDiv: labelPanelRoot },
    directory
  )
  if (booted.kind === "refused") return booted
  heldLock = booted.lock
  heldStorer = booted.storing

  const firstStop = nextStop(booted.renderer, booted.player)
  await booted.openProject()
  await firstStop

  return {
    kind: "booted",
    root,
    editorRoot,
    panelRoot,
    labelPanelRoot,
    player: booted.player,
    renderer: booted.renderer,
    editor: booted.editor,
    assetPanel: booted.assetPanel,
    labelPanel: booted.labelPanel,
    directory: booted.directory,
    storing: booted.storing,
    lock: booted.lock,
  }
}

// What the store indicator currently says, read the way an author reads it.
export const storeStateOf = (editorRoot: HTMLDivElement): string | undefined =>
  (editorRoot.querySelector(".vn-editor-store-state") as HTMLSpanElement | null)?.dataset.vnStoreState

// What the gestures below actually need. Narrower than StartedEditor on purpose: a suite that wired
// its own boot - the picker's round trip does - holds the editor's root without holding the shape
// startEditor returns.
export interface EditorRoot {
  editorRoot: HTMLDivElement
}

// Typing one character, which is what arms the debounce. `setValue` would too, but this is the
// gesture the debounce exists for.
export const typeCharacter = (started: EditorRoot, text: string): void => {
  const doc = codeMirrorOf(started.editorRoot).getDoc()
  doc.replaceRange(text, { line: doc.lastLine(), ch: 0 })
}

export const editorTab = (editorRoot: HTMLDivElement, buffer: "script" | "manifest"): HTMLButtonElement =>
  editorRoot.querySelector(`.vn-editor-tab[data-vn-buffer="${buffer}"]`) as HTMLButtonElement

// CodeMirror 5 hangs its instance off its own wrapper element, which is how a test reaches a buffer
// without VnEditor growing a hook for it. The one place these suites touch CodeMirror: everything
// they assert on is player and renderer state, so they survive the CM6 migration that deletes the
// tab bar.
const codeMirrorOf = (editorRoot: HTMLDivElement): CodeMirror.Editor =>
  (editorRoot.querySelector(".CodeMirror") as unknown as { CodeMirror: CodeMirror.Editor }).CodeMirror

// Types into the manifest buffer, the way switching tabs and editing does.
export const typeManifest = (started: EditorRoot, text: string): void => {
  editorTab(started.editorRoot, "manifest").click()
  codeMirrorOf(started.editorRoot).getDoc().setValue(text)
}

// The same for the script buffer, which is the one the editor opens on.
export const typeScript = (started: EditorRoot, text: string): void => {
  editorTab(started.editorRoot, "script").click()
  codeMirrorOf(started.editorRoot).getDoc().setValue(text)
}

// Clicking a line's gutter, which is how an author moves the playhead. Fired through CodeMirror's
// own event bus rather than as a DOM click: the handler is registered with `cm.on`, and reaching it
// with a real click would mean placing one over a gutter column measured at runtime.
export const clickGutter = (started: EditorRoot, line: number): void => {
  const cm = codeMirrorOf(started.editorRoot)
  CodeMirror.signal(cm, "gutterClick", cm, line - 1) // codemirror lines are zero based
}

// Leaving the editor, which is what adopts a manifest.
export const blurEditor = async (started: EditorRoot): Promise<void> => {
  const cm = codeMirrorOf(started.editorRoot)
  cm.focus()
  cm.getInputField().blur()
  await settle()
}

// The lines the playhead's marker sits on in the script buffer, 1-based - read the way `markedLines`
// reads an error, off the line number CodeMirror draws beside the marker.
export const playheadLines = (editorRoot: HTMLDivElement): number[] =>
  [...editorRoot.querySelectorAll(".vn-marker-position")].map((marker) =>
    Number(
      marker.closest(".CodeMirror-gutter-wrapper")?.parentElement?.querySelector(".CodeMirror-linenumber")?.textContent
    )
  )

export const errorMarkers = (editorRoot: HTMLDivElement): Element[] => [
  ...editorRoot.querySelectorAll(".vn-marker-error"),
]

// The lines carrying an error marker in the buffer on screen, 1-based, with the marker's message
// and its colour - which is the only place an error's level is visible, since nothing but
// setErrorMarker reads one. CodeMirror puts a marker in a per-line wrapper rather than inside the
// gutter column, so the line is read off the line-number element sitting in the same wrapper.
export interface MarkedLine {
  line: number
  message: string
  color: string
}

export const markedLines = (editorRoot: HTMLDivElement): MarkedLine[] =>
  errorMarkers(editorRoot).map((marker) => {
    const wrapper = marker.closest(".CodeMirror-gutter-wrapper")?.parentElement
    const lineNumber = wrapper?.querySelector(".CodeMirror-linenumber")?.textContent
    return {
      line: Number(lineNumber),
      message: (marker as HTMLElement).title,
      // Computed, not the inline value: the colour is set from a CSS token, so reading the
      // specified value would report `var(--vn-editor-status-warning)` and a test asserting a
      // colour would be asserting a spelling. This asks what the marker actually renders.
      color: getComputedStyle(marker).backgroundColor,
    }
  })
