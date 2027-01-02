import { describe, expect, it } from "vitest"
import { seedState } from "../../src/core/manifest"
import { ErrorLevel } from "../../src/core/commands/Parser"
import { ADVTextBox } from "../../src/core/state"
import { YamlParser } from "../../src/yamlParser/YamlParser"
import { TEST_MANIFEST } from "../helpers/testManifest"

const MANIFEST = { ...TEST_MANIFEST, actors: { A1: {} } }

const parse = (yaml: string) => YamlParser.parseStory(yaml, MANIFEST)

describe("YamlParser anchors and aliases", () => {
  it("expands an alias into the command its anchor holds", () => {
    const [state, errors] = parse(`
anchor: &greeting
  A1: "Hello from the anchor"

story:
  - *greeting
`)
    expect(errors).toEqual([])
    expect(state.commands).toHaveLength(1)

    const textBox = state.commands[0].apply(seedState(MANIFEST)).animatableState.text as ADVTextBox
    expect(textBox.textNodes[0].text).toBe("Hello from the anchor")
    expect(textBox.nameTag?.name).toBe("A1")
  })

  it("reports errors where the alias is used, not where the anchor is defined", () => {
    const [, errors] = parse(`
anchor: &bad
  ugh: not a command

story:
  - *bad
`)
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toContain("ugh is not a recognized command")
    expect(errors[0].location.startLine).toBe(6)
  })

  it("reports an alias with no matching anchor", () => {
    const [state, errors] = parse(`
story:
  - *missing
`)
    expect(state.commands).toHaveLength(0)
    expect(errors).toHaveLength(1)
    expect(errors[0].level).toBe(ErrorLevel.ERROR)
    expect(errors[0].message).toContain("missing")
  })
})

describe("YamlParser multi-document input", () => {
  it("refuses a stream of more than one document rather than taking the first", () => {
    const [, errors] = parse(`
story:
  - First line
---
story:
  - Second line
`)
    expect(errors.map((e) => e.message)).toContain("A script is a single YAML document.")
  })

  it("does not mistake a --- inside a line for a document separator", () => {
    const [state, errors] = parse(`
story:
  - "a line with --- in it"
`)
    expect(errors).toEqual([])
    expect(state.commands).toHaveLength(1)
  })
})

describe("YamlParser duplicate labels", () => {
  it("returns a playable story and reports the duplicate at its own line", () => {
    const [state, errors] = parse(`
story:
  - label: start
  - first
  - label: start
  - second
`)
    expect(state.labels).toEqual({ start: 0 })
    expect(errors).toHaveLength(1)
    expect(errors[0].level).toBe(ErrorLevel.WARNING)
    expect(errors[0].message).toContain("Label start is already defined at line 3.")
    expect(errors[0].location.startLine).toBe(5)
  })
})

describe("YamlParser labels named after Object.prototype members", () => {
  it("treats them as ordinary names", () => {
    const [state, errors] = parse(`
story:
  - label: constructor
  - first
  - label: toString
  - second
`)
    expect(errors).toEqual([])
    expect(state.labels["constructor"]).toBe(0)
    expect(state.labels["toString"]).toBe(2)
  })
})
