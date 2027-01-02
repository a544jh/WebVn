import { Document, isMap, isNode, isScalar, isSeq, LineCounter, YAMLMap } from "yaml"
import { z, ZodIssue } from "zod"
import { ErrorLevel, ParserError, SourceLocation } from "../core/commands/Parser"
import { AssetKind, VnManifest } from "../core/manifest"
import { DEFAULT_ACTOR_ID, isBackgroundColor, NARRATOR_ACTOR_ID, STOP_AUDIO_ID } from "../core/state"
import { composeDocuments, documentLines, FIRST_LINE, getLines, multiDocumentError, yamlProblems } from "./yamlDocument"

// An id has to be a safe directory name on every system. Lowercase only, so that two ids cannot collide
// on a case-insensitive filesystem.
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/

const idSchema = z
  .string()
  .regex(ID_PATTERN, "must be 1-64 characters of a-z, 0-9, _ or -, starting with a letter or digit")
  .refine((id) => !WINDOWS_RESERVED.test(id), "is a reserved device name and cannot name a directory")

export const validateProjectId = (id: string): string | null => {
  const result = idSchema.safeParse(id)
  return result.success ? null : result.error.issues[0].message
}

export const validateAssetId = (kind: AssetKind, id: string): string | null =>
  problemWith(
    kind === "audio" ? audioIdSchema : kind === "background" ? backgroundIdSchema : assetIdSchema,
    "An id",
    id
  )

export const validateActorId = (id: string): string | null => problemWith(actorIdSchema, "An actor name", id)

// Most of the schemas' messages are written to follow a key ("must be capitalized"), so they need a
// subject in front. One that does not start with a lowercase letter is already a sentence.
const problemWith = (schema: z.ZodTypeAny, subject: string, value: string): string | null => {
  const result = schema.safeParse(value)
  if (result.success) return null
  const message = result.error.issues[0].message
  return /^[a-z]/.test(message) ? `${subject} ${message}` : message
}

// YamlParser reads only a capitalized key as an actor speaking, so a lowercase actor could have no lines.
const isCapitalized = (key: string) => key.length > 0 && key[0] !== key[0].toLowerCase()

const actorIdSchema = z
  .string()
  .refine(
    (key) => key === DEFAULT_ACTOR_ID || key === NARRATOR_ACTOR_ID || isCapitalized(key),
    `must be capitalized - only "${DEFAULT_ACTOR_ID}" and "${NARRATOR_ACTOR_ID}", the engine's own actors, are lowercase`
  )

const assetIdSchema = z.string().min(1, "must not be empty")

const audioIdSchema = assetIdSchema.refine(
  (id) => id !== STOP_AUDIO_ID,
  `"${STOP_AUDIO_ID}" is reserved - it is how a script stops the music. Give the track another id and a title.`
)

const backgroundIdSchema = assetIdSchema.refine(
  (id) => !isBackgroundColor(id),
  'may not start with "#" - a background beginning with one is read as a colour, not an asset'
)

const audioAssetSchema = z.preprocess(
  (value) => (typeof value === "string" ? { file: value } : value),
  // Strict, because an unknown key inside an entry is a typo. At the top level unknown keys are stripped
  // instead, so that a manifest from a later format can still load.
  z
    .object({
      file: z.string().min(1, "must name a file"),
      title: z.string().optional(),
      artist: z.string().optional(),
    })
    .strict()
)

// A key with nothing under it is read as null and means the same as leaving it out. Removing an actor's
// last sprite leaves exactly that.
const declared = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => value ?? undefined, schema)

const actorSchema = z
  .object({
    name: z.string().optional(),
    nameTagColor: z.string().optional(),
    textColor: z.string().optional(),
    sprites: declared(z.record(assetIdSchema, z.string().min(1, "must name a file")).optional()),
  })
  .strict()

const manifestSchema = z.object({
  id: idSchema,
  title: z.string().min(1, "is required"),
  actors: declared(z.record(actorIdSchema, actorSchema).default({})),
  backgrounds: declared(z.record(backgroundIdSchema, z.string().min(1, "must name a file")).default({})),
  audioAssets: declared(z.record(audioIdSchema, audioAssetSchema).default({})),
})

const FORMAT_VERSION = 1

const versionProblem = (value: unknown): string | undefined => {
  if (value === undefined) {
    return (
      `formatVersion: is required, and must be ${FORMAT_VERSION}. A manifest with no version predates asset ids, ` +
      "where backgrounds, audioAssets and an actor's sprites were lists of filenames rather than maps of id to file."
    )
  }
  if (value !== FORMAT_VERSION) {
    return `formatVersion: ${JSON.stringify(
      value
    )} is not a format this version of WebVn reads. It reads ${FORMAT_VERSION}.`
  }
  return undefined
}

// Null when the manifest is invalid, unlike parseStory, which always returns a playable state: a
// manifest that does not validate has no id to load the project under (ADR 0002).
export const parseManifest = (text: string): [VnManifest | null, ParserError[]] => {
  const [docs, lineCounter] = composeDocuments(text)
  const doc = docs[0]

  const errors = yamlProblems(doc, lineCounter)
  const multiDocument = multiDocumentError(docs, lineCounter, "A manifest")
  if (multiDocument !== undefined) errors.push(multiDocument)
  if (errors.some((e) => e.level === ErrorLevel.ERROR)) return [null, errors]

  const js: unknown = doc.toJS()
  // The version is checked before the schema and reported alone, because a manifest of another version
  // would otherwise give a shape error per declaration and hide the one message that explains them.
  if (isMap(doc.contents)) {
    const problem = versionProblem((js as Record<string, unknown>).formatVersion)
    if (problem !== undefined) {
      errors.push(new ParserError(problem, keyLocation(doc, "formatVersion", lineCounter), ErrorLevel.ERROR))
      return [null, errors]
    }
  }

  const result = manifestSchema.safeParse(js)
  if (!result.success) {
    for (const issue of result.error.issues) {
      errors.push(new ParserError(issueMessage(issue), issueLocation(issue, doc, lineCounter), ErrorLevel.ERROR))
    }
    return [null, errors]
  }

  return [result.data, errors]
}

export const declarationLocations = (text: string, keys: (string | number)[][]): SourceLocation[] => {
  const [docs, lineCounter] = composeDocuments(text)
  const doc = docs[0]
  return keys.map((key) => locateDeclaration(doc, key, lineCounter) ?? FIRST_LINE)
}

export const declarationLocation = (text: string, key: (string | number)[]): SourceLocation | null => {
  const [docs, lineCounter] = composeDocuments(text)
  return locateDeclaration(docs[0], key, lineCounter)
}

const locateDeclaration = (doc: Document, key: (string | number)[], lc: LineCounter): SourceLocation | null => {
  const parent = nodeAt(doc, key.slice(0, -1))
  return (isMap(parent) ? entryLines(parent, key[key.length - 1], lc) : undefined) ?? null
}

// Used instead of the document's own getIn, which compares keys strictly: YAML reads `3:` as a number,
// while the paths handed in here hold strings.
const nodeAt = (doc: Document, path: readonly (string | number)[]): unknown => {
  let node: unknown = doc.contents
  for (const key of path) {
    if (isMap(node)) node = node.items.find((item) => sameKey(item.key, key))?.value
    else if (isSeq(node) && typeof key === "number") node = node.items[key]
    else return undefined
  }
  return node
}

const sameKey = (node: unknown, key: string | number): boolean => isScalar(node) && String(node.value) === String(key)

const issueMessage = (issue: ZodIssue): string =>
  issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`

// Points at the whole `key: value` pair, because a rule can be about the key, and the value may start
// on a later line.
const issueLocation = (issue: ZodIssue, doc: Document, lc: LineCounter): SourceLocation => {
  if (issue.path.length === 0) return isNode(doc.contents) ? getLines(doc.contents, lc) : FIRST_LINE

  const parent = nodeAt(doc, issue.path.slice(0, -1))
  const pairLines = isMap(parent) ? entryLines(parent, issue.path[issue.path.length - 1], lc) : undefined
  if (pairLines !== undefined) return pairLines

  const node = nodeAt(doc, issue.path)
  return isNode(node) ? getLines(node, lc) : FIRST_LINE
}

const keyLocation = (doc: Document, key: string, lc: LineCounter): SourceLocation => {
  const lines = isMap(doc.contents) ? entryLines(doc.contents, key, lc) : undefined
  return lines ?? documentLines(doc, lc)
}

const entryLines = (map: YAMLMap, key: string | number, lc: LineCounter): SourceLocation | undefined => {
  const pair = map.items.find((item) => sameKey(item.key, key))
  if (pair === undefined || !isNode(pair.key)) return undefined
  const keyLines = getLines(pair.key, lc)
  return {
    startLine: keyLines.startLine,
    endLine: isNode(pair.value) ? getLines(pair.value, lc).endLine : keyLines.endLine,
  }
}
