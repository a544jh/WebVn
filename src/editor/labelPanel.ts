import { Renderer } from "../Renderer"
import { VnPlayer } from "../core/player"
import { VnEditor } from "./editor"
import "./labelPanel.css"

// The column's second panel: every `label:` in the story, the line it is on, and a click that takes
// the playhead there. `.scratch/label-list/issues/01` is the ticket.
//
// **As fresh as the last parse, and that is the contract.** The rows come off `state.labels`, which
// `updateLabels` rebuilds on every parse, so an author who types a new `label:` does not see it
// until the script is reparsed - the same contract `setPositionMarker` already has, and what stops
// someone "fixing" this with a parse per keystroke.
//
// **Redrawn on every render**, which is the one signal that covers both things that change under
// it: the set of labels (a reparse) and which one the playhead is inside (every move). Not
// `onManifestSettledCallbacks` - labels have nothing to do with the manifest, and the asset panel
// above is deliberately on that one instead; its constructor comment points here.
//
// The design canvas this ticket would have drawn against is not reachable, so the shell is the
// asset panel's - the #eee title strip over a bordered white box - which is what says where one
// list ends and the next begins.
//
// Mounted by `src/editorBoot.ts`, like the asset panel, and for the same reason: the panel needs
// three of the things that root already holds.

export interface LabelPanelDeps {
  // Where the labels come from: `updateLabels` rebuilt the map on the last parse, and the playhead
  // that says which one is current sits on the same state.
  readonly player: VnPlayer
  // Where a clicked label goes. **The panel names the label and the editor turns it into a
  // position** - `state.labels` is the map that turns one into the other, and the resolution lives
  // in `VnEditor.goToLabel` so the jump-mode radio, the dirty-buffer reload and the replay
  // refusal come with it rather than being re-derived here.
  readonly editor: VnEditor
  // The redraw signal.
  readonly renderer: Renderer
}

export class LabelPanel {
  // Everything this view listens to, so `stop()` takes it all off at once - the same shape
  // `AssetPanel` and `ProjectPicker` are built in, for the same reason: a listener on an element
  // the panel did not create would outlive the session.
  private listeners = new AbortController()

  // One-way, like every other teardown here: a stopped panel draws nothing, whether the draw was
  // already queued or is asked for afterwards.
  private stopped = false

  constructor(private root: HTMLElement, private deps: LabelPanelDeps) {
    deps.renderer.onRenderCallbacks.push(() => this.draw())
    // The initial mount, from the state the boot loaded - labels are empty until the first parse,
    // and the first render after it lands the rows.
    this.draw()
  }

  public stop(): void {
    this.stopped = true
    this.listeners.abort()
    this.root.replaceChildren()
  }

  private draw(): void {
    if (this.stopped) return
    this.root.replaceChildren(this.panel())
  }

  private panel(): HTMLElement {
    const panel = element("div", "vn-label-panel")
    panel.appendChild(this.bar())
    panel.appendChild(this.list())
    return panel
  }

  // The asset panel's title strip, worn for the same job: saying where this list is. A judgment
  // call with no canvas to check it against - the ticket says "a second panel", and a panel with no
  // title beside one that has a title reads as a different kind of thing.
  private bar(): HTMLElement {
    const bar = element("div", "vn-label-panel-bar")
    bar.appendChild(text("span", "vn-label-panel-caption", "Labels"))
    return bar
  }

  private list(): HTMLElement {
    const list = element("div", "vn-label-list")
    const labels = this.labels()
    // A short story with no labels is completely ordinary, so this is a statement and not a
    // warning - the `.vn-picker-empty` treatment, muted and centred.
    if (labels.length === 0) {
      list.appendChild(text("div", "vn-label-empty", "This script has no labels."))
      return list
    }
    const current = this.currentLabel()
    for (const label of labels) list.appendChild(this.row(label.name, label.line, label.index === current))
    return list
  }

  // **Sorted by command index, not by `Object.entries` order**: a JavaScript object puts
  // integer-like keys (`"3"`) first whatever order they were added in, and the rest follow in
  // insertion order, so neither reading of the map is the line order. The list reads top to bottom
  // as the story does.
  private labels(): { name: string; index: number; line: number }[] {
    const state = this.deps.player.state
    return Object.entries(state.labels)
      .map(([name, index]) => ({ name, index, line: state.commands[index].getSourceLocation().startLine }))
      .sort((a, b) => a.index - b.index)
  }

  // The last label the playhead has passed. **At or before the playhead's command, not at or
  // before `state.commandIndex`**: at a stop the field points at the command *next* - the playhead
  // is `commands[commandIndex - 1]`, the line the gutter marker sits on - so a label sitting
  // exactly at `commandIndex` is one the story is about to pass through, not one it is inside.
  //
  // Before the first label there is no current label and nothing is marked. That is a real state -
  // a story whose first label is deep in spends its opening in it - and not an error.
  private currentLabel(): number | null {
    const commandIndex = this.deps.player.state.commandIndex
    let current: number | null = null
    for (const index of Object.values(this.deps.player.state.labels)) {
      if (index < commandIndex && (current === null || index > current)) current = index
    }
    return current
  }

  // A row is a button, because the click is the whole row's action - unlike an asset row, whose
  // controls are separate elements beside it. The name leads in the chrome's monospace (a label is
  // an identifier the script writes) and the line trails it muted, as "line N" - the canvas's own
  // wording, which says what the number is where the asset rows' bare counts do not.
  private row(name: string, line: number, current: boolean): HTMLElement {
    const row = element("button", "vn-label-row")
    row.type = "button"
    row.dataset.vnLabel = name
    // The current label: a rule and weight over a quiet fill, the rule in the playhead's own blue.
    // One fact about where the playhead is, so it spends no status colour - see labelPanel.css.
    if (current) row.classList.add("vn-label-current")
    row.appendChild(text("span", "vn-label-name", name))
    row.appendChild(text("span", "vn-label-line", `line ${line}`))
    row.addEventListener("click", () => this.deps.editor.goToLabel(name), { signal: this.listeners.signal })
    return row
  }
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const elem = document.createElement(tag)
  if (className !== "") elem.classList.add(className)
  return elem
}

function text<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  content: string
): HTMLElementTagNameMap[K] {
  const elem = element(tag, className)
  elem.textContent = content
  return elem
}
