import * as CodeMirror from "codemirror"
import "codemirror/mode/yaml/yaml"
import { codeMirror } from "./codeMirror"
import { ErrorLevel, ParserError, SourceLocation, VnParser } from "../core/commands/Parser"
import { stringify } from "yaml"
import { declarationLocations } from "../yamlParser/parseManifest"
import { declareAsset, ManifestEdit, undeclareAsset } from "../yamlParser/manifestEdit"
import { AssetDeclaration, DeclaredAsset, VnManifest } from "../core/manifest"
import { VnPlayer } from "../core/player"
import { UnreachableCommandError, VnPlayerState } from "../core/state"
import { Renderer } from "../Renderer"
import "../chrome/chrome.css"
import "./editor.css"

// "replay" plays the story from the top to the line. "direct" applies only that line's command to
// whatever is on screen.
export type JumpMode = "replay" | "direct"

type BufferName = "script" | "manifest"

const BUFFER_LABELS: Record<BufferName, string> = {
  manifest: "manifest.yaml",
  script: "script.yaml",
}

const INITIAL_BUFFER: BufferName = "script"

const LOOP_MESSAGE = "This jump goes round a loop with nothing to stop on, so the story cannot continue"
const unreachableMessage = ({ reason, missingLabel }: UnreachableCommandError): string => {
  const why = {
    loop: "the story goes round a loop on the way",
    label: `on the way the story jumps to "${missingLabel}", a label it does not have`,
    short: "this playthrough does not pass it",
  }[reason]
  return `A replay never reaches this line: ${why}. A direct jump still goes here`
}

// Repeated in src/storage/ProjectStoring.ts so that neither module imports the other. editorBoot.ts
// assigns one to the other, so they cannot drift without a compile error.
export type StoreState = "stored" | "unstored" | "failed"

const STORE_LABELS: Record<StoreState, string> = {
  stored: "stored",
  unstored: "unstored",
  failed: "could not store",
}

const STORE_TITLES: Record<StoreState, string> = {
  stored: "Everything you have typed is in this browser's project store",
  unstored: "There are changes not yet written to this browser's project store",
  failed: "The last write to this browser's project store failed - see the console",
}

function betterTab(cm: CodeMirror.Editor) {
  if (cm.somethingSelected()) {
    cm.indentSelection("add")
  } else {
    cm.replaceSelection(
      cm.getOption("indentWithTabs") ? "\t" : Array((cm.getOption("indentUnit") || 0) + 1).join(" "),
      "end"
    )
  }
}

export class VnEditor {
  private vnEditor: CodeMirror.Editor

  private player: VnPlayer
  private parser: VnParser
  private renderer: Renderer

  private manifest: VnManifest
  private jumpMode: JumpMode = "replay"
  private playheadPending = false

  private scriptDoc: CodeMirror.Doc
  private manifestDoc: CodeMirror.Doc
  private activeBuffer: BufferName = INITIAL_BUFFER
  private tabs: Record<BufferName, HTMLButtonElement>

  private manifestParsed = true

  private markedLevel: Record<BufferName, ErrorLevel | null> = { script: null, manifest: null }

  // Adoptions can overlap across the asset load, and only the latest may reach the player.
  private adoptGeneration = 0

  public onManifestStateChangeCallbacks: Array<() => void> = []

  public onManifestAdoptedCallbacks: Array<(manifest: VnManifest) => void> = []

  // After a load, every adoption attempt (failed ones too) and every asset reload, once the player holds
  // the declarations the manifest settled on.
  public onManifestSettledCallbacks: Array<() => void> = []

  // `typed` is false for a write this class makes itself. The host must store those at once rather than
  // debounce them: no keystroke follows, and the asset file that goes with one is not debounced either.
  public onBufferChangeCallbacks: Array<(buffer: BufferName, text: string, typed: boolean) => void> = []

  public onJumpRefusalCallbacks: Array<(refusal: string | null) => void> = []

  private storeStateElem: HTMLSpanElement

  // Kept so that the gutter can be rebuilt: a marker can only be taken off by clearing the whole gutter.
  private manifestProblems: ParserError[] = []

  private scriptProblems: ParserError[] = []
  private loopProblem: ParserError | null = null
  private refusal: ParserError | null = null

  private missingAssets: DeclaredAsset[] = []

  // `setValue` fires `change` synchronously, so this stops a programmatic write from counting as typing.
  private loadingBuffer = false

  constructor(root: HTMLDivElement, player: VnPlayer, parser: VnParser, renderer: Renderer, manifest: VnManifest) {
    this.player = player
    this.parser = parser
    this.renderer = renderer
    this.manifest = manifest

    this.renderer.onLoopCallbacks.push((jumpIndex) => {
      this.drawPlayhead()
      if (jumpIndex === null) return
      const location = this.player.state.commands[jumpIndex]?.getSourceLocation()
      if (location === undefined) return
      this.loopProblem = new ParserError(LOOP_MESSAGE, location, ErrorLevel.ERROR)
      this.markErrors("script", [this.loopProblem])
    })

    // The playhead is drawn once per task rather than once per render. A looping story renders thousands
    // of frames before the loop guard fires, and two CodeMirror operations for each froze the editor.
    this.renderer.onRenderCallbacks.push(() => this.playheadMoved())
    this.renderer.onFinishedCallbacks.push(() => {
      if (this.player.state.stopAfterRender) this.drawPlayhead()
    })

    const [tabBar, tabs, storeStateElem] = makeTabBar((buffer) => this.showBuffer(buffer))
    this.tabs = tabs
    this.storeStateElem = storeStateElem
    this.setStoreState("stored")
    root.appendChild(tabBar)

    this.vnEditor = codeMirror(root, {
      lineNumbers: true,
      gutters: ["CodeMirror-linenumbers", "vn-position-gutter", "vn-error-gutter"],
      indentWithTabs: false,
      indentUnit: 2,
      extraKeys: { Tab: betterTab },
    })

    this.scriptDoc = codeMirror.Doc("", "yaml")
    this.manifestDoc = codeMirror.Doc("", "yaml")
    this.vnEditor.swapDoc(this.docFor(INITIAL_BUFFER))

    this.vnEditor.on("gutterClick", (instance, line) => {
      if (this.activeBuffer !== "script") return
      line = line + 1
      this.goToLine(line, true)
    })
    this.vnEditor.on("blur", () => {
      if (this.activeBuffer === "manifest") {
        void this.adoptManifest()
        return
      }
      const location = getCurrentLocation(this.player)
      if (location !== null) this.goToLine(location.startLine, false)
    })
    this.vnEditor.on("change", (instance) => {
      if (this.loadingBuffer) return
      const doc = instance.getDoc()
      const buffer: BufferName = doc === this.manifestDoc ? "manifest" : "script"
      this.onBufferChangeCallbacks.forEach((cb) => cb(buffer, doc.getValue(), true))
    })
    this.vnEditor.on("scrollCursorIntoView", (instance, event) => {
      // Stops CodeMirror from scrolling the whole page to the cursor. The editor itself still scrolls.
      event.preventDefault()
    })
  }

  private parseDocument(): VnPlayerState {
    const [state, errors] = this.parser.parseStory(this.scriptDoc.getValue(), this.manifest)
    this.scriptProblems = errors
    this.loopProblem = null
    this.setRefusal(null)
    this.markScript()

    this.scriptDoc.markClean()
    return state
  }

  // The store may hold a manifest that does not parse, so it is parsed here as well as by the caller:
  // otherwise the gutter, the tab and the export gate would call it valid until the first adoption.
  public async loadProject(manifestText: string, script: string): Promise<void> {
    this.setBuffer(this.manifestDoc, manifestText)
    this.manifestDoc.markClean()

    const [manifest, errors] = this.parser.parseManifest(manifestText)
    this.clearMarkers("manifest")
    this.manifestProblems = errors
    this.markErrors("manifest", errors)
    this.setManifestParsed(manifest !== null)

    await this.loadScript(script)
  }

  public async loadScript(script: string): Promise<void> {
    this.setBuffer(this.scriptDoc, script)
    const state = this.parseDocument()

    const failed = await this.renderer.loadAssets(state)
    this.reportMissingFiles(state, failed)

    this.renderer.loadStory(state, false)

    this.settled()
  }

  // Run on blur, which fires for much more than a finished edit, so a clean buffer is not adopted. The
  // script is reparsed even when it is clean, because a new manifest changes what its ids mean.
  private async adoptManifest(): Promise<void> {
    if (this.manifestDoc.isClean()) return
    const generation = ++this.adoptGeneration

    const [manifest, errors] = this.parser.parseManifest(this.manifestDoc.getValue())
    this.clearMarkers("manifest")
    this.manifestProblems = errors
    this.markErrors("manifest", errors)

    if (manifest === null) {
      // Left dirty, so that the next blur tries again.
      this.setManifestParsed(false)
      this.settled()
      return
    }
    this.manifestDoc.markClean()
    this.manifest = manifest
    // Before the await: a superseded adoption returns early and would leave Export disabled for good.
    this.setManifestParsed(true)

    const state = this.parseDocument()
    // The assets before the story, because the sub-renderers throw on one that was never preloaded.
    const failed = await this.renderer.loadAssets(state)
    if (generation !== this.adoptGeneration) return

    this.reportMissingFiles(state, failed)

    this.player.reloadStory(state)
    this.renderer.render(false)

    this.settled()

    // Last, because the host may answer a changed id with a rename, which closes this session.
    this.onManifestAdoptedCallbacks.forEach((cb) => cb(manifest))
  }

  public async reloadAssets(options: { rebuild?: boolean } = {}): Promise<void> {
    const state = this.player.state
    const failed = await this.renderer.loadAssets(state, options)
    this.clearMarkers("manifest")
    this.markErrors("manifest", this.manifestProblems)
    this.reportMissingFiles(state, failed)
    this.renderer.render(false)
    this.settled()
  }

  private settled(): void {
    this.onManifestSettledCallbacks.forEach((cb) => cb())
  }

  public getMissingAssets(): DeclaredAsset[] {
    return this.missingAssets
  }

  public declareAsset(declaration: AssetDeclaration): Promise<string | null> {
    return this.editManifest(declareAsset(this.manifestDoc.getValue(), declaration))
  }

  public canDeclareAsset(declaration: AssetDeclaration): string | null {
    const edit = declareAsset(this.manifestDoc.getValue(), declaration)
    return edit.kind === "refused" ? edit.problem : null
  }

  public undeclareAsset(manifestKey: (string | number)[]): Promise<string | null> {
    return this.editManifest(undeclareAsset(this.manifestDoc.getValue(), manifestKey))
  }

  private async editManifest(edit: ManifestEdit): Promise<string | null> {
    if (edit.kind === "refused") return edit.problem
    this.changeBuffer("manifest", edit.text)
    await this.adoptManifest()
    return null
  }

  public async revertManifestId(id: string): Promise<void> {
    const text = this.manifestDoc.getValue()
    const [location] = declarationLocations(text, [["id"]])
    const lines = text.split("\n")

    // A flow-style manifest has every key on one line, and replacing that line would destroy the rest.
    const first = lines[location.startLine - 1] ?? ""
    if (!/^\s*(id|"id"|'id')\s*:/.test(first)) {
      console.warn("Could not revert id: - manifest.yaml does not declare it on a line of its own")
      return
    }
    lines.splice(location.startLine - 1, location.endLine - location.startLine + 1, stringify({ id }).trimEnd())

    this.changeBuffer("manifest", lines.join("\n"))
    await this.adoptManifest()
  }

  private setBuffer(doc: CodeMirror.Doc, text: string): void {
    this.loadingBuffer = true
    doc.setValue(text)
    this.loadingBuffer = false
  }

  // A write of this class's own that the store has to hear about. The callbacks are called directly
  // because CM5's editor fires no `change` for a Doc that is swapped out, and a listener on the Doc
  // itself fires too late for `loadingBuffer` to tell a boot's own read from typing.
  private changeBuffer(buffer: BufferName, text: string): void {
    this.setBuffer(this.docFor(buffer), text)
    this.onBufferChangeCallbacks.forEach((cb) => cb(buffer, text, false))
  }

  public setStoreState(state: StoreState): void {
    this.storeStateElem.textContent = STORE_LABELS[state]
    this.storeStateElem.title = STORE_TITLES[state]
    this.storeStateElem.dataset.vnStoreState = state
  }

  public getScript(): string {
    return this.scriptDoc.getValue()
  }

  public getManifestText(): string {
    return this.manifestDoc.getValue()
  }

  public isManifestValid(): boolean {
    return this.manifestParsed
  }

  public setJumpMode(mode: JumpMode): void {
    this.jumpMode = mode
  }

  private docFor(buffer: BufferName): CodeMirror.Doc {
    return buffer === "script" ? this.scriptDoc : this.manifestDoc
  }

  private showBuffer(buffer: BufferName): void {
    if (this.activeBuffer === buffer) return
    this.activeBuffer = buffer
    this.vnEditor.swapDoc(this.docFor(buffer))
    for (const name of Object.keys(this.tabs) as BufferName[]) {
      this.tabs[name].classList.toggle("vn-editor-tab-active", name === buffer)
    }
    this.vnEditor.focus()
  }

  // A warning, and the manifest is adopted anyway: assets are normally declared before they are drawn.
  private reportMissingFiles(state: VnPlayerState, failed: DeclaredAsset[]): void {
    this.missingAssets = failed
    const locations = declarationLocations(
      this.manifestDoc.getValue(),
      failed.map((asset) => asset.manifestKey)
    )
    const errors = failed.map(
      (asset, i) => new ParserError(`Could not load ${asset.path}`, locations[i], ErrorLevel.WARNING)
    )
    errors.forEach((error) => console.warn(error.message))
    this.markErrors("manifest", errors)
  }

  private clearMarkers(buffer: BufferName): void {
    this.docFor(buffer).clearGutter("vn-error-gutter")
    this.markedLevel[buffer] = null
    this.refreshTab(buffer)
  }

  private markErrors(buffer: BufferName, errors: ParserError[]): void {
    const doc = this.docFor(buffer)
    for (const error of errors) {
      this.setErrorMarker(doc, error)
      const worst = this.markedLevel[buffer]
      if (worst === null || error.level > worst) this.markedLevel[buffer] = error.level
    }
    this.refreshTab(buffer)
  }

  private refreshTab(buffer: BufferName): void {
    const level = this.markedLevel[buffer]
    this.tabs[buffer].classList.toggle("vn-editor-tab-error", level === ErrorLevel.ERROR)
    this.tabs[buffer].classList.toggle("vn-editor-tab-warning", level === ErrorLevel.WARNING)
  }

  private setManifestParsed(parsed: boolean): void {
    this.manifestParsed = parsed
    this.onManifestStateChangeCallbacks.forEach((cb) => cb())
  }

  public goToLabel(name: string): void {
    const reloaded = this.reloadIfDirty()
    const index = this.player.state.labels[name]
    this.goToCommand(index === undefined ? null : index, reloaded, true)
  }

  private goToLine(line: number, asked: boolean) {
    const reloaded = this.reloadIfDirty()
    const index = this.player.state.commands.findIndex((cmd) => {
      const location = cmd.getSourceLocation()
      return line >= location.startLine && line <= location.endLine
    })
    this.goToCommand(index === -1 ? null : index, reloaded, asked)
  }

  private reloadIfDirty(): boolean {
    if (this.scriptDoc.isClean()) return false
    this.player.reloadStory(this.parseDocument())
    return true
  }

  private goToCommand(commandIndex: number | null, reloaded: boolean, asked: boolean): void {
    if (commandIndex === null) {
      // The reload alone may have moved the player, so what is on screen can be out of date.
      if (reloaded) this.renderer.render(false)
      return
    }
    // One past the line's command, because the playhead is the command before `commandIndex`.
    if (this.jumpMode === "replay") {
      try {
        this.player.goToCommandByReplay(commandIndex + 1)
      } catch (e) {
        if (!(e instanceof UnreachableCommandError)) throw e
        if (asked) {
          const location = this.player.state.commands[commandIndex].getSourceLocation()
          this.setRefusal(new ParserError(unreachableMessage(e), location, ErrorLevel.WARNING))
        }
        if (reloaded) this.renderer.render(false)
        return
      }
    } else {
      this.player.goToCommandDirect(commandIndex + 1)
    }
    // Not for a blur, which would take the message away before it was read.
    if (asked) this.setRefusal(null)
    this.renderer.render(false)
  }

  private setRefusal(refusal: ParserError | null): void {
    if (refusal === null && this.refusal === null) return
    this.refusal = refusal
    this.markScript()
    this.onJumpRefusalCallbacks.forEach((cb) => cb(refusal === null ? null : refusal.message))
  }

  // Worst last: a line has one gutter slot, and the last marker set wins.
  private markScript(): void {
    this.clearMarkers("script")
    const problems = [...this.scriptProblems]
    if (this.refusal !== null) problems.push(this.refusal)
    if (this.loopProblem !== null) problems.push(this.loopProblem)
    this.markErrors(
      "script",
      problems.sort((a, b) => a.level - b.level)
    )
  }

  private playheadMoved(): void {
    if (this.playheadPending) return
    this.playheadPending = true
    setTimeout(() => this.drawPlayhead(), 0)
  }

  private drawPlayhead(): void {
    if (!this.playheadPending) return
    this.playheadPending = false
    this.setPositionMarker()
    const location = getCurrentLocation(this.player)
    if (location === null) return
    // The script's Doc by name, because the manifest may be the buffer on screen.
    this.scriptDoc.setCursor({ line: location.startLine - 1, ch: 0 })
  }

  private setPositionMarker() {
    this.scriptDoc.clearGutter("vn-position-gutter")
    const location = getCurrentLocation(this.player)
    if (location === null) return
    for (let line = location.startLine; line <= location.endLine; line++) {
      this.scriptDoc.setGutterMarker(
        line - 1,
        "vn-position-gutter",
        this.makeMarker("vn-marker-position", "var(--vn-editor-marker-position)")
      )
    }
  }

  private setErrorMarker(doc: CodeMirror.Doc, error: ParserError) {
    const color =
      error.level === ErrorLevel.WARNING ? "var(--vn-editor-status-warning)" : "var(--vn-editor-status-error)"
    for (let line = error.location.startLine; line <= error.location.endLine; line++) {
      doc.setGutterMarker(line - 1, "vn-error-gutter", this.makeMarker("vn-marker-error", color, error.message))
    }
  }

  private makeMarker(kind: string, color: string, title?: string): HTMLDivElement {
    const lineNumber = this.vnEditor.getWrapperElement().querySelector(".CodeMirror-linenumber")
    const div = document.createElement("div")
    div.classList.add(kind)
    div.style.background = color
    div.style.width = "100%"
    div.style.height = lineNumber?.clientHeight + "px"
    if (title) div.title = title
    return div
  }
}

function makeTabBar(
  onSelect: (buffer: BufferName) => void
): [HTMLDivElement, Record<BufferName, HTMLButtonElement>, HTMLSpanElement] {
  const bar = document.createElement("div")
  bar.classList.add("vn-editor-tabs")
  const tabs = {} as Record<BufferName, HTMLButtonElement>
  for (const name of Object.keys(BUFFER_LABELS) as BufferName[]) {
    const tab = document.createElement("button")
    tab.type = "button"
    tab.classList.add("vn-editor-tab")
    if (name === INITIAL_BUFFER) tab.classList.add("vn-editor-tab-active")
    tab.textContent = BUFFER_LABELS[name]
    tab.dataset.vnBuffer = name
    tab.addEventListener("click", () => onSelect(name))
    bar.appendChild(tab)
    tabs[name] = tab
  }

  const storeState = document.createElement("span")
  storeState.classList.add("vn-editor-store-state")
  bar.appendChild(storeState)

  return [bar, tabs, storeState]
}

function getCurrentLocation(player: VnPlayer): SourceLocation | null {
  if (player.state.commandIndex === 0) return null
  return player.state.commands[player.state.commandIndex - 1].getSourceLocation()
}
