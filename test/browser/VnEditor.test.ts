import { describe, expect, it } from "vitest"
import {
  blurEditor,
  clickGutter,
  editorTab,
  errorMarkers,
  markedLines,
  nameTag,
  advanceVn,
  nextStop,
  playheadLines,
  settle,
  startEditor,
  StartedEditor,
  textBoxText,
  typeManifest,
  typeScript,
} from "../helpers/vnHarness"

const manifestWith = (id: string, actorName: string) => `
formatVersion: 1
id: ${id}
title: A Test Story

actors:
  A1:
    name: ${actorName}
`

const script = `
story:
  - A1: "a line"
`

const started = () => startEditor(manifestWith("first-id", "Original"), script)

// Waits for the editor's own signal, because a missing file's error event takes an unpredictable time.
// Registered before the edit, so the one it hears is this adoption's.
const adopt = async (editor: StartedEditor, manifestText: string): Promise<void> => {
  const settled = new Promise<void>((resolve) => editor.editor.onManifestSettledCallbacks.push(() => resolve()))
  typeManifest(editor, manifestText)
  await blurEditor(editor)
  await settled
}

const tabState = (vn: StartedEditor, buffer: "script" | "manifest"): "error" | "warning" | "clean" => {
  const classes = editorTab(vn.editorRoot, buffer).classList
  if (classes.contains("vn-editor-tab-error")) return "error"
  if (classes.contains("vn-editor-tab-warning")) return "warning"
  return "clean"
}

const manifestTabState = (vn: StartedEditor) => tabState(vn, "manifest")

describe("the script tab", () => {
  it("is clean for a script that parses", async () => {
    const vn = await started()

    expect(tabState(vn, "script")).toBe("clean")
  })

  it("goes orange for a reference the manifest does not answer, and clears when the manifest declares it", async () => {
    const vn = await startEditor(manifestWith("first-id", "Original"), `story:\n  - Ghost: "who am I"\n`)

    expect(tabState(vn, "script")).toBe("warning")
    expect(markedLines(vn.editorRoot)).toEqual([
      { line: 2, message: "No actor is declared as Ghost", color: "rgb(255, 165, 0)" },
    ])

    await adopt(
      vn,
      `${manifestWith("first-id", "Original")}
  Ghost:
    name: A Ghost
`
    )

    expect(tabState(vn, "script")).toBe("clean")
  })

  it("goes red for a script that could not be built at all", async () => {
    const vn = await startEditor(manifestWith("first-id", "Original"), `nothing: here\n`)

    expect(tabState(vn, "script")).toBe("error")
  })
})

describe("adopting a manifest", () => {
  it("makes the script mean the new manifest's actors", async () => {
    const vn = await started()
    expect(nameTag(vn.root)?.textContent).toBe("Original")

    await adopt(vn, manifestWith("first-id", "Renamed"))

    expect(nameTag(vn.root)?.textContent).toBe("Renamed")
  })

  it("keeps the last valid manifest when the edit does not parse", async () => {
    const vn = await started()
    await adopt(vn, "formatVersion: 1\nid: no-title-here\n")

    expect(nameTag(vn.root)?.textContent).toBe("Original")
    expect(vn.editor.isManifestValid()).toBe(false)
    expect(errorMarkers(vn.editorRoot).length).toBeGreaterThan(0)
    expect(manifestTabState(vn)).toBe("error")
  })

  it("is not sticky - a valid edit after an invalid one is adopted normally", async () => {
    const vn = await started()
    await adopt(vn, "formatVersion: 1\nid: no-title-here\n")
    await adopt(vn, manifestWith("first-id", "Recovered"))

    expect(nameTag(vn.root)?.textContent).toBe("Recovered")
    expect(vn.editor.isManifestValid()).toBe(true)
    expect(manifestTabState(vn)).toBe("clean")
  })

  it("does nothing on a blur that edited nothing", async () => {
    const vn = await started()
    let renders = 0
    vn.renderer.onRenderCallbacks.push(() => renders++)

    editorTab(vn.editorRoot, "manifest").click()
    await blurEditor(vn)
    await settle()

    expect(renders).toBe(0)
  })

  it("marks the tab in orange for a declared file that is not there, without calling it invalid", async () => {
    const vn = await started()

    await adopt(
      vn,
      `${manifestWith("first-id", "Original")}
backgrounds:
  nowhere: no-such-file.png
`
    )

    expect(vn.editor.isManifestValid()).toBe(true)
    expect(manifestTabState(vn)).toBe("warning")
    expect(nameTag(vn.root)?.textContent).toBe("Original")
  })

  it("marks the declaring line for a file that is not there, not just the tab", async () => {
    const vn = await started()
    const manifest = `${manifestWith("first-id", "Original")}
backgrounds:
  nowhere: no-such-file.png
`
    await adopt(vn, manifest)

    const marked = markedLines(vn.editorRoot)
    expect(marked).toHaveLength(1)
    expect(marked[0].message).toContain("backgrounds/no-such-file.png")
    expect(marked[0].line).toBe(manifest.split("\n").findIndex((l) => l.includes("no-such-file")) + 1)
    expect(marked[0].color).toBe("rgb(255, 165, 0)")
  })

  it("says unadopted, not missing-file, when a broken edit lands on top of a missing file", async () => {
    const vn = await started()
    await adopt(
      vn,
      `${manifestWith("first-id", "Original")}
backgrounds:
  nowhere: no-such-file.png
`
    )
    expect(manifestTabState(vn)).toBe("warning")

    await adopt(vn, "formatVersion: 1\nid: no-title-here\n")

    expect(manifestTabState(vn)).toBe("error")
  })

  it("clears a missing-file marker once the declaration is fixed", async () => {
    const vn = await started()
    await adopt(
      vn,
      `${manifestWith("first-id", "Original")}
backgrounds:
  nowhere: no-such-file.png
`
    )
    expect(markedLines(vn.editorRoot)).toHaveLength(1)

    await adopt(vn, manifestWith("first-id", "Original"))

    expect(markedLines(vn.editorRoot)).toEqual([])
    expect(manifestTabState(vn)).toBe("clean")
  })

  it("writes later saves under the adopted id", async () => {
    const vn = await started()
    await adopt(vn, manifestWith("renamed-id", "Original"))

    vn.root.click()
    await settle()

    expect(localStorage.getItem("vn-save-renamed-id")).not.toBe(null)
    expect(localStorage.getItem("vn-save-first-id")).toBe(null)
  })
})

describe("reparsing on blur", () => {
  const manifest = `
formatVersion: 1
id: reparse-test
title: A Test Story
`

  const script = `
story:
  - "First line"
  - "Second line"
  - "Third line"
`

  const broken = `
story:
  - "First line"
  -- Hello, This is WebVn - A fast visual novel engine for the modern web.
  - "Third line"
`

  const readToTheEnd = async (vn: StartedEditor): Promise<void> => {
    for (let i = 0; i < 2; i++) {
      const stop = nextStop(vn.renderer, vn.player)
      vn.renderer.advance()
      await stop
    }
  }

  it("repaints where the reload landed, even with no command on the line", async () => {
    const vn = await startEditor(manifest, script)
    await readToTheEnd(vn)
    expect(textBoxText(vn.root)).toBe("Third line")

    typeScript(vn, broken)
    await blurEditor(vn)

    expect(vn.player.state.commands).toHaveLength(1)
    expect(vn.player.state.commandIndex).toBe(1)
    expect(textBoxText(vn.root)).toBe("First line")
  })

  it("leaves a clicked blank line alone when there was nothing to reparse", async () => {
    const vn = await startEditor(manifest, script)
    await readToTheEnd(vn)
    let renders = 0
    vn.renderer.onRenderCallbacks.push(() => renders++)

    clickGutter(vn, 1)
    await settle()

    expect(renders).toBe(0)
    expect(vn.player.state.commandIndex).toBe(3)
    expect(textBoxText(vn.root)).toBe("Third line")
  })
})

describe("the playhead", () => {
  const stops = "story:\n  - label: start\n  - one\n  - two\n"
  const boot = () => startEditor(manifestWith("playhead", "Keeper"), stops)

  it("is on the stop a load lands on, by the time the stop is reached", async () => {
    const vn = await boot()
    expect(playheadLines(vn.editorRoot)).toEqual([3])
  })

  it("follows an advance to the next stop", async () => {
    const vn = await boot()
    await advanceVn(vn)
    expect(playheadLines(vn.editorRoot)).toEqual([4])
  })
})
