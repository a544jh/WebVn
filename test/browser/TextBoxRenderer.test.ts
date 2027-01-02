import { describe, expect, it } from "vitest"
import { VnManifest } from "../../src/core/manifest"
import { nameTag, sleep, startVn, textBoxText } from "../helpers/vnHarness"

const MANIFEST: VnManifest = {
  id: "textbox",
  title: "Text Box",
  actors: { A1: { name: "Ada" } },
  backgrounds: {},
  audioAssets: {},
}

const script = `
story:
  - A1: "first line"
  - A1: "second line"
`

describe("the ADV text box under overlapping renders", () => {
  it("lands in one step, so unanimated renders issued in the same turn do not stack their text", async () => {
    const { root, renderer } = await startVn(script, { manifest: MANIFEST })

    renderer.render(false)
    renderer.render(false)
    renderer.render(false)
    await sleep(300)

    expect(textBoxText(root)).toBe("first line")
    expect(nameTag(root)?.textContent).toBe("Ada")
  })
})
