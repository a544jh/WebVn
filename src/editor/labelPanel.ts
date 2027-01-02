import { Renderer } from "../Renderer"
import { VnPlayer } from "../core/player"
import { VnPlayerState } from "../core/state"
import { element, text } from "./domHelpers"
import { VnEditor } from "./editor"
import "./labelPanel.css"

// Every `label:` in the script as of its last parse. Drawn on every render, so the rows are updated in
// place: replacing one would lose the scroll position, the focus and any click in progress.

export interface LabelPanelDeps {
  readonly player: VnPlayer
  readonly editor: VnEditor
  readonly renderer: Renderer
}

interface LabelRow {
  readonly elem: HTMLButtonElement
  readonly line: HTMLElement
}

export class LabelPanel {
  private listeners = new AbortController()

  private stopped = false

  private list = element("div", "vn-label-list")
  private empty = text("div", "vn-label-empty", "This script has no labels.")

  private rows = new Map<string, LabelRow>()
  // Every parse makes a new map, so the same map means the same rows.
  private labels: { name: string; index: number }[] = []
  private drawn: VnPlayerState["labels"] | null = null
  private current: string | null = null

  constructor(private root: HTMLElement, private deps: LabelPanelDeps) {
    const panel = element("div", "vn-label-panel")
    panel.append(this.bar(), this.list)
    this.root.replaceChildren(panel)
    deps.renderer.onRenderCallbacks.push(() => this.draw())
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

  private bar(): HTMLElement {
    const bar = element("div", "vn-label-panel-bar")
    bar.appendChild(text("span", "vn-label-panel-caption", "Labels"))
    return bar
  }

  // Sorted by command index, because an object puts integer-like keys such as "3" first.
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

  // `commandIndex` is the next command, so a label sitting exactly at it has not been entered yet.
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

  private row(name: string): LabelRow {
    const existing = this.rows.get(name)
    if (existing !== undefined) return existing

    const elem = element("button", "vn-label-row")
    elem.type = "button"
    elem.dataset.vnLabel = name
    const line = text("span", "vn-label-line", "")
    elem.append(text("span", "vn-label-name", name), line)

    // Focus moves on the click rather than on the press. Leaving the editor reparses an edited script,
    // which can move this row before the button comes up, and the browser then fires no click.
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

// lib.dom does not declare `focusVisible` yet.
const WITHOUT_RING: FocusOptions & { focusVisible: boolean } = { focusVisible: false }
