import { describe, expect, it } from "vitest"
import {
  advanceVn,
  clickGutter,
  playheadLines,
  settle,
  startEditor,
  StartedEditor,
  textBoxText,
  typeScript,
} from "../helpers/vnHarness"

// The label panel: every `label:` in the story, the line it is on, a click that takes the playhead
// there, and the mark on the one the playhead is inside. Ticket .scratch/label-list/issues/01.
//
// **Where a label click lands is the replay's doing, not the panel's.** A jump replays to the target
// and lands on the first stop at or after it (state.ts's `goToCommandByReplay`), and a label is a
// command that does not stop - so clicking a label parks the playhead on the first text line after
// it, which is the first line of that label's section. The assertions here pin that, since it is the
// behaviour an author sees.

const manifest = `
formatVersion: 1
id: label-list-panel
title: Label List
`

// Six lines of story, three of them labels. The line numbers below are 1-based and count from the
// first line of the script text, which is what the panel shows.
const threeLabels = `story:
  - label: intro
  - Opening line
  - label: middle
  - Middle line
  - label: end
  - Closing line
`

// A decision between the playhead and the label. A replay answers the decisions the recorded path
// holds, and from a fresh boot it holds none, so the walk stops at the decision - short of the
// label - which is the refusal `onJumpRefusedCallbacks` carries.
const decisionBeforeLabel = `story:
  - Opening line
  - decision:
    - Sure?:
        jump: later
  - label: later
  - After the decision
`

const labelRows = (started: StartedEditor): HTMLElement[] =>
  [...started.labelPanelRoot.querySelectorAll(".vn-label-row")] as HTMLElement[]

const labelTexts = (started: StartedEditor): [string, string][] =>
  labelRows(started).map((row) => [
    row.querySelector(".vn-label-name")?.textContent ?? "",
    row.querySelector(".vn-label-line")?.textContent ?? "",
  ])

// The row marked as the one the playhead is inside, by label name, or null when none is.
const currentLabel = (started: StartedEditor): string | null => {
  const row = started.labelPanelRoot.querySelector<HTMLElement>(".vn-label-row.vn-label-current")
  return row === null ? null : row.dataset.vnLabel ?? null
}

const clickLabel = async (started: StartedEditor, name: string): Promise<void> => {
  const row = labelRows(started).find((r) => r.dataset.vnLabel === name)
  if (row === undefined) throw new Error(`no label row for ${name}`)
  row.click()
  // The playhead marker is drawn in a task of its own (the editor coalesces draws per task), so the
  // click's render has landed but the marker has not yet.
  await settle()
}

describe("the label list", () => {
  it("lists every label with the line it is on", async () => {
    const started = await startEditor(manifest, threeLabels)
    expect(labelTexts(started)).toEqual([
      ["intro", "line 2"],
      ["middle", "line 4"],
      ["end", "line 6"],
    ])
  })

  it("clicking one moves the playhead, and the position marker follows", async () => {
    const started = await startEditor(manifest, threeLabels)
    // Booted and auto-run to the first stop: the playhead is on "Opening line", line 3.
    expect(textBoxText(started.root)).toBe("Opening line")
    expect(playheadLines(started.editorRoot)).toEqual([3])

    // "middle" is a label, and a label is not a place the player can park - the replay lands on the
    // first stop at or after it, which is "Middle line", line 5.
    await clickLabel(started, "middle")
    expect(textBoxText(started.root)).toBe("Middle line")
    expect(playheadLines(started.editorRoot)).toEqual([5])
  })

  it("marks the label the playhead is inside, and the mark moves as the story advances", async () => {
    const started = await startEditor(manifest, threeLabels)
    // At the first stop the playhead has passed "intro" and nothing after it.
    expect(currentLabel(started)).toBe("intro")

    await advanceVn(started)
    expect(currentLabel(started)).toBe("middle")

    await advanceVn(started)
    expect(currentLabel(started)).toBe("end")
  })

  it("marks nothing before the first label", async () => {
    // A story whose first label is deep in spends its opening before any label, which is a real
    // state and not an error: nothing is marked until the playhead passes one.
    const started = await startEditor(
      manifest,
      `story:
  - Before the first label
  - label: deep
  - After it
`
    )
    expect(labelTexts(started)).toEqual([["deep", "line 3"]])
    expect(currentLabel(started)).toBe(null)

    await advanceVn(started)
    expect(currentLabel(started)).toBe("deep")
  })

  it("shows the empty state for a script with no labels", async () => {
    const started = await startEditor(
      manifest,
      `story:
  - Just a line
`
    )
    expect(labelRows(started)).toEqual([])
    expect(started.labelPanelRoot.querySelector(".vn-label-empty")?.textContent).toBe("This script has no labels.")
  })

  it("adds a row when a reparse adds a label - and not before it", async () => {
    const started = await startEditor(
      manifest,
      `story:
  - Opening line
`
    )
    expect(labelRows(started)).toEqual([])

    // The list is as fresh as the last parse: typing a label into the buffer changes nothing on
    // screen until the script is reparsed.
    typeScript(
      started,
      `story:
  - label: intro
  - Opening line
`
    )
    expect(labelRows(started)).toEqual([])

    // The gutter click reloads the dirty buffer - the reparse an author's edit gets - and the panel
    // redraws off the new parse.
    clickGutter(started, 2)
    await settle()
    expect(labelTexts(started)).toEqual([["intro", "line 2"]])
  })

  it("a long label name truncates instead of stretching the panel past the column", async () => {
    const started = await startEditor(
      manifest,
      `story:
  - label: a-label-name-long-enough-to-push-a-280px-column-wider-than-the-stage
  - Opening line
`
    )
    // The row's own ellipsis only works if every ancestor up to the fixed 280px column constrains
    // the width: a flex item's automatic minimum size is its min-content width unless `min-width: 0`
    // says otherwise, and a long name is exactly the min-content that grows the panel sideways.
    const panel = started.labelPanelRoot.querySelector<HTMLElement>(".vn-label-panel")
    expect(panel?.getBoundingClientRect().width).toBeLessThanOrEqual(280)
    const name = started.labelPanelRoot.querySelector<HTMLElement>(".vn-label-name")
    expect(name?.scrollWidth).toBeGreaterThan(name?.clientWidth ?? 0)
  })

  it("a refused replay speaks through the message callback, with the player left where it was", async () => {
    const started = await startEditor(manifest, decisionBeforeLabel)
    const messages: string[] = []
    started.editor.onJumpRefusedCallbacks.push((message) => messages.push(message))
    expect(textBoxText(started.root)).toBe("Opening line")

    // Replay mode is the default, and the recorded path answers no decisions, so the walk stops at
    // the decision - short of the label - and the refusal says so. The gutter marker is the same
    // news; this is the out-loud half, which is what an author looking at the panel can see.
    await clickLabel(started, "later")
    expect(messages).toEqual([expect.stringContaining("A replay never reaches this line")])
    expect(textBoxText(started.root)).toBe("Opening line")
  })

  it("direct mode jumps past the decision and reports nothing", async () => {
    const started = await startEditor(manifest, decisionBeforeLabel)
    const messages: string[] = []
    started.editor.onJumpRefusedCallbacks.push((message) => messages.push(message))
    started.editor.setJumpMode("direct")

    await clickLabel(started, "later")
    expect(messages).toEqual([])
    // A direct jump lands on the first stop at or after the label, which is the line after it.
    expect(textBoxText(started.root)).toBe("After the decision")
  })
})
