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

export const SCENE_WIDTH = 1280
export const SCENE_HEIGHT = 720

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// For asserting an absence, where there is no condition to wait for. Otherwise use waitFor.
export const settle = (): Promise<void> => sleep(50)

// The timeout only bounds how long a failure takes to report: generous, because CI is slow, but under
// vitest's own test timeout so that the message names the condition.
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

// The markup src/player.html ships, which DomRenderer's constructor wires up.
const VN_ACTIONS_HTML = `
<div id="vn-actions">
  <div role="button" class="vn-action vn-action-back"><i class="gg-back-button"></i>Back</div>
  <div role="button" class="vn-action vn-action-menu"><i class="gg-menu"></i>Menu</div>
  <div role="button" class="vn-action vn-action-auto">Auto<i class="gg-play-button"></i></div>
  <div role="button" class="vn-action vn-action-skip">
    Skip<span style="width: 20px; transform: translateX(14px)"><i class="gg-play-forwards"></i></span>
  </div>
</div>`

// Not localStorage.clear(): it is origin-wide, and would delete the saves of the suites running in parallel.
export const clearSaves = (...ids: string[]): void => ids.forEach(deleteSaveData)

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

// Call it before the step that causes the stop: one that has already happened is not reported.
export const nextStop = (renderer: DomRenderer, player: VnPlayer): Promise<void> =>
  new Promise((resolve) => {
    const callback = () => {
      if (!player.state.stopAfterRender) return
      renderer.onFinishedCallbacks.splice(renderer.onFinishedCallbacks.indexOf(callback), 1)
      resolve()
    }
    renderer.onFinishedCallbacks.push(callback)
  })

// An advance while a line is still typing only finishes that line, so each one waits for its stop.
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

// A script that plays audio needs HTMLMediaElement.prototype.play stubbed: Chromium may reject it without a
// user gesture, AudioRenderer does not catch that, and an unhandled rejection fails the run.
export const startVn = async (
  script: string,
  options: { actions?: boolean; manifest?: VnManifest } = {}
): Promise<StartedVn> => {
  const started = await startVnWithErrors(script, options)
  expect(started.errors).toEqual([])
  return started
}

// Setting innerText turns "\n" into a <br>, which textContent alone would drop.
export const boxText = (box: Element): string =>
  [...box.children].map((span) => (span.querySelector("br") === null ? span.textContent : "\n")).join("")

export const textBoxText = (root: HTMLDivElement): string | null => {
  const box = root.querySelector(".vn-adv-textbox")
  return box === null ? null : boxText(box)
}

export const nameTag = (root: HTMLDivElement): HTMLDivElement | null => root.querySelector(".vn-adv-nametag")

export const spriteElems = (root: HTMLDivElement): HTMLImageElement[] =>
  [...root.querySelectorAll("#vn-sprite-renderer img")] as HTMLImageElement[]

// Elements mid fade-out have had their id deleted.
export const liveSprites = (root: HTMLDivElement): Record<string, HTMLImageElement> => {
  const result: Record<string, HTMLImageElement> = {}
  for (const elem of spriteElems(root)) {
    if (elem.dataset.vnSpriteId !== undefined) result[elem.dataset.vnSpriteId] = elem
  }
  return result
}

export const decisionItems = (root: HTMLDivElement): HTMLDivElement[] =>
  [...root.querySelectorAll("#vn-decision-renderer .vn-decision-item")] as HTMLDivElement[]

export interface StartedEditor {
  root: HTMLDivElement
  editorRoot: HTMLDivElement
  panelRoot: HTMLElement
  labelPanelRoot: HTMLElement
  player: VnPlayer
  renderer: DomRenderer
  editor: VnEditor
  assetPanel: AssetPanel
  labelPanel: LabelPanel
}

const createEditorRoot = (): HTMLDivElement => {
  const editorRoot = document.createElement("div")
  document.body.appendChild(editorRoot)
  return editorRoot
}

// chrome.css styles these ids, and only the column's height makes a long list scroll.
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

// A test picks present or missing by naming a file test-assets/ has or has not got.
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
    refuseRemove?: boolean
    whileWriting?: () => void
    // Answers the panel's listings. `call` counts from 1.
    list?: (call: number, present: ReadonlySet<string>) => Promise<Set<string>>
  } = {}
): Promise<StartedEditor> => {
  const root = createVnRoot()
  const editorRoot = createEditorRoot()
  const { assetPanelRoot: panelRoot, labelPanelRoot } = createPanelRoot()

  const [manifest, errors] = YamlParser.parseManifest(manifestText)
  expect(errors).toEqual([])
  if (manifest === null) throw new Error("the test's own manifest does not parse")
  clearSaves(manifest.id)

  const player = new VnPlayer(seedState(manifest))
  const resolver = options.resolver ?? new RelativePathResolver()
  const renderer = new DomRenderer(root, player, { resolver })
  const editor = new VnEditor(editorRoot, player, YamlParser, renderer, manifest)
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

export interface StartedStoredEditor extends StartedEditor {
  kind: "booted"
  directory: string
  storing: ProjectStoring
  lock: ProjectLock
}

// A test file is one tab for its whole run, so each boot first releases the previous one's lock and lands its
// writes: OPFS refuses to remove a tree with a write still open in it.
let heldLock: ProjectLock | null = null

let heldStorer: ProjectStoring | null = null

// A suite that takes the lock itself, to watch a boot be refused, calls this first.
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

export const storeStateOf = (editorRoot: HTMLDivElement): string | undefined =>
  (editorRoot.querySelector(".vn-editor-store-state") as HTMLSpanElement | null)?.dataset.vnStoreState

export interface EditorRoot {
  editorRoot: HTMLDivElement
}

export const typeCharacter = (started: EditorRoot, text: string): void => {
  const doc = codeMirrorOf(started.editorRoot).getDoc()
  doc.replaceRange(text, { line: doc.lastLine(), ch: 0 })
}

export const editorTab = (editorRoot: HTMLDivElement, buffer: "script" | "manifest"): HTMLButtonElement =>
  editorRoot.querySelector(`.vn-editor-tab[data-vn-buffer="${buffer}"]`) as HTMLButtonElement

// CodeMirror 5 hangs its instance off its own wrapper element.
const codeMirrorOf = (editorRoot: HTMLDivElement): CodeMirror.Editor =>
  (editorRoot.querySelector(".CodeMirror") as unknown as { CodeMirror: CodeMirror.Editor }).CodeMirror

export const typeManifest = (started: EditorRoot, text: string): void => {
  editorTab(started.editorRoot, "manifest").click()
  codeMirrorOf(started.editorRoot).getDoc().setValue(text)
}

export const typeScript = (started: EditorRoot, text: string): void => {
  editorTab(started.editorRoot, "script").click()
  codeMirrorOf(started.editorRoot).getDoc().setValue(text)
}

export const clickGutter = (started: EditorRoot, line: number): void => {
  const cm = codeMirrorOf(started.editorRoot)
  CodeMirror.signal(cm, "gutterClick", cm, line - 1)
}

export const blurEditor = async (started: EditorRoot): Promise<void> => {
  const cm = codeMirrorOf(started.editorRoot)
  cm.focus()
  cm.getInputField().blur()
  await settle()
}

export const playheadLines = (editorRoot: HTMLDivElement): number[] =>
  [...editorRoot.querySelectorAll(".vn-marker-position")].map((marker) =>
    Number(
      marker.closest(".CodeMirror-gutter-wrapper")?.parentElement?.querySelector(".CodeMirror-linenumber")?.textContent
    )
  )

export const errorMarkers = (editorRoot: HTMLDivElement): Element[] => [
  ...editorRoot.querySelectorAll(".vn-marker-error"),
]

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
      // Computed, because the inline value is a CSS token.
      color: getComputedStyle(marker).backgroundColor,
    }
  })
