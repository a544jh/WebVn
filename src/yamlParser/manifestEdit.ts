import { isMap, stringify } from "yaml"
import { SourceLocation } from "../core/commands/Parser"
import { AssetDeclaration } from "../core/manifest"
import { composeDocuments } from "./yamlDocument"
import { declarationLocation } from "./parseManifest"

// Edits manifest.yaml as text. The parser only finds the lines, because a round trip through it would
// lose the author's comments. An edit that cannot be a clean line splice is refused.

export type ManifestEdit =
  | { readonly kind: "edited"; readonly text: string }
  | { readonly kind: "refused"; readonly problem: string }

const FLOW_DOCUMENT =
  "manifest.yaml is written on one line, so there is nowhere to insert a declaration without rewriting it."

const NOT_A_MAPPING = "manifest.yaml is not a mapping, so it declares nothing to insert a declaration into."

// Innermost group first: the entry goes into the first that exists, and the levels below are created.
const targets = (declaration: AssetDeclaration): (string | number)[][] => {
  switch (declaration.kind) {
    case "background":
      return [["backgrounds"]]
    case "audio":
      return [["audioAssets"]]
    case "sprite":
      return [["actors", declaration.actor, "sprites"], ["actors", declaration.actor], ["actors"]]
  }
}

// What to write under `targets(declaration)[depth]`.
const nested = (declaration: AssetDeclaration, depth: number): unknown => {
  const entry = { [declaration.id]: declaration.file }
  if (declaration.kind !== "sprite") return entry
  if (depth === 0) return entry
  if (depth === 1) return { sprites: entry }
  return { [declaration.actor]: { sprites: entry } }
}

const groupKey = (declaration: AssetDeclaration): string =>
  declaration.kind === "background" ? "backgrounds" : declaration.kind === "audio" ? "audioAssets" : "actors"

export const declareAsset = (text: string, declaration: AssetDeclaration): ManifestEdit => {
  const shape = documentShape(text)
  if (shape !== null) return { kind: "refused", problem: shape }

  const paths = targets(declaration)
  for (let depth = 0; depth < paths.length; depth++) {
    const at = declarationLocation(text, paths[depth])
    if (at === null) continue

    const lines = text.split("\n")
    const key = String(paths[depth][paths[depth].length - 1])
    if (!declaresBlock(lines[at.startLine - 1] ?? "", key)) {
      return { kind: "refused", problem: `${key}: is not on a line of its own, so nothing can be inserted under it.` }
    }
    const indent = childIndent(lines, at)
    lines.splice(at.endLine, 0, ...block(nested(declaration, depth), indent))
    return { kind: "edited", text: lines.join("\n") }
  }

  const whole = { [groupKey(declaration)]: nested(declaration, paths.length - 1) }
  return { kind: "edited", text: ensureTrailingNewline(text) + block(whole, "").join("\n") + "\n" }
}

export const undeclareAsset = (text: string, manifestKey: (string | number)[]): ManifestEdit => {
  const at = declarationLocation(text, manifestKey)
  const key = String(manifestKey[manifestKey.length - 1])
  if (at === null) return { kind: "refused", problem: `manifest.yaml does not declare ${key}.` }

  const lines = text.split("\n")
  if (!declaresKey(lines[at.startLine - 1] ?? "", key)) {
    return { kind: "refused", problem: `${key}: is not on a line of its own, so it cannot be removed on its own.` }
  }
  lines.splice(at.startLine - 1, at.endLine - at.startLine + 1)
  return { kind: "edited", text: lines.join("\n") }
}

const documentShape = (text: string): string | null => {
  const [docs] = composeDocuments(text)
  const contents = docs[0]?.contents
  if (!isMap(contents)) return NOT_A_MAPPING
  return contents.flow === true ? FLOW_DOCUMENT : null
}

const declaresBlock = (line: string, key: string): boolean =>
  new RegExp(`^\\s*(${quotings(key)})\\s*:\\s*(#.*)?$`).test(line)

const declaresKey = (line: string, key: string): boolean => new RegExp(`^\\s*(${quotings(key)})\\s*:`).test(line)

const quotings = (key: string): string => {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return [escaped, `"${escaped}"`, `'${escaped}'`].join("|")
}

const childIndent = (lines: string[], group: SourceLocation): string => {
  const groupIndent = indentOf(lines[group.startLine - 1] ?? "")
  for (let line = group.startLine; line < group.endLine; line++) {
    const indent = entryIndent(lines[line] ?? "")
    // An entry at the group's own indent would be its sibling, and unknown top-level keys are stripped, so
    // nothing would report that it declares nothing.
    if (indent !== null && indent.length > groupIndent.length) return indent
  }
  return groupIndent + INDENT_UNIT
}

const INDENT_UNIT = "  "

const entryIndent = (line: string): string | null => {
  const trimmed = line.trim()
  return trimmed === "" || trimmed.startsWith("#") ? null : indentOf(line)
}

const indentOf = (line: string): string => /^[^\S\n]*/.exec(line)?.[0] ?? ""

// Serialized because ids such as `true` and `a: b` need quoting. `lineWidth: 0` stops a long filename
// from being folded onto a second line.
const block = (value: unknown, indent: string): string[] =>
  stringify(value, { lineWidth: 0 })
    .trimEnd()
    .split("\n")
    .map((line) => indent + line)

const ensureTrailingNewline = (text: string): string => (text === "" || text.endsWith("\n") ? text : text + "\n")
