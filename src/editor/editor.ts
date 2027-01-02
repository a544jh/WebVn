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
// The editor is one thing wearing the chrome and the picker is another, so each names the shared
// vocabulary itself rather than relying on the other having been evaluated first. That incidental
// dependency is exactly what moving the tokens out of editor.css closed.
import "../chrome/chrome.css"
import "./editor.css"

// How clicking a line in the editor gets the player there. "replay" plays the story from the top,
// following jumps and answering decisions from the recorded ones, so the scene is built and the
// path stays honest. "direct" teleports and applies that one command onto whatever is on screen.
export type JumpMode = "replay" | "direct"

// The two documents a project is written in. One CodeMirror instance holds a `Doc` per buffer and
// swaps between them, which is CodeMirror 5's own multi-buffer model and the 5.x spelling of the
// `EditorState`-per-file shape design-docs/EDITOR.md migrates to - so this is ported at the CM6
// migration rather than deleted. design-docs/SCRIPT_INCLUDES.md wants the same mechanism for N
// script files; two hardcoded tabs is the two-buffer subset of it, kept deliberately crude so that
// turning them into a file switcher is not a fight.
type BufferName = "script" | "manifest"

// Left to right, which is also the order a project is read in: what it declares, then what it says.
const BUFFER_LABELS: Record<BufferName, string> = {
  manifest: "manifest.yaml",
  script: "script.yaml",
}

// The buffer the editor opens on. Not the leftmost tab: writing the story is the work, and the
// manifest is what you go to when the story needs something it does not have yet.
const INITIAL_BUFFER: BufferName = "script"

// The two things the gutter says about a loop, and the refused replay jump that follows from one.
// The first is marked on the jump when the stage shows its Story error; the second on a line a
// replay jump was refused. Direct mode does not replay, so it still goes there - which is why every
// wording ends by saying so.
const LOOP_MESSAGE = "This jump goes round a loop with nothing to stop on, so the story cannot continue"
// Three wordings for a refused replay jump, because the three reasons are different facts even though
// a direct jump gets there whichever it is: the story goes round a loop on the way, it jumps to a label
// it does not have - named, because the line that jumps is not the line this is marked on - or the
// playthrough does not pass the line, because the recorded decisions run out before it or the story
// jumps over it.
const unreachableMessage = ({ reason, missingLabel }: UnreachableCommandError): string => {
  const why = {
    loop: "the story goes round a loop on the way",
    label: `on the way the story jumps to "${missingLabel}", a label it does not have`,
    short: "this playthrough does not pass it",
  }[reason]
  return `A replay never reaches this line: ${why}. A direct jump still goes here`
}

// Whether the author's project is in the store. Per project rather than per buffer: both buffers go
// to one store, and an author thinks "is my project stored", not "is my manifest stored".
//
// Three states, not four. There is no transient "storing..." - a local OPFS write is milliseconds
// and it would only flicker - and no "storing is unavailable", because a browser that cannot store
// gets no editor at all rather than one that quietly keeps nothing. `failed` earns its place
// because quota exhaustion is a real outcome and silently staying dirty forever is the worst
// version of it.
//
// The same three values are what src/storage/ProjectStoring.ts reports, and the `BufferName` above
// is duplicated there as `StoredBuffer`. Five words, spelled twice, deliberately - though not for
// the reason an earlier version of this comment gave, which ruled out a door nobody proposed.
//
// The two modules must not import *each other*: that pulls OPFS into src/editor/ or CodeMirror into
// src/storage/. A third module holding nothing but these two aliases would avoid that, since there
// would be nothing in it to pull. It is not worth it here - a file with no natural home (src/types/
// is for lib.dom augmentations) plus an `import type` idiom this repo uses nowhere, to save five
// words - but it is the honest alternative, not an impossible one.
//
// What makes the duplication safe is that neither side can drift in silence. The wiring in
// src/editorBoot.ts assigns one side to the other, so widening or narrowing either union on one side
// alone is a compile error there. Verified by doing it, not assumed.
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

// https://github.com/codemirror/CodeMirror/issues/988#issuecomment-14921785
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

  // The last manifest that parsed, which is what the preview is built from. Mutable, unlike before:
  // adopting is what changes it, and a manifest that fails to parse leaves it alone - see
  // docs/adr/0002-a-bad-manifest-is-fatal-a-bad-script-is-not.md.
  private manifest: VnManifest
  private jumpMode: JumpMode = "replay"
  // Whether a render has moved the playhead since its marker and cursor were last drawn.
  private playheadPending = false

  private scriptDoc: CodeMirror.Doc
  private manifestDoc: CodeMirror.Doc
  private activeBuffer: BufferName = INITIAL_BUFFER
  private tabs: Record<BufferName, HTMLButtonElement>

  // Whether the manifest buffer last parsed. Gates Export, because a payload whose manifest does not
  // parse is one the player refuses. What a tab shows is not read from here - see refreshTab.
  private manifestParsed = true

  // The worst level marked in each buffer, which is what its tab wears. Kept beside the markers
  // because CodeMirror offers no way to ask a gutter what is in it.
  private markedLevel: Record<BufferName, ErrorLevel | null> = { script: null, manifest: null }

  // Adopting is asynchronous - the asset load sits between parsing and reloading - so two blurs in
  // quick succession can resolve out of order and let an older manifest win. Same hazard and same
  // answer as DomRenderer.renderGeneration.
  private adoptGeneration = 0

  // Fires after every adoption attempt, so a host page can follow `isManifestValid`.
  public onManifestStateChangeCallbacks: Array<() => void> = []

  // Fires when a manifest is actually adopted - parsed, taken as the one the project runs under, and
  // the script reparsed against it. Separate from the callback above, which fires on every attempt
  // including the failures.
  //
  // It exists so that a host can notice the *id* changing: the directory a project is filed under has
  // to follow the identity its manifest declares, and this class does not know what directory that
  // is. Storage stays out of src/editor/, so this reports and something else acts.
  public onManifestAdoptedCallbacks: Array<(manifest: VnManifest) => void> = []

  // Fires once this editor has finished deciding what the project is described by: a boot, every
  // adoption attempt - **the failures included**, because a manifest that did not parse is one that
  // was not adopted, so what a reader is shown afterwards describes a *different* manifest and has
  // to say so - and an asset reload.
  //
  // It exists so the asset panel has one redraw signal rather than three. Separate from
  // `onManifestStateChangeCallbacks`, which fires mid-adoption the moment the buffer's parse is
  // settled: the two chrome buttons gated on that want the answer as early as possible, and
  // anything reading *declarations* then would read the ones the adoption has not swapped in yet.
  public onManifestSettledCallbacks: Array<() => void> = []

  // Fires on every edit, with the buffer that changed, its whole text, and whether the author typed
  // it. What a host page does with it is its own business - storing lives outside src/editor/, the
  // same division as the fullscreen and export-URL buttons.
  //
  // **`typed` is there because a host that coalesces has to know what it is coalescing.** The two
  // writes this class makes itself (`changeBuffer` below) are whole edits the moment they happen -
  // there is no next keystroke to wait for, and each is one half of a pair whose other half is
  // already on disk - so a debounce over them is two seconds of a project in a state its author
  // never asked for. Nothing else distinguishes them: the text is the same shape either way.
  public onBufferChangeCallbacks: Array<(buffer: BufferName, text: string, typed: boolean) => void> = []

  // A replay jump the path cannot reach, in the wording the reason earns. The gutter marker and the
  // orange tab say the same thing, but quietly - against the script line, while an author who clicked
  // a label in the panel is often looking at the stage or the list, not the gutter, and the refusal
  // read as "nothing happened". So the sentence also goes out here, for the host to say out loud:
  // the message line beside the tool buttons is the session's one-sentence surface, and the editor
  // does not reach for markup outside its own root. Same division as the two callbacks above.
  //
  // Called with null once the refusal is no longer news - see `setRefusal` - because a sentence left
  // standing says a line cannot be reached while the playhead sits on it.
  public onJumpRefusalCallbacks: Array<(refusal: string | null) => void> = []

  // The indicator above the buffer's right corner. Owned here because it is a pixel in the tab bar;
  // driven from outside, because what it reports is a write this class knows nothing about.
  private storeStateElem: HTMLSpanElement

  // What the last parse of the manifest buffer said about it. Kept so the gutter can be rebuilt
  // rather than only added to: `reloadAssets` is the one caller that has to take a marker *off*, and
  // a gutter can only forget one by being cleared - after which the parse problems have to go back.
  private manifestProblems: ParserError[] = []

  // The same for the script, in the three parts that come and go separately: what the last parse said,
  // the loop the stage ran into, and the last jump that was refused. A refusal shares its line's one
  // gutter slot with whatever the parse said there, so taking it off means putting the rest back.
  private scriptProblems: ParserError[] = []
  private loopProblem: ParserError | null = null
  private refusal: ParserError | null = null

  // The declarations whose file the last asset load could not find. Kept because two readers want
  // the same list from one load - the manifest gutter, which marks the line that declared each, and
  // the asset panel, which marks the row - and loading twice to answer twice would be two answers
  // that can disagree.
  private missingAssets: DeclaredAsset[] = []

  // `setValue` fires `change` like a keystroke does, so an unguarded handler would write back
  // everything it just read on every boot. Raised around every programmatic write below, and
  // lowered synchronously after it, because CodeMirror emits the event from inside setValue.
  private loadingBuffer = false

  // `manifest` is what `manifestText` parses to - the caller has already parsed it, because it
  // needed the id to seed the player and key its saves. loadProject puts the text in the buffer.
  constructor(root: HTMLDivElement, player: VnPlayer, parser: VnParser, renderer: Renderer, manifest: VnManifest) {
    this.player = player
    this.parser = parser
    this.renderer = renderer
    this.manifest = manifest

    // The stage tells the reader the story is stuck; the author is told where, against the jump that
    // sends it round, which is the line to change. An error rather than a warning, so the script tab
    // goes red: a story that loops cannot be played past this point. It stays until the next parse
    // clears the gutter - the loop is still in the script until then.
    this.renderer.onLoopCallbacks.push((jumpIndex) => {
      this.drawPlayhead()
      if (jumpIndex === null) return
      const location = this.player.state.commands[jumpIndex]?.getSourceLocation()
      if (location === undefined) return
      this.loopProblem = new ParserError(LOOP_MESSAGE, location, ErrorLevel.ERROR)
      this.markErrors("script", [this.loopProblem])
    })

    // **The playhead's marker and cursor follow the frames an author can see, not every frame the
    // render loop walks through.** The loop auto-advances through each command that is not a stop in
    // one unbroken chain of promises, and the two CodeMirror operations a frame costs about a
    // millisecond: a story that loops ran ten thousand pairs of them before the loop guard fired,
    // which froze the editor for over ten seconds and put `EditorLoops.test.ts` within a second of
    // its timeout. So a render only marks the playhead as moved, and it is drawn once - when a render
    // lands on a stop, when the loop guard fires, or in the next task for a frame that is neither,
    // which is the animated one an author watches play.
    this.renderer.onRenderCallbacks.push(() => this.playheadMoved())
    this.renderer.onFinishedCallbacks.push(() => {
      if (this.player.state.stopAfterRender) this.drawPlayhead()
    })

    const [tabBar, tabs, storeStateElem] = makeTabBar((buffer) => this.showBuffer(buffer))
    this.tabs = tabs
    this.storeStateElem = storeStateElem
    // The project the editor opens with came out of the store, so "stored" is the honest starting
    // point; the first keystroke is what makes it otherwise.
    this.setStoreState("stored")
    root.appendChild(tabBar)

    this.vnEditor = codeMirror(root, {
      lineNumbers: true,
      gutters: ["CodeMirror-linenumbers", "vn-position-gutter", "vn-error-gutter"],
      indentWithTabs: false,
      indentUnit: 2,
      extraKeys: { Tab: betterTab },
    })

    // Per-buffer undo history, cursor and dirty flag come with the `Doc`, which is most of why this
    // is one instance and two docs rather than two instances.
    this.scriptDoc = codeMirror.Doc("", "yaml")
    this.manifestDoc = codeMirror.Doc("", "yaml")
    this.vnEditor.swapDoc(this.docFor(INITIAL_BUFFER))

    this.vnEditor.on("gutterClick", (instance, line) => {
      // The manifest's gutter holds error markers and nothing to jump to.
      if (this.activeBuffer !== "script") return
      line = line + 1 // codemirror line is zero based
      this.goToLine(line, true)
    })
    this.vnEditor.on("blur", () => {
      if (this.activeBuffer === "manifest") {
        void this.adoptManifest()
        return
      }
      // Not a jump the author asked for, only the preview catching up with the buffer - so it is not
      // one to report when the replay cannot get there. An edit above the playhead that adds a
      // decision is enough for that, and there is nothing wrong with the script.
      const location = getCurrentLocation(this.player)
      if (location !== null) this.goToLine(location.startLine, false)
    })
    // Which buffer changed comes from the doc, not from `activeBuffer`: they agree today, but the
    // active tab is UI state and the doc is the thing that actually changed.
    //
    // **This hears the author and nothing else.** `Editor.on("change")` fires only for the doc that
    // is swapped in, so a programmatic write to the buffer that is *not* on screen reaches nobody
    // here - which is what every write below goes through `changeBuffer` for.
    this.vnEditor.on("change", (instance) => {
      if (this.loadingBuffer) return
      const doc = instance.getDoc()
      const buffer: BufferName = doc === this.manifestDoc ? "manifest" : "script"
      this.onBufferChangeCallbacks.forEach((cb) => cb(buffer, doc.getValue(), true))
    })
    this.vnEditor.on("scrollCursorIntoView", (instance, event) => {
      // this prevents the whole window from scrolling for some reason, but the editor itself is still scrolled
      event.preventDefault()
    })
  }

  // Parses the script and marks up any errors. Getting the result into the player is the caller's
  // to decide: goToLine reloads, keeping the path, while loadScript hands the state to loadStory,
  // which loads it as a fresh story.
  private parseDocument(): VnPlayerState {
    const [state, errors] = this.parser.parseStory(this.scriptDoc.getValue(), this.manifest)
    this.scriptProblems = errors
    this.loopProblem = null
    this.setRefusal(null)
    this.markScript()

    this.scriptDoc.markClean()
    return state
  }

  // Both buffers, which is what booting a project means now.
  //
  // The manifest buffer is parsed here rather than assumed to parse. A project can be *stored* with a
  // broken manifest.yaml - the store deliberately keeps one listable - and a cold boot is the one
  // moment nothing has adopted it yet, so this is where the gutter, the tab and the Export gate would
  // otherwise all say the manifest is fine while the preview runs under a placeholder. Same three
  // effects as adoptManifest, from one rule: what the manifest gutter says is what the manifest
  // buffer parses to, whichever path put the text there. The caller has already parsed it once, to
  // seed the player - a second parse of a small document is the price of not having to be told.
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

    // Unanimated: an author reloading a script wants to be back at the first stop, not to sit
    // through the intro again. The standalone player boots the same story with animations.
    this.renderer.loadStory(state, false)

    // Last, once the story is in the player: anything drawing the declarations reads them off the
    // player's state, so announcing this before the swap would announce the story that is gone.
    this.settled()
  }

  // Parse the manifest buffer and, if it is a manifest, make it the one the project runs under.
  //
  // Gated on the manifest doc's own dirtiness, because blur is a much broader event than "I finished
  // editing the manifest": clicking the preview, the Fullscreen button or another browser tab all
  // fire it, and each one would otherwise reload the story out from under the author. Note this is
  // the opposite gate from goToLine's - the script's *cleanliness* must never stop the reparse
  // below, because the script is untouched and its meaning changed anyway.
  private async adoptManifest(): Promise<void> {
    if (this.manifestDoc.isClean()) return
    const generation = ++this.adoptGeneration

    const [manifest, errors] = this.parser.parseManifest(this.manifestDoc.getValue())
    this.clearMarkers("manifest")
    this.manifestProblems = errors
    this.markErrors("manifest", errors)

    if (manifest === null) {
      // Left dirty on purpose: the buffer has not been adopted, so the next blur tries again.
      this.setManifestParsed(false)
      // Announced as well as flagged: nothing downstream changed, and that is the news - the
      // declarations on screen now describe a manifest the buffer no longer holds.
      this.settled()
      return
    }
    this.manifestDoc.markClean()
    this.manifest = manifest
    // Before the await, not after: the flag means "the buffer parsed", which is settled here. Left
    // until the end it would keep Export greyed out for the length of the asset load - and, if this
    // adoption were superseded, leave it greyed out for good over a manifest that parsed fine.
    this.setManifestParsed(true)

    // Reparsed against the new manifest: actor and asset ids resolve through it, so the same script
    // means something different now - which is the point, since fixing a typo'd id in the manifest
    // is what clears the error in the script.
    const state = this.parseDocument()
    // Reloaded before the story is: a newly declared or renamed file is not in the loader yet, and
    // the sub-renderers throw on an asset that resolves to a path nothing preloaded.
    const failed = await this.renderer.loadAssets(state)
    if (generation !== this.adoptGeneration) return

    this.reportMissingFiles(state, failed)

    // Reloading rather than loading: the path is replayed against the new starting state and cut
    // back to the part that still applies, the same answer a script edit gets. An edited `id` is
    // carried in on that state, so later saves go to the new key without a second call to make.
    this.player.reloadStory(state)
    this.renderer.render(false)

    this.settled()

    // Last, because a host may act on it - a changed id is a rename, which closes this whole session
    // - and everything above has to be settled first either way.
    this.onManifestAdoptedCallbacks.forEach((cb) => cb(manifest))
  }

  // Re-read the project's assets and re-report what is missing, for the one caller that changed a
  // *file* without changing either buffer: the asset panel's replace.
  //
  // `rebuild` is what makes it show. Without it nothing on screen changes: `loadAsset` early-returns
  // on a path it already holds, before it ever consults the resolver, so the decoded element under
  // that key - and, under OPFS, the object URL behind it - is still the old file.
  //
  // **The manifest gutter is rebuilt rather than added to**, because a file that has arrived is no
  // longer missing and a gutter can only forget a marker by being cleared. The parse problems go back
  // on from what the last parse recorded rather than by parsing again: the buffer may have been typed
  // into since, and what it says *now* is the next blur's business rather than this write's.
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

  // The declarations whose file the last asset load could not find. The asset panel's second reader
  // of the list `reportMissingFiles` marks the gutter from.
  public getMissingAssets(): DeclaredAsset[] {
    return this.missingAssets
  }

  // Add a declaration to the manifest buffer and adopt it. The asset panel's half of `Add asset`:
  // copying a file into `assets/` is the other half, and an undeclared file is invisible to the
  // engine.
  //
  // **Adopted directly rather than waited for.** Adoption is normally what a blur does, and the
  // author did not type this - so no blur is coming, and the panel would sit under a manifest that
  // has changed.
  //
  // Resolves with why nothing was written, or null when it was.
  public declareAsset(declaration: AssetDeclaration): Promise<string | null> {
    return this.editManifest(declareAsset(this.manifestDoc.getValue(), declaration))
  }

  // Why that would be refused, or null when it would not. **Asked before the file is copied**, so a
  // buffer that cannot take the declaration leaves no stray file in the project - the ticket's
  // file-first ordering is about the *adoption* not flashing a missing-file warning, which still
  // holds, and there is nothing to be gained from a copy whose declaration was never going to land.
  //
  // The edit is computed twice, here and again in `declareAsset`, and that is the point rather than
  // waste: the buffer may have been typed into while the file was being written, so the write that
  // happens is the one computed against the document as it then stands.
  public canDeclareAsset(declaration: AssetDeclaration): string | null {
    const edit = declareAsset(this.manifestDoc.getValue(), declaration)
    return edit.kind === "refused" ? edit.problem : null
  }

  // And the other direction, for the panel's remove. The declaration goes before the file does, which
  // is the reverse of adding: adding writes the file first so the adopt does not flash a missing-file
  // warning, and removing has the opposite hazard - a file deleted while its declaration still stands
  // *is* that warning - so this lands first and the adopt never sees the gap.
  public undeclareAsset(manifestKey: (string | number)[]): Promise<string | null> {
    return this.editManifest(undeclareAsset(this.manifestDoc.getValue(), manifestKey))
  }

  private async editManifest(edit: ManifestEdit): Promise<string | null> {
    if (edit.kind === "refused") return edit.problem
    this.changeBuffer("manifest", edit.text)
    await this.adoptManifest()
    return null
  }

  // Put the manifest's `id:` back to what it was, **touching nothing else in the buffer**. That is
  // what declining a rename means: the author edited one field, and every other edit they made in
  // the same sitting is still theirs.
  //
  // A line replacement rather than a re-serialisation of the parsed document, because round-tripping
  // manifest.yaml through the parser eats its comments - the same reason the URL payload carries the
  // raw buffer. The line comes from the parser's own locator, so this does not need a second opinion
  // about where a key is declared; the value goes through the YAML serialiser, because an id may be
  // `true` or `null` and those need quoting to read back as strings.
  //
  // Re-adopted afterwards, so the preview, the gutter and the save key all return with it.
  public async revertManifestId(id: string): Promise<void> {
    const text = this.manifestDoc.getValue()
    const [location] = declarationLocations(text, [["id"]])
    const lines = text.split("\n")

    // **Only when those lines hold nothing but the declaration.** A flow-style manifest - the whole
    // document as `{formatVersion: 1, id: a, title: b}` on one line - locates its `id` to line 1,
    // and splicing line 1 away would take formatVersion and title with it. The locator answers
    // "which line is this key on", which is not the same question as "may I replace that line".
    // Nothing here writes such a manifest, but an author may, and declining a rename must not be
    // able to destroy the document it is declining to change.
    const first = lines[location.startLine - 1] ?? ""
    if (!/^\s*(id|"id"|'id')\s*:/.test(first)) {
      // Nothing safe to edit, so the buffer is left exactly as the author has it. The id still
      // disagrees with the directory, which the next blur will ask about again - annoying, and far
      // better than a manifest this ate.
      console.warn("Could not revert id: - manifest.yaml does not declare it on a line of its own")
      return
    }
    lines.splice(location.startLine - 1, location.endLine - location.startLine + 1, stringify({ id }).trimEnd())

    // Through `changeBuffer`: the store has to hear about this. Without it the store would keep the
    // id they just declined, and the next boot would ask them about the same rename again.
    this.changeBuffer("manifest", lines.join("\n"))
    await this.adoptManifest()
  }

  // Every programmatic write to a buffer goes through here, so that reading a project in is never
  // mistaken for the author typing it. CodeMirror emits `change` from inside setValue, so the flag
  // can be lowered on the next line rather than needing a generation counter.
  private setBuffer(doc: CodeMirror.Doc, text: string): void {
    this.loadingBuffer = true
    doc.setValue(text)
    this.loadingBuffer = false
  }

  // A write this class makes that **is** a real change to the author's document: the asset panel's
  // declaration splice, and the rename revert. The store has to hear about each, or the author's own
  // edit is the one thing the project store does not have.
  //
  // It says so rather than relying on the `change` event, and that is the fix for a measured bug.
  // Two things conspire: `Editor.on("change")` fires only for the doc that is swapped in, and an
  // edit to the manifest buffer normally happens while the *script* tab is up - so a detached doc's
  // splice reached nobody. And a `Doc`-level listener does not close it either: CM5 signals a
  // detached doc's change through `signalLater`, which defers past the `loadingBuffer` guard below
  // and would make every boot's own read look like typing. Telling the callbacks directly is the one
  // version with no timing in it - and it is also what lets the flag above be honest, since an event
  // cannot say who raised it.
  private changeBuffer(buffer: BufferName, text: string): void {
    this.setBuffer(this.docFor(buffer), text)
    this.onBufferChangeCallbacks.forEach((cb) => cb(buffer, text, false))
  }

  // Driven by whoever does the writing. Called after each write resolves or rejects, and on the
  // first keystroke that makes the project unstored.
  public setStoreState(state: StoreState): void {
    this.storeStateElem.textContent = STORE_LABELS[state]
    this.storeStateElem.title = STORE_TITLES[state]
    this.storeStateElem.dataset.vnStoreState = state
  }

  public getScript(): string {
    return this.scriptDoc.getValue()
  }

  // The raw buffer, not a re-serialisation of the parsed manifest: the payload carries comments.
  public getManifestText(): string {
    return this.manifestDoc.getValue()
  }

  // Whether the manifest buffer last parsed. False means the preview is running an older manifest
  // than the one on screen, and that a link exported now would be one the player refuses.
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

  // A declared file that is not there is reported rather than refused: declaring an asset before the
  // art exists is the normal authoring order. What this does not do is make the story survive one -
  // a sub-renderer still throws on the frame that paints it, which is a renderer change with its own
  // blast radius.
  //
  // Reported on the line that declared it, because that is the edit that caused it and a filename
  // is otherwise the one thing an author cannot check by reading the two documents. The tab carries
  // the same news, in the same colour, for anyone looking at the other buffer.
  //
  // A warning rather than an error, and the manifest is adopted anyway: the buffer parsed and the
  // story runs, right up until it reaches the asset. Red in this gutter is for a manifest that did
  // not parse, which is the one that is not adopted - so an undrawn declaration, which is the normal
  // authoring order, must not wear it.
  //
  // Marked without clearing the gutter first - the adoption cleared it before marking the parse
  // problems this is added to, and a boot has nothing to clear.
  private reportMissingFiles(state: VnPlayerState, failed: DeclaredAsset[]): void {
    // Kept for the panel, which marks the same list a row at a time. Assigned here rather than by
    // each caller, so the gutter and the panel cannot come to describe different loads.
    this.missingAssets = failed
    // The buffer is the manifest this state was seeded from, so its keys are the ones to look up.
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

  // A buffer's markers and its tab go together, so they are cleared together.
  private clearMarkers(buffer: BufferName): void {
    this.docFor(buffer).clearGutter("vn-error-gutter")
    this.markedLevel[buffer] = null
    this.refreshTab(buffer)
  }

  // Marks on top of what is already there rather than replacing it, because reportMissingFiles adds
  // to the parse problems the adoption just marked. The level therefore only rises between clears,
  // which is what stops a manifest that failed to parse from ending up in a missing file's orange.
  private markErrors(buffer: BufferName, errors: ParserError[]): void {
    const doc = this.docFor(buffer)
    for (const error of errors) {
      this.setErrorMarker(doc, error)
      const worst = this.markedLevel[buffer]
      if (worst === null || error.level > worst) this.markedLevel[buffer] = error.level
    }
    this.refreshTab(buffer)
  }

  // One rule for both tabs: a tab wears the worst level marked in its own gutter - red for an error,
  // orange for a warning, nothing when the buffer is clean. That is what makes a tab a summary of
  // its gutter rather than a second signal to keep in sync with it, and one rule says the right
  // thing in both buffers. On the manifest, red is a buffer that did not parse and was therefore
  // never adopted, so the preview is running a *different* manifest; orange is one adopted with a
  // file missing under it. On the script, red is a story that could not be built as written, or that
  // cannot be played past the line marked - a loop, or a jump to a label it does not have - and orange
  // one built with lines that do nothing.
  //
  // A tab is the only sign visible from the other buffer, which is why the script needs one at all:
  // since docs/adr/0004-an-undeclared-reference-neutralizes-its-command.md, fixing an id the script
  // names is a *manifest* edit, and the complaint it clears is marked in the buffer nobody is
  // looking at. design-docs/SCRIPT_INCLUDES.md wants the same indicator per included script file.
  private refreshTab(buffer: BufferName): void {
    const level = this.markedLevel[buffer]
    this.tabs[buffer].classList.toggle("vn-editor-tab-error", level === ErrorLevel.ERROR)
    this.tabs[buffer].classList.toggle("vn-editor-tab-warning", level === ErrorLevel.WARNING)
  }

  // Export is gated on this and nothing else, so this is where the host page is told. A story that
  // declares a file nobody has drawn yet still plays, and still exports.
  private setManifestParsed(parsed: boolean): void {
    this.manifestParsed = parsed
    this.onManifestStateChangeCallbacks.forEach((cb) => cb())
  }

  // The label list's click handler, and the reason it lives here rather than in the panel: the panel
  // should name a label, not a position, and `state.labels` is the map that turns one into the
  // other.
  //
  // **A dirty buffer is reloaded before the name is looked up**, so the label is found where it is now
  // rather than where the last parse had it. And what the map gives is a command, so that is what is
  // jumped to: going by way of its line would find the first command on that line instead. A name the
  // new text no longer has is nowhere to go. The jump-mode radio is honoured like any other click's,
  // refusal included.
  public goToLabel(name: string): void {
    const reloaded = this.reloadIfDirty()
    const index = this.player.state.labels[name]
    this.goToCommand(index === undefined ? null : index, reloaded, true)
  }

  // `asked` is whether the author asked to go there, which decides whether a refusal is news.
  private goToLine(line: number, asked: boolean) {
    const reloaded = this.reloadIfDirty()
    const index = this.player.state.commands.findIndex((cmd) => {
      const location = cmd.getSourceLocation()
      return line >= location.startLine && line <= location.endLine
    })
    this.goToCommand(index === -1 ? null : index, reloaded, asked)
  }

  // Reloading rather than loading keeps the choices made so far, so the replay jump that follows still
  // has decisions to follow. They are truncated to what still replays, because not every caller
  // reaches the jump - clicking a line that holds no command goes nowhere - and a path left describing
  // the old script would be waiting to break the next undo.
  private reloadIfDirty(): boolean {
    if (this.scriptDoc.isClean()) return false
    this.player.reloadStory(this.parseDocument())
    return true
  }

  private goToCommand(commandIndex: number | null, reloaded: boolean, asked: boolean): void {
    if (commandIndex === null) {
      // Nowhere to jump to, but a reload has already moved the player: the path was cut back to
      // what still replays and `startingState` is the new story. The frame on screen belongs to the
      // story that is gone, so repaint where the reload landed rather than leaving the preview
      // quoting a line the script no longer has. Nothing to repaint when nothing was reloaded.
      if (reloaded) this.renderer.render(false)
      return
    }
    // visually we show that we are on the line's command, but the player needs to be ready for the next one.
    if (this.jumpMode === "replay") {
      try {
        this.player.goToCommandByReplay(commandIndex + 1)
      } catch (e) {
        if (!(e instanceof UnreachableCommandError)) throw e
        // Refused, and the player left where it was - the walk used to land short in silence, which
        // is a playhead somewhere that is not the line the author clicked. Said against the line
        // that was clicked, since that is where the author is looking, in the wording the reason
        // earns - out loud through the callbacks as well, because the gutter is only half of where
        // an author looks - and repainted only if a reload moved the player.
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
    // Only a jump the author asked for answers the one they were refused: a blur right after a refusal
    // would otherwise take the message away before it was read.
    if (asked) this.setRefusal(null)
    this.renderer.render(false)
  }

  // The last jump that was refused, or null once it is not news any more: the next jump the author
  // asked for got there, or the script was parsed again. The gutter and the host are told together, so
  // the marker and the message beside the tools cannot come to disagree.
  private setRefusal(refusal: ParserError | null): void {
    if (refusal === null && this.refusal === null) return
    this.refusal = refusal
    this.markScript()
    this.onJumpRefusalCallbacks.forEach((cb) => cb(refusal === null ? null : refusal.message))
  }

  // The script's gutter from scratch, the way `reloadAssets` rebuilds the manifest's: a gutter can only
  // forget a marker by being cleared. **Worst last**, because a line has one slot: a jump refused at a
  // line that is itself an error must not turn it orange. The refusal still covers a warning.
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

  // At most one draw per task, however many renders the task holds.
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
    // The script doc by name, not whatever is on screen: a render while the manifest tab is up would
    // otherwise move the manifest's cursor.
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
    // The same tokens editor.css gives the store badge, so a marker and the badge cannot come to
    // disagree about what orange means.
    const color =
      error.level === ErrorLevel.WARNING ? "var(--vn-editor-status-warning)" : "var(--vn-editor-status-error)"
    for (let line = error.location.startLine; line <= error.location.endLine; line++) {
      doc.setGutterMarker(line - 1, "vn-error-gutter", this.makeMarker("vn-marker-error", color, error.message))
    }
  }

  // Scoped to this editor's own wrapper rather than the whole document. Still the hack its original
  // comment called it - design-docs/EDITOR.md's CM6 gutter extension deletes it outright - but a
  // page-wide query would measure whichever CodeMirror it found first.
  private makeMarker(kind: string, color: string, title?: string): HTMLDivElement {
    const lineNumber = this.vnEditor.getWrapperElement().querySelector(".CodeMirror-linenumber")
    const div = document.createElement("div")
    // Named rather than only coloured: CodeMirror puts a marker in a per-line wrapper rather than
    // inside the gutter column, so the class is what a test has to find it by.
    div.classList.add(kind)
    div.style.background = color
    div.style.width = "100%"
    div.style.height = lineNumber?.clientHeight + "px" // hack to get height..
    if (title) div.title = title
    return div
  }
}

// The tab bar: a click swaps the doc and moves an active class, and that is all it does. It also
// carries the store indicator, pushed to the far edge - see below.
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

  // In the tab bar row so it travels with the editor rather than being page chrome, and pushed to
  // the far edge (`margin-left: auto`) so it cannot read as a third tab: the tabs carry per-buffer
  // error status and this is per-project.
  const storeState = document.createElement("span")
  storeState.classList.add("vn-editor-store-state")
  bar.appendChild(storeState)

  return [bar, tabs, storeState]
}

// The command the player last ran. Null on the first frame of a boot, where nothing has run yet.
function getCurrentLocation(player: VnPlayer): SourceLocation | null {
  if (player.state.commandIndex === 0) return null
  return player.state.commands[player.state.commandIndex - 1].getSourceLocation()
}
