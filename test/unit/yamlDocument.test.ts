import { describe, expect, it } from "vitest"
import { splitDocuments } from "../../src/yamlParser/yamlDocument"

const manifest = `# A leading comment.
formatVersion: 1
id: a-story
`

const script = `story:
  - First line
`

describe("splitDocuments", () => {
  it("splits a two-document stream back into its parts", () => {
    expect(splitDocuments(manifest + "---\n" + script)).toEqual([manifest, script])
  })

  it("keeps a comment that sits above the first document", () => {
    expect(splitDocuments(manifest + "---\n" + script)[0]).toContain("# A leading comment.")
  })

  it("returns a single-document stream as one part", () => {
    expect(splitDocuments(script)).toEqual([script])
  })

  it("does not split on a --- that is inside a value", () => {
    const inline = `story:
  - "a line with --- in it"
`
    expect(splitDocuments(inline)).toEqual([inline])
  })
})
