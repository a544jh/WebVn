import { Renderer } from "../Renderer"
import { VnPlayer } from "../core/player"
import { VnPlayerState } from "../core/state"
import { element, text } from "./domHelpers"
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
// **Drawn on every render**, which is the one signal that covers both things that change under it:
// the set of labels (a reparse) and which one the playhead is inside (every move). Not
// `onManifestSettledCallbacks` - labels have nothing to do with the manifest, and the asset panel
// above is deliberately on that one instead; its constructor comment points here.
//
// **Which is why a draw edits the rows rather than replacing them**, unlike the asset panel's. A
// render can land at any moment - while the author is scrolling the list, tabbing through it or
// halfway through a click on it - and a row that is replaced takes the scroll position, the focus and
// the click with it. It is also what makes the draw cheap: a story that loops renders ten thousand
// frames before the loop guard stops it, and all but the marking is skipped while the labels stand.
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

// A row as the draw needs it: the button, and the one part of it a reparse can change.
interface LabelRow {
  readonly elem: HTMLButtonElement
  readonly line: HTMLElement
}

export class LabelPanel {
  // Everything this view listens to, so `stop()` takes it all off at once - the same shape
  // `AssetPanel` and `ProjectPicker` are built in, for the same reason: a listener on an element
  // the panel did not create would outlive the session.
  private listeners = new AbortController()

  // One-way, like every other teardown here: a stopped panel draws nothing, whether the draw was
  // already queued or is asked for afterwards.
  private stopped = false

  private list = element("div", "vn-label-list")
  // A short story with no labels is completely ordinary, so this is a statement and not a
  // warning - the `.vn-picker-empty` treatment, muted and centred.
  private empty = text("div", "vn-label-empty", "This script has no labels.")

  private rows = new Map<string, LabelRow>()
  // The labels in story order, and the map they were read from. `updateLabels` mints a new map on
  // every parse and nothing else touches it, so the same map is the same rows.
  private labels: { name: string; index: number }[] = []
  private drawn: VnPlayerState["labels"] | null = null
  // The label whose row is marked.
  private current: string | null = null

  constructor(private root: HTMLElement, private deps: LabelPanelDeps) {
    const panel = element("div", "vn-label-panel")
    panel.append(this.bar(), this.list)
    this.root.replaceChildren(panel)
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
    const state = this.deps.player.state
    if (state.labels !== this.drawn) {
      this.drawn = state.labels
      this.drawRows(state)
    }
    this.markCurrent(state.commandIndex)
  }

  // The asset panel's title strip, worn for the same job: saying where this list is. A judgment
  // call with no canvas to check it against - the ticket says "a second panel", and a panel with no
  // title beside one that has a title reads as a different kind of thing.
  private bar(): HTMLElement {
    const bar = element("div", "vn-label-panel-bar")
    bar.appendChild(text("span", "vn-label-panel-caption", "Labels"))
    return bar
  }

  // The list made to match the last parse, keeping the row of every label that is still there and
  // moving none that is already in its place - moving an element is taking it out and putting it
  // back, which costs it everything replacing it does.
  //
  // **Sorted by command index, not by `Object.entries` order**: a JavaScript object puts
  // integer-like keys (`"3"`) first whatever order they were added in, and the rest follow in
  // insertion order, so neither reading of the map is the line order. The list reads top to bottom
  // as the story does.
  private drawRows(state: VnPlayerState): void {
    this.labels = Object.entries(state.labels)
      .map(([name, index]) => ({ name, index }))
      .sort((a, b) => a.index - b.index)

    const names = new Set(this.labels.map(({ name }) => name))
    for (const [name, row] of this.rows) {
      if (names.has(name)) continue
      row.elem.remove()
      this.rows.delete(name)
    }
    if (this.labels.length === 0) this.list.appendChild(this.empty)
    else this.empty.remove()

    let next = this.list.firstElementChild
    for (const { name, index } of this.labels) {
      const row = this.row(name)
      row.line.textContent = `line ${state.commands[index].getSourceLocation().startLine}`
      if (row.elem === next) next = next.nextElementSibling
      else this.list.insertBefore(row.elem, next)
    }
  }

  // The last label the playhead has passed. **At or before the playhead's command, not at or
  // before `state.commandIndex`**: at a stop the field points at the command *next* - the playhead
  // is `commands[commandIndex - 1]`, the line the gutter marker sits on - so a label sitting
  // exactly at `commandIndex` is one the story is about to pass through, not one it is inside.
  //
  // Before the first label there is no current label and nothing is marked. That is a real state -
  // a story whose first label is deep in spends its opening in it - and not an error.
  //
  // The mark is a rule and weight over a quiet fill, the rule in the playhead's own blue. One fact
  // about where the playhead is, so it spends no status colour - see labelPanel.css.
  private markCurrent(commandIndex: number): void {
    let current: string | null = null
    for (const { name, index } of this.labels) {
      if (index >= commandIndex) break
      current = name
    }
    if (current === this.current) return
    if (this.current !== null) this.rows.get(this.current)?.elem.classList.remove("vn-label-current")
    if (current !== null) this.rows.get(current)?.elem.classList.add("vn-label-current")
    this.current = current
  }

  // A row is a button, because the click is the whole row's action - unlike an asset row, whose
  // controls are separate elements beside it. The name leads in the chrome's monospace (a label is
  // an identifier the script writes) and the line trails it muted, as "line N" - the canvas's own
  // wording, which says what the number is where the asset rows' bare counts do not.
  private row(name: string): LabelRow {
    const existing = this.rows.get(name)
    if (existing !== undefined) return existing

    const elem = element("button", "vn-label-row")
    elem.type = "button"
    elem.dataset.vnLabel = name
    const line = text("span", "vn-label-line", "")
    elem.append(text("span", "vn-label-name", name), line)

    // **Focus moves on the click rather than on the press.** Leaving the editor is an edit's reparse
    // (`VnEditor`'s blur), and on the press that lands in the middle of the click: the playhead is
    // drawn and scrolls the page to itself, or a label the author has just typed puts a row in above
    // this one. Either way the button comes up over something other than what it went down on, and the
    // browser fires no click at all. Held back, the press changes nothing, and the blur still comes
    // before the jump as it would have.
    const signal = this.listeners.signal
    elem.addEventListener("mousedown", (e) => e.preventDefault(), { signal })
    elem.addEventListener(
      "click",
      () => {
        if (document.activeElement !== elem) elem.focus(WITHOUT_RING)
        this.deps.editor.goToLabel(name)
      },
      { signal }
    )

    const row = { elem, line }
    this.rows.set(name, row)
    return row
  }
}

// A mouse click on a button shows no focus ring, and one given by script from a text field does, so
// this asks for the first. `lib.dom` does not know the option yet; a browser that does not either
// shows a ring, which is no more than that.
const WITHOUT_RING: FocusOptions & { focusVisible: boolean } = { focusVisible: false }
