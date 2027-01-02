import { describe, expect, it } from "vitest"
import { blurEditor, servedAssets, StartedEditor, startEditor, typeManifest, waitFor } from "../helpers/vnHarness"

const SCRIPT = "story:\n  - A line.\n"

const MANIFEST = `formatVersion: 1
id: asset-panel-suite
title: Asset Panel Suite
backgrounds:
  cliffs: a.png
  jetty: b.png
audioAssets:
  waves: sfx/bigthump.ogg
actors:
  A1:
    sprites:
      idle: idle.png
`

const groupHeaders = (started: StartedEditor): string[] =>
  [...started.panelRoot.querySelectorAll(".vn-asset-group")].map(
    (header) => (header.querySelector(".vn-asset-group-name") as HTMLElement).textContent ?? ""
  )

const rowKeys = (started: StartedEditor): string[] =>
  [...started.panelRoot.querySelectorAll(".vn-asset-row")].map((row) => (row as HTMLElement).dataset.vnAsset ?? "")

const row = (started: StartedEditor, key: string): HTMLElement =>
  started.panelRoot.querySelector(`.vn-asset-row[data-vn-asset="${key}"]`) as HTMLElement

const header = (started: StartedEditor, key: string): HTMLElement =>
  started.panelRoot.querySelector(`.vn-asset-group[data-vn-asset-group="${key}"]`) as HTMLElement

const fileOf = (elem: HTMLElement): string =>
  (elem.querySelector(".vn-asset-file") as HTMLElement | null)?.textContent ?? ""

const inkOf = (elem: Element): string => getComputedStyle(elem).color

const ORANGE = "rgb(255, 165, 0)"

describe("the asset panel", () => {
  it("draws the manifest's three groups and the ids under them", async () => {
    const started = await startEditor(MANIFEST, SCRIPT, { resolver: servedAssets() })

    expect(groupHeaders(started)).toEqual(["Backgrounds", "Audio", "Actors", "A1"])
    expect(rowKeys(started)).toEqual([
      "backgrounds/cliffs",
      "backgrounds/jetty",
      "audioAssets/waves",
      "actors/A1/sprites/idle",
    ])
    expect((row(started, "backgrounds/cliffs").querySelector(".vn-asset-id") as HTMLElement).textContent).toBe("cliffs")
    expect(fileOf(row(started, "backgrounds/cliffs"))).toBe("a.png")
  })

  it("says how much is under each header, so a folded group still says how much it is hiding", async () => {
    const started = await startEditor(MANIFEST, SCRIPT, { resolver: servedAssets() })

    const counts = [...started.panelRoot.querySelectorAll(".vn-asset-group-count")].map((span) => span.textContent)
    expect(counts).toEqual(["2", "1", "1", "1"])
  })

  it("folds a group away and back, and keeps the fold across a redraw", async () => {
    const started = await startEditor(MANIFEST, SCRIPT, { resolver: servedAssets() })

    header(started, "backgrounds").click()
    expect(header(started, "backgrounds").getAttribute("aria-expanded")).toBe("false")
    expect(rowKeys(started)).toEqual(["audioAssets/waves", "actors/A1/sprites/idle"])

    typeManifest(started, MANIFEST + "  A2:\n    sprites:\n      idle: idle.png\n")
    await blurEditor(started)
    await waitFor("the new actor to be drawn", () => groupHeaders(started).includes("A2"))
    expect(header(started, "backgrounds").getAttribute("aria-expanded")).toBe("false")

    header(started, "backgrounds").click()
    expect(rowKeys(started)).toContain("backgrounds/cliffs")
  })

  it("redraws when an adopted manifest declares something new", async () => {
    const started = await startEditor(MANIFEST, SCRIPT, { resolver: servedAssets() })

    typeManifest(started, MANIFEST.replace("  jetty: b.png\n", "  jetty: b.png\n  lamp: b.png\n"))
    await blurEditor(started)

    await waitFor("the new background to be drawn", () => rowKeys(started).includes("backgrounds/lamp"))
    expect(fileOf(row(started, "backgrounds/lamp"))).toBe("b.png")
  })

  it("keeps the last manifest that parsed on screen, and says that is what it is showing", async () => {
    const started = await startEditor(MANIFEST, SCRIPT, { resolver: servedAssets() })
    expect(started.panelRoot.querySelector(".vn-asset-panel-stale")).toBeNull()

    typeManifest(started, "formatVersion: 1\nid: asset-panel-suite\ntitle: [\n")
    await blurEditor(started)

    await waitFor(
      "the panel to say it is stale",
      () => started.panelRoot.querySelector(".vn-asset-panel-stale") !== null
    )
    expect(rowKeys(started)).toContain("backgrounds/cliffs")
    expect((started.panelRoot.querySelector(".vn-asset-panel-stale") as HTMLElement).textContent).toBe(
      "the last manifest that parsed"
    )
  })

  it("goes orange on a declared file that is not there, and on its group header", async () => {
    const started = await startEditor(MANIFEST.replace("jetty: b.png", "jetty: storm.png"), SCRIPT, {
      resolver: servedAssets(),
    })

    await waitFor("the missing file to be reported", () =>
      row(started, "backgrounds/jetty").classList.contains("vn-asset-missing")
    )

    const missing = row(started, "backgrounds/jetty")
    expect(inkOf(missing.querySelector(".vn-asset-file") as Element)).toBe(ORANGE)
    expect((missing.querySelector(".vn-asset-note") as HTMLElement).textContent).toBe("file missing")
    expect(inkOf(header(started, "backgrounds"))).toBe(ORANGE)

    const present = row(started, "backgrounds/cliffs")
    expect(present.classList.contains("vn-asset-missing")).toBe(false)
    expect(inkOf(present.querySelector(".vn-asset-file") as Element)).not.toBe(ORANGE)
  })

  it("carries a missing sprite's orange up through its actor to the Actors group", async () => {
    const started = await startEditor(MANIFEST.replace("idle: idle.png", "idle: worried.png"), SCRIPT, {
      resolver: servedAssets(),
    })

    await waitFor("the missing sprite to be reported", () =>
      row(started, "actors/A1/sprites/idle").classList.contains("vn-asset-missing")
    )
    expect(inkOf(header(started, "actors/A1"))).toBe(ORANGE)
    expect(inkOf(header(started, "actors"))).toBe(ORANGE)
  })

  it("shows the empty state for a project straight out of mintProject", async () => {
    const started = await startEditor("formatVersion: 1\nid: asset-panel-empty\ntitle: Empty\n", SCRIPT)

    expect(started.panelRoot.querySelectorAll(".vn-asset-group")).toHaveLength(0)
    expect((started.panelRoot.querySelector(".vn-asset-empty") as HTMLElement).textContent).toBe(
      "Nothing declared yet.Add a file, or write it into manifest.yaml."
    )
  })

  it("does not draw the engine's own actors", async () => {
    const started = await startEditor(MANIFEST, SCRIPT, { resolver: servedAssets() })
    expect(groupHeaders(started)).not.toContain("default")
    expect(groupHeaders(started)).not.toContain("narrator")
  })

  it("keeps the panel bounded by the column and scrolls a list too long for it", async () => {
    const many = Array.from({ length: 80 }, (_, n) => `  bg${n}: a.png`).join("\n")
    const started = await startEditor(MANIFEST.replace("  jetty: b.png", `  jetty: b.png\n${many}`), SCRIPT, {
      resolver: servedAssets(),
    })
    const panel = started.panelRoot.querySelector(".vn-asset-panel") as HTMLElement
    const list = started.panelRoot.querySelector(".vn-asset-list") as HTMLElement

    expect(rowKeys(started).length).toBeGreaterThan(80)
    expect(panel.offsetHeight).toBe(520)
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
    expect(panel.scrollHeight).toBe(panel.clientHeight)
    const add = started.panelRoot.querySelector(".vn-asset-add") as HTMLElement
    expect(add.offsetTop + add.offsetHeight).toBeLessThanOrEqual(panel.offsetTop + 520)
  })

  it("draws nothing once it is stopped, whatever the editor goes on reporting", async () => {
    const started = await startEditor(MANIFEST, SCRIPT, { resolver: servedAssets() })
    started.assetPanel.stop()
    expect(started.panelRoot.children).toHaveLength(0)

    typeManifest(started, MANIFEST + "  A2:\n    sprites:\n      idle: idle.png\n")
    await blurEditor(started)
    expect(started.panelRoot.children).toHaveLength(0)
  })
})
