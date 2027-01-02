import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter } from "@zip.js/zip.js/lib/zip-core-custom.js"
import { ErrorLevel, ParserError } from "../core/commands/Parser"
import { VnManifest } from "../core/manifest"
import { deleteSaveData } from "../core/save"
import { MANIFEST_FILE, PLAYER_FILES, publishedFiles, SCRIPT_FILE } from "../publishedFolder"
import { parseManifest } from "../yamlParser/parseManifest"
import { availableBytes, megabytes } from "./persistence"
import { takeProjectLock } from "./projectLock"
import {
  deleteProject,
  forgetExport,
  hasScript,
  isProject,
  openProjectFile,
  readManifest,
  readProjectFile,
  recordCreated,
  recordExported,
  walkProject,
  writeManifest,
} from "./projectStore"

// A project as a `.webvn.zip`, and a published folder as a zip. An archive always holds a manifest that
// parses and a script, or export and import refuse it (ADR 0005). Only this file may import zip.js, which
// must not reach the player bundle; the `zip-core-custom.js` entry is the one without workers.

const README_FILE = "README.txt"

// Skipped on import at the archive root, so that a published zip imports as the project it came from.
const NOT_THE_PROJECT = new Set([README_FILE, ...PLAYER_FILES.map((file) => file.published)])

// Hardcoded rather than read from `location`, because an archive outlives the deployment that wrote it.
const APP_URL = "https://a544jh.github.io/webvn-demo/"
const SOURCE_URL = "https://github.com/a544jh/WebVn"

// Checked against the sizes the archive claims, before inflating anything, so that a zip bomb is refused.
export const MAX_ENTRIES = 5000
export const MAX_UNPACKED_BYTES = 2_000_000_000

const PRECOMPRESSED = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp3", ".ogg", ".m4a", ".aac"]

export interface ArchiveEntry {
  readonly path: string
  readonly size: number
  readonly writeTo: (destination: WritableStream<Uint8Array>) => Promise<void>
}

// Both sides have to run at once: awaiting either alone deadlocks on a stream nobody is emptying.
const textOf = async (entry: ArchiveEntry): Promise<string> => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const [text] = await Promise.all([new Response(readable).text(), entry.writeTo(writable)])
  return text
}

export interface ArchiveRefusal {
  readonly kind: "refused"
  readonly problem: string
  readonly advice: string
}

export const refuse = (problem: string, advice: string): ArchiveRefusal => ({ kind: "refused", problem, advice })

export interface ImportPlan {
  readonly kind: "plan"
  readonly id: string
  readonly title: string
  readonly manifestText: string
  readonly files: readonly ArchiveEntry[]
}

export type ImportOptions =
  | { readonly confirmOverwrite: (plan: ImportPlan) => Promise<boolean> }
  // A URL import never overwrites: the destination is cleared first, and a host that then failed halfway
  // would have destroyed a project for nothing.
  | { readonly refuseTaken: true }

export type ImportResult =
  | { readonly kind: "imported"; readonly directory: string; readonly title: string; readonly overwrote: boolean }
  | { readonly kind: "cancelled" }
  | { readonly kind: "taken"; readonly directory: string; readonly title: string }
  | ArchiveRefusal

export type ExportResult =
  | { readonly kind: "exported"; readonly blob: Blob; readonly filename: string }
  | ArchiveRefusal

// A drive letter only counts in the first segment: a colon is a legal character in a filename.
export const isPlainRelativePath = (path: string): boolean => {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false
  if (/^[A-Za-z]:/.test(path)) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return false
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
}

// The manifest sits at the root or in one wrapping folder, which is what re-zipping the folder by hand makes.
const unwrapped = (entries: readonly ArchiveEntry[]): readonly ArchiveEntry[] => {
  if (entries.some((entry) => entry.path === MANIFEST_FILE)) return entries

  const prefix = entries[0]?.path.split("/")[0]
  if (prefix === undefined) return entries
  if (!entries.every((entry) => entry.path.startsWith(`${prefix}/`))) return entries

  return entries.map((entry) => ({ ...entry, path: entry.path.slice(prefix.length + 1) }))
}

// What macOS Finder's Compress adds. It has to go before `unwrapped`, which would otherwise see a second
// top-level folder and find no wrapper to strip.
const isFinderMetadata = (path: string): boolean =>
  path.split("/")[0] === "__MACOSX" || path.split("/").pop() === ".DS_Store"

const firstError = (errors: ParserError[]): ParserError | undefined =>
  errors.find((error) => error.level === ErrorLevel.ERROR) ?? errors[0]

export const parserClause = (errors: ParserError[]): string => {
  const error = firstError(errors)
  return error === undefined ? "" : `Line ${error.location.startLine}: ${error.message}`
}

export const planImport = async (
  entries: readonly ArchiveEntry[],
  available: number | null
): Promise<ImportPlan | ArchiveRefusal> => {
  const escaping = entries.find((entry) => !isPlainRelativePath(entry.path))
  if (escaping !== undefined) {
    return refuse(
      `it holds a file outside the project: "${escaping.path}"`,
      "Every file in an archive has to sit inside it."
    )
  }

  const files = unwrapped(entries.filter((entry) => !isFinderMetadata(entry.path)))

  if (files.length > MAX_ENTRIES) {
    return refuse(
      `it holds ${files.length} files, and the limit is ${MAX_ENTRIES}`,
      "A project archive holds a manifest, a script and the assets they name."
    )
  }
  const unpacked = files.reduce((total, file) => total + file.size, 0)
  if (unpacked > MAX_UNPACKED_BYTES) {
    return refuse(
      `it unpacks to ${megabytes(unpacked)}, and the limit is ${megabytes(MAX_UNPACKED_BYTES)}`,
      "A project archive holds a manifest, a script and the assets they name."
    )
  }
  if (available !== null && unpacked > available) {
    return refuse(
      `it unpacks to ${megabytes(unpacked)}, and there is ${megabytes(available)} of room`,
      "Free some space, or delete a project you have finished with, and try again."
    )
  }

  const manifest = files.find((file) => file.path === MANIFEST_FILE)
  if (manifest === undefined) {
    return refuse(
      "it has no manifest.yaml",
      "An archive holds a project's manifest.yaml at its root, or in one folder inside it."
    )
  }
  const manifestText = await textOf(manifest)
  const [parsed, errors] = parseManifest(manifestText)
  if (parsed === null) return refuse("its manifest.yaml does not parse", parserClause(errors))

  // `recoverProjects` does not sweep a manifest with no script, so it would be listed and never open.
  if (!files.some((file) => file.path === SCRIPT_FILE)) {
    return refuse("it has no script.yaml", "An archive holds a project's script beside its manifest.")
  }

  return {
    kind: "plan",
    id: parsed.id,
    title: parsed.title,
    manifestText,
    files: files.filter((file) => file.path !== MANIFEST_FILE && !NOT_THE_PROJECT.has(file.path)),
  }
}

// The manifest is written last, unlike `createProject`, because it is the commit point: a crash before it
// leaves a manifest-less directory that `recoverProjects` sweeps, never a project with files missing. That
// sweep takes the lock on what it deletes, which is why a live import has to hold it.
export const importProject = async (
  entries: readonly ArchiveEntry[],
  options: ImportOptions
): Promise<ImportResult> => {
  const plan = await planImport(entries, await availableBytes())
  if (plan.kind === "refused") return plan

  const directory = plan.id

  // The lock before the question, so nobody agrees to an overwrite that then cannot happen.
  const lock = await takeProjectLock(directory)
  if (lock === null) {
    return refuse(`"${directory}" is open in another tab`, "Close it there and try again.")
  }

  const taken = await isProject(directory)
  if (taken) {
    if ("refuseTaken" in options) {
      await lock.release()
      return { kind: "taken", directory, title: plan.title }
    }
    if (!(await options.confirmOverwrite(plan))) {
      await lock.release()
      return { kind: "cancelled" }
    }
  }

  try {
    await deleteProject(directory)
    // Saves left under a reused id describe another story. An overwrite drops them now; a new directory only
    // once its manifest lands, so that a failed import costs a published build's reader nothing.
    if (taken) deleteSaveData(plan.id)
    await forgetExport(directory)

    for (const file of plan.files) {
      const destination = await openProjectFile(directory, file.path)
      try {
        await file.writeTo(destination)
      } catch (e) {
        // An open stream blocks every removal of the directory around it, so the residue could not be swept.
        await destination.abort().catch(() => undefined)
        throw e
      }
    }

    await writeManifest(directory, plan.manifestText)
    deleteSaveData(plan.id)

    if (!taken) await recordCreated(directory)
  } finally {
    await lock.release()
  }

  return { kind: "imported", directory, title: plan.title, overwrote: taken }
}

const isZip = async (file: Blob): Promise<boolean> => {
  const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  return magic.length === 4 && magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04
}

const NOT_AN_ARCHIVE = "A project archive is the .webvn.zip that Export ZIP writes."

export const importArchive = async (file: Blob, options: ImportOptions): Promise<ImportResult> => {
  if (!(await isZip(file))) return refuse("it is not a zip file", NOT_AN_ARCHIVE)

  const reader = new ZipReader(new BlobReader(file))
  try {
    const entries = await reader.getEntries().catch(() => null)
    if (entries === null) return refuse("it is a zip file this could not read", NOT_AN_ARCHIVE)
    return await importProject(
      entries
        .filter((entry) => !entry.directory)
        .map((entry) => ({
          path: entry.filename,
          size: entry.uncompressedSize,
          writeTo: async (destination: WritableStream<Uint8Array>) => {
            await entry.getData(destination)
          },
        })),
      options
    )
  } finally {
    await reader.close().catch(() => undefined)
  }
}

export const archiveFilename = (id: string): string => `${id}.webvn.zip`

export const storesWhole = (path: string): boolean =>
  PRECOMPRESSED.some((extension) => path.toLowerCase().endsWith(extension))

// This text and the published README below ship inside every zip already made and cannot be corrected later:
// keep them instructions, with no architecture in them.
export const readmeText = (id: string, title: string, at: Date): string =>
  [
    `This is a WebVn project: "${title}" (${id}).`,
    "",
    `To work on it, open ${APP_URL} and import`,
    "this zip file.",
    "",
    `WebVn is free and open source: ${SOURCE_URL}`,
    "",
    `Exported ${at.toISOString().slice(0, 10)} by WebVn.`,
    "",
  ].join("\n")

// A copy of the whole tree, undeclared files included, but no saves. Nothing may write to the tree meanwhile:
// for the open project the caller flushes the storer, and for any other it takes the project lock.
export const exportProject = async (directory: string): Promise<ExportResult> => {
  const gated = await gatedManifest(directory)
  if (gated.kind === "refused") return gated
  const { manifest } = gated
  if (!(await hasScript(directory))) {
    return refuse("it has no script.yaml", "An archive always holds a script.")
  }

  const writer = new ZipWriter<Blob>(new BlobWriter("application/zip"))
  await writer.add(README_FILE, new TextReader(readmeText(manifest.id, manifest.title, new Date())))
  for await (const file of walkProject(directory)) {
    // `ZipWriter.add` throws on a duplicate name, so a project's own root README.txt is left out.
    if (file.path === README_FILE) continue
    const options = storesWhole(file.path) ? { level: 0 } : undefined
    await writer.add(file.path, new BlobReader(await file.handle.getFile()), options)
  }
  const blob = await writer.close()

  await recordExported(directory)

  return { kind: "exported", blob, filename: archiveFilename(manifest.id) }
}

const gatedManifest = async (
  directory: string
): Promise<
  { readonly kind: "gated"; readonly manifest: VnManifest; readonly manifestText: string } | ArchiveRefusal
> => {
  const manifestText = await readManifest(directory).catch(() => null)
  if (manifestText === null) return refuse("it has no manifest.yaml", "There is no project in that folder.")
  const [manifest, errors] = parseManifest(manifestText)
  if (manifest === null) return refuse("its manifest.yaml does not parse", parserClause(errors))
  return { kind: "gated", manifest, manifestText }
}

export type PublishResult =
  | { readonly kind: "published"; readonly blob: Blob; readonly filename: string }
  | { readonly kind: "missing"; readonly files: readonly string[] }
  | ArchiveRefusal

export const publishedFilename = (id: string): string => `${id}-published.zip`

export const publishedReadmeText = (id: string, title: string, at: Date): string =>
  [
    `This is "${title}" (${id}),`,
    "a visual novel made with WebVn.",
    "",
    "To play it, put everything in this zip on any static web host, keeping",
    "the folders as they are, and open the folder's address in a browser.",
    "It has to be served from a web host: opening index.html straight from",
    "your computer will not start it.",
    "",
    `To work on it, open ${APP_URL} and import`,
    "this zip file.",
    "",
    `WebVn is free and open source: ${SOURCE_URL}`,
    "",
    `Published ${at.toISOString().slice(0, 10)} by WebVn.`,
    "",
  ].join("\n")

// Exactly the files the manifest declares, refused while any is missing (ADR 0007). The caller flushes the
// storer first.
export const publishProject = async (directory: string, playerFolder: string): Promise<PublishResult> => {
  const gated = await gatedManifest(directory)
  if (gated.kind === "refused") return gated
  const { manifest, manifestText } = gated
  if (!(await hasScript(directory))) {
    return refuse("it has no script.yaml", "A published story always holds a script.")
  }

  const files = await Promise.all(
    publishedFiles(manifest).map(async (path) => ({
      path,
      blob:
        path === MANIFEST_FILE ? new Blob([manifestText]) : await readProjectFile(directory, path).catch(() => null),
    }))
  )
  const missing = files.filter((file) => file.blob === null).map((file) => file.path)
  if (missing.length > 0) return { kind: "missing", files: missing }

  const players = await Promise.all(
    PLAYER_FILES.map(async (file) => {
      const response = await fetch(new URL(file.served, playerFolder)).catch(() => null)
      return response !== null && response.ok ? { path: file.published, blob: await response.blob() } : null
    })
  )
  if (players.some((file) => file === null)) {
    return refuse(
      "the player's own files could not be fetched",
      "Publishing copies the player from where this editor is served - check the connection and try again."
    )
  }

  const writer = new ZipWriter<Blob>(new BlobWriter("application/zip"))
  await writer.add(README_FILE, new TextReader(publishedReadmeText(manifest.id, manifest.title, new Date())))
  for (const file of [...players, ...files]) {
    if (file === null || file.blob === null) continue
    const options = storesWhole(file.path) ? { level: 0 } : undefined
    await writer.add(file.path, new BlobReader(file.blob), options)
  }
  return { kind: "published", blob: await writer.close(), filename: publishedFilename(manifest.id) }
}
