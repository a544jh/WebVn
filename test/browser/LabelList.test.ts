import { afterEach, describe, expect, it, vi } from "vitest"
import { userEvent } from "vitest/browser"
import { wireJumpRefusal } from "../../src/sessionTools"
import {
  advanceVn,
  blurEditor,
  clickGutter,
  decisionItems,
  editorTab,
  markedLines,
  playheadLines,
  settle,
  startEditor,
  StartedEditor,
  textBoxText,
  typeScript,
  waitFor,
} from "../helpers/vnHarness"

// A label is not a stop, so clicking one parks the playhead on the first line after it.

const manifest = `
formatVersion: 1
id: label-list-panel
title: Label List
`

const threeLabels = `story:
  - label: intro
  - Opening line
  - label: middle
  - Middle line
  - label: end
  - Closing line
`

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

const currentLabel = (started: StartedEditor): string | null => {
  const row = started.labelPanelRoot.querySelector<HTMLElement>(".vn-label-row.vn-label-current")
  return row === null ? null : row.dataset.vnLabel ?? null
}

const labelRow = (started: StartedEditor, name: string): HTMLElement => {
  const row = labelRows(started).find((r) => r.dataset.vnLabel === name)
  if (row === undefined) throw new Error(`no label row for ${name}`)
  return row
}

const clickLabel = async (started: StartedEditor, name: string): Promise<void> => {
  labelRow(started, name).click()
  // The editor draws the playhead marker in a task of its own, after the click's render has landed.
  await settle()
}

// Press, focus change, release. `clickLabel` skips the editor's blur, which comes in the middle.
const mouseLabel = async (started: StartedEditor, name: string): Promise<void> => {
  await userEvent.click(labelRow(started, name))
  await settle()
}

const focusScript = (started: StartedEditor): Promise<void> =>
  userEvent.click(started.editorRoot.querySelector(".CodeMirror-lines") as HTMLElement)

const list = (started: StartedEditor): HTMLElement =>
  started.labelPanelRoot.querySelector(".vn-label-list") as HTMLElement

const refusals = (started: StartedEditor): (string | null)[] => {
  const heard: (string | null)[] = []
  started.editor.onJumpRefusalCallbacks.push((refusal) => heard.push(refusal))
  return heard
}

afterEach(() => {
  vi.restoreAllMocks()
})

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
    expect(textBoxText(started.root)).toBe("Opening line")
    expect(playheadLines(started.editorRoot)).toEqual([3])

    await clickLabel(started, "middle")
    expect(textBoxText(started.root)).toBe("Middle line")
    expect(playheadLines(started.editorRoot)).toEqual([5])
  })

  it("marks the label the playhead is inside, and the mark moves as the story advances", async () => {
    const started = await startEditor(manifest, threeLabels)
    expect(currentLabel(started)).toBe("intro")

    await advanceVn(started)
    expect(currentLabel(started)).toBe("middle")

    await advanceVn(started)
    expect(currentLabel(started)).toBe("end")
  })

  it("marks nothing before the first label", async () => {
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

    typeScript(
      started,
      `story:
  - label: intro
  - Opening line
`
    )
    expect(labelRows(started)).toEqual([])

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
    const panel = started.labelPanelRoot.querySelector<HTMLElement>(".vn-label-panel")
    expect(panel?.getBoundingClientRect().width).toBeLessThanOrEqual(280)
    const name = started.labelPanelRoot.querySelector<HTMLElement>(".vn-label-name")
    expect(name?.scrollWidth).toBeGreaterThan(name?.clientWidth ?? 0)
  })

  it("a refused replay speaks through the message callback, with the player left where it was", async () => {
    const started = await startEditor(manifest, decisionBeforeLabel)
    const messages: (string | null)[] = []
    started.editor.onJumpRefusalCallbacks.push((refusal) => messages.push(refusal))
    expect(textBoxText(started.root)).toBe("Opening line")

    await clickLabel(started, "later")
    expect(messages).toEqual([expect.stringContaining("A replay never reaches this line")])
    expect(textBoxText(started.root)).toBe("Opening line")
  })

  it("direct mode jumps past the decision and reports nothing", async () => {
    const started = await startEditor(manifest, decisionBeforeLabel)
    const messages: (string | null)[] = []
    started.editor.onJumpRefusalCallbacks.push((refusal) => messages.push(refusal))
    started.editor.setJumpMode("direct")

    await clickLabel(started, "later")
    expect(messages).toEqual([])
    expect(textBoxText(started.root)).toBe("After the decision")
  })
})

describe("a click on a label while the script is being edited", () => {
  it("lands the first time, with the focus in the editor", async () => {
    const started = await startEditor(manifest, threeLabels)
    await focusScript(started)

    await mouseLabel(started, "end")
    expect(textBoxText(started.root)).toBe("Closing line")
  })

  it("lands when leaving the editor puts a new row in above the one clicked", async () => {
    const started = await startEditor(manifest, threeLabels)
    await focusScript(started)
    typeScript(started, threeLabels.replace("  - label: middle", "  - label: added\n  - Added line\n  - label: middle"))

    await mouseLabel(started, "middle")
    expect(textBoxText(started.root)).toBe("Middle line")
    expect(labelTexts(started).map(([name]) => name)).toEqual(["intro", "added", "middle", "end"])
  })

  it("finds the label where the edited text has it, not where the last parse did", async () => {
    const started = await startEditor(manifest, threeLabels)
    typeScript(started, threeLabels.replace("  - label: middle", "  - Added one\n  - Added two\n  - label: middle"))

    await clickLabel(started, "middle")
    expect(textBoxText(started.root)).toBe("Middle line")
  })

  it("goes nowhere for a label the edit took away, and shows the edited story", async () => {
    const started = await startEditor(manifest, threeLabels)
    typeScript(started, threeLabels.replace("middle", "renamed").replace("Opening line", "Edited line"))

    await clickLabel(started, "middle")
    expect(textBoxText(started.root)).toBe("Edited line")
    expect(labelTexts(started).map(([name]) => name)).toEqual(["intro", "renamed", "end"])
  })
})

describe("the label list across renders", () => {
  const many = "story:\n" + Array.from({ length: 30 }, (_, n) => `  - label: l${n}\n  - Line ${n}\n`).join("")

  it("keeps its scroll position, its focus and its rows", async () => {
    const started = await startEditor(manifest, many)
    list(started).scrollTop = 400
    const row = labelRow(started, "l20")
    row.focus({ preventScroll: true })

    await clickLabel(started, "l20")
    await advanceVn(started)

    expect(currentLabel(started)).toBe("l21")
    expect(list(started).scrollTop).toBe(400)
    expect(labelRow(started, "l20")).toBe(row)
    expect(document.activeElement).toBe(row)
  })

  it("follows a reparse that adds, removes and reorders labels", async () => {
    const started = await startEditor(manifest, threeLabels)
    const end = labelRow(started, "end")
    typeScript(
      started,
      `story:
  - label: end
  - Closing line
  - label: new
  - New line
  - label: intro
  - Opening line
`
    )
    clickGutter(started, 5)
    expect(labelTexts(started)).toEqual([
      ["end", "line 2"],
      ["new", "line 4"],
      ["intro", "line 6"],
    ])
    expect(currentLabel(started)).toBe("new")
    expect(labelRow(started, "end")).toBe(end)
  })

  it("does not rebuild its rows on every frame of a story that loops", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const started = await startEditor(
      manifest,
      `story:
  - one
  - label: loop
  - jump: loop
  - label: after
  - two
`
    )
    let rebuilt = 0
    const observer = new MutationObserver((records) => (rebuilt += records.length))
    observer.observe(started.labelPanelRoot, { childList: true, subtree: true })

    started.renderer.advance()
    await waitFor("the Story error", () => started.root.querySelector(".vn-stage-dialog") !== null)
    await settle()
    observer.disconnect()
    expect(rebuilt).toBe(0)
  })
})

describe("a refused replay jump", () => {
  const branches = `story:
  - Opening line
  - decision:
    - Go left:
        jump: left
    - Go right:
        jump: right
  - label: left
  - Left line
  - jump: end
  - label: right
  - Right line
  - label: end
  - Closing line
`
  const decide = async (started: StartedEditor, option: number): Promise<void> => {
    started.renderer.advance()
    await waitFor("the decision", () => decisionItems(started.root).length > 0)
    started.renderer.makeDecision(option)
    await waitFor("a line after the decision", () => started.player.state.decision === null)
    await settle()
  }

  it("is what a label in the branch not taken gets, rather than the branch that was", async () => {
    const started = await startEditor(manifest, branches)
    const heard = refusals(started)
    await decide(started, 1)
    const state = started.player.state

    await clickLabel(started, "left")
    expect(started.player.state).toBe(state)
    expect(heard).toEqual([
      "A replay never reaches this line: this playthrough does not pass it. A direct jump still goes here",
    ])
    expect(markedLines(started.editorRoot).map(({ line }) => line)).toEqual([8])
  })

  it("is over once a jump gets there, in the gutter as well as out loud", async () => {
    const started = await startEditor(manifest, decisionBeforeLabel)
    const heard = refusals(started)
    await clickLabel(started, "later")
    expect(editorTab(started.editorRoot, "script").classList).toContain("vn-editor-tab-warning")

    started.editor.setJumpMode("direct")
    await clickLabel(started, "later")
    expect(textBoxText(started.root)).toBe("After the decision")
    expect(heard).toEqual([expect.stringContaining("A replay never reaches this line"), null])
    expect(markedLines(started.editorRoot)).toEqual([])
    expect(editorTab(started.editorRoot, "script").classList).not.toContain("vn-editor-tab-warning")
  })

  it("gives back the warning its line already had", async () => {
    const started = await startEditor(manifest, decisionBeforeLabel + "  - label: later\n  - The end\n")
    const duplicate = markedLines(started.editorRoot)
    expect(duplicate).toEqual([
      expect.objectContaining({ line: 8, message: "Label later is already defined at line 6." }),
    ])

    clickGutter(started, 8)
    expect(markedLines(started.editorRoot)).toEqual([
      expect.objectContaining({ line: 8, message: expect.stringContaining("A replay never reaches this line") }),
    ])

    started.editor.setJumpMode("direct")
    clickGutter(started, 8)
    expect(markedLines(started.editorRoot)).toEqual(duplicate)
  })

  it("is not reported for leaving the editor", async () => {
    const lines = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, n) => `  - Line ${from + n}\n`).join("")
    const started = await startEditor(manifest, "story:\n" + lines(2, 12))
    const heard = refusals(started)
    for (let n = 0; n < 8; n++) await advanceVn(started)
    expect(textBoxText(started.root)).toBe("Line 10")

    typeScript(
      started,
      `story:
${lines(2, 3)}  - decision:
    - Go on:
        jump: on
  - label: on
${lines(4, 12)}`
    )
    await blurEditor(started)

    expect(started.player.startingState.commands).toHaveLength(13)
    expect(heard).toEqual([])
    expect(markedLines(started.editorRoot)).toEqual([])
  })

  it("takes its own message off the session's message line, and nobody else's", async () => {
    const started = await startEditor(manifest, decisionBeforeLabel)
    const message = document.createElement("span")
    wireJumpRefusal(started.editor, message)

    await clickLabel(started, "later")
    expect(message.textContent).toContain("A replay never reaches this line")
    started.editor.setJumpMode("direct")
    await clickLabel(started, "later")
    expect(message.textContent).toBe("")

    started.player.undo()
    started.editor.setJumpMode("replay")
    await clickLabel(started, "later")
    message.textContent = "Exported story.webvn.zip"
    started.editor.setJumpMode("direct")
    await clickLabel(started, "later")
    expect(message.textContent).toBe("Exported story.webvn.zip")
  })
})

describe("a replay that meets a jump to a label the story does not have", () => {
  const typo = `story:
  - One
  - jump: c
  - label: b
  - Bee
  - label: c
  - Sea
  - jump: typo
  - label: last
  - Last
`
  const message =
    'A replay never reaches this line: on the way the story jumps to "typo", a label it does not have. ' +
    "A direct jump still goes here"

  it.each([
    ["past that jump", "last", 9],
    ["the story skips, with that jump further on", "b", 4],
  ])("refuses a label %s, and names the missing one", async (_, name, line) => {
    const started = await startEditor(manifest, typo)
    const heard = refusals(started)
    const state = started.player.state

    await clickLabel(started, name)
    expect(started.player.state).toBe(state)
    expect(heard).toEqual([message])
    expect(markedLines(started.editorRoot)).toContainEqual(expect.objectContaining({ line, message }))

    started.editor.setJumpMode("direct")
    await clickLabel(started, name)
    expect(heard).toEqual([message, null])
    expect(markedLines(started.editorRoot).map((mark) => mark.line)).toEqual([8])
    expect(currentLabel(started)).toBe(name)
  })

  it("shows the edited story when the editor is left, as far as it still goes", async () => {
    const started = await startEditor(manifest, "story:\n  - One\n  - Two\n  - Three\n")
    const heard = refusals(started)
    await advanceVn(started)
    await advanceVn(started)
    expect(textBoxText(started.root)).toBe("Three")

    typeScript(started, typo)
    await blurEditor(started)
    expect(textBoxText(started.root)).toBe("Sea")
    expect(labelTexts(started).map(([name]) => name)).toEqual(["b", "c", "last"])
    expect(heard).toEqual([])
  })
})
