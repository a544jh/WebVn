import { parse, stringify } from "yaml"
import { parseManifest, validateProjectId } from "../yamlParser/parseManifest"
import {
  copyTree,
  exists,
  listDirectories,
  openWritable,
  opfsRoot,
  readBlob,
  readText,
  removeRecursive,
  walk,
  WalkedFile,
  writeFile,
} from "./opfs"

// The only module that knows the layout: `projects/<directory>/` holds manifest.yaml, script.yaml and
// assets/, with editor.yaml beside `projects/` so that it never travels in an export.

const PROJECTS = "projects"
const MANIFEST_FILE = "manifest.yaml"
const SCRIPT_FILE = "script.yaml"
const EDITOR_FILE = "editor.yaml"

// The projects that exist are whatever a walk of `projects/` finds; there is no index file. When a manifest's
// id and its directory disagree, the directory moves: never rewrite the id.
export interface ProjectSummary {
  readonly directory: string
  // Null when the manifest does not parse, or could not be read. Such a project stays listed: the author can
  // open and fix the first, and the second is no proof that the project is gone.
  readonly id: string | null
  readonly title: string | null
  // Set only when the manifest could not be read, which says nothing about whether it parses.
  readonly unreadable?: true
}

export interface ProjectFiles {
  readonly manifestText: string
  readonly scriptText: string
}

// Losable by design: anything unreadable reads as empty, so it needs no schema version.
export interface EditorState {
  readonly lastOpened?: Record<string, string>
  // Recorded because the picker orders by it and OPFS does not enumerate in creation order.
  readonly created?: Record<string, string>
  readonly exported?: Record<string, string>
  readonly pendingRename?: PendingRename
}

export interface PendingRename {
  readonly from: string
  readonly to: string
}

// Settable so that browser suites, which share one origin, can each have their own root.
let root: () => Promise<FileSystemDirectoryHandle> = opfsRoot

export const setStoreRoot = (dir: () => Promise<FileSystemDirectoryHandle>): void => {
  root = dir
}

const projectPath = (directory: string, file: string): string => `${PROJECTS}/${directory}/${file}`

export const listProjects = async (): Promise<ProjectSummary[]> => {
  const dir = await root()
  const directories = await listDirectories(dir, PROJECTS)
  const summaries: ProjectSummary[] = []
  for (const directory of directories) {
    const path = projectPath(directory, MANIFEST_FILE)
    // Absent is residue for `recoverProjects` to sweep. A manifest that is there but unreadable stays listed
    // with no id: a list that dropped it could invite the next project to write over it.
    if (!(await exists(dir, path).catch(() => true))) continue
    summaries.push(await readSummary(directory))
  }
  return summaries
}

// Never rejects. Read twice, because a write landing in the middle of a read fails it, and the second read
// gets what was written.
export const readSummary = async (directory: string): Promise<ProjectSummary> => {
  const text = await readManifest(directory)
    .catch(() => readManifest(directory))
    .catch(() => null)
  if (text === null) return { directory, id: null, title: null, unreadable: true }
  const [manifest] = parseManifest(text)
  return { directory, id: manifest?.id ?? null, title: manifest?.title ?? null }
}

export const listProjectDirectories = async (): Promise<string[]> => listDirectories(await root(), PROJECTS)

// A manifest file, not one that parses. A directory without one is the residue of a crashed rename or import.
export const isProject = async (directory: string): Promise<boolean> =>
  exists(await root(), projectPath(directory, MANIFEST_FILE))

export const projectFolder = (directory: string): string => `${PROJECTS}/${directory}/`

export const readProject = async (directory: string): Promise<ProjectFiles> => {
  const dir = await root()
  const [manifestText, scriptText] = await Promise.all([
    readText(dir, projectPath(directory, MANIFEST_FILE)),
    readText(dir, projectPath(directory, SCRIPT_FILE)),
  ])
  return { manifestText, scriptText }
}

export const readManifest = (directory: string): Promise<string> =>
  root().then((dir) => readText(dir, projectPath(directory, MANIFEST_FILE)))

export const hasScript = (directory: string): Promise<boolean> =>
  root().then((dir) => exists(dir, projectPath(directory, SCRIPT_FILE)))

export async function* walkProject(directory: string): AsyncGenerator<WalkedFile> {
  yield* walk(await root(), `${PROJECTS}/${directory}`)
}

// The manifest is written first, so a project being made never looks like the manifest-less residue that
// `recoverProjects` sweeps. A rename and an import write it last, because they must not commit early.
export const createProject = async (id: string, files: ProjectFiles): Promise<void> => {
  const problem = validateProjectId(id)
  if (problem !== null) throw new Error(`"${id}" cannot name a project: it ${problem}`)

  const dir = await root()
  await writeFile(dir, projectPath(id, MANIFEST_FILE), files.manifestText)
  await writeFile(dir, projectPath(id, SCRIPT_FILE), files.scriptText)
  await note("created", id)
}

export const mintProject = (id: string, title: string): Promise<void> => createProject(id, mintedFiles(id, title))

// Serialized, not interpolated: YAML reads a valid id like `true` as a scalar, and a title is free text.
const mintedFiles = (id: string, title: string): ProjectFiles => ({
  manifestText: stringify({ formatVersion: 1, id, title }),
  scriptText: "story:\n  - Your story starts here.\n",
})

export const deleteProject = (directory: string): Promise<void> =>
  root().then((dir) => removeRecursive(dir, `${PROJECTS}/${directory}`))

const moveProjectRecords = async (from: string, to: string): Promise<void> => {
  const { lastOpened = {}, created = {}, exported = {}, pendingRename } = await readEditorState()
  for (const map of [created, lastOpened, exported]) {
    if (map[from] !== undefined) map[to] = map[from]
    delete map[from]
  }
  await writeEditorState({ lastOpened, created, exported, pendingRename })
}

// The order makes every crash recoverable: clear the destination, write the marker, copy everything but the
// manifest, write the manifest, delete the source. Writing the manifest is the commit point: before it the
// destination is residue, after it a valid project. The caller holds the destination's lock.
export const renameProject = async (from: string, to: string, manifestText: string): Promise<void> => {
  const dir = await root()

  await removeRecursive(dir, `${PROJECTS}/${to}`)
  await recordPendingRename({ from, to })

  await copyTree(dir, `${PROJECTS}/${from}`, `${PROJECTS}/${to}`, (path) => path === MANIFEST_FILE)
  await writeFile(dir, projectPath(to, MANIFEST_FILE), manifestText)

  await completeRename(from, to)
}

// Recovery also runs this to finish an interrupted rename, so every step has to be safe to repeat.
export const completeRename = async (from: string, to: string): Promise<void> => {
  await removeRecursive(await root(), `${PROJECTS}/${from}`)
  await moveProjectRecords(from, to)
  await recordPendingRename(null)
}

export const writeScript = (directory: string, text: string): Promise<void> =>
  root().then((dir) => writeFile(dir, projectPath(directory, SCRIPT_FILE), text))

export const writeManifest = (directory: string, text: string): Promise<void> =>
  root().then((dir) => writeFile(dir, projectPath(directory, MANIFEST_FILE), text))

export const readProjectFile = async (directory: string, path: string): Promise<Blob> =>
  readBlob(await root(), projectPath(directory, path))

export const writeProjectFile = async (directory: string, path: string, data: Blob | string): Promise<void> =>
  writeFile(await root(), projectPath(directory, path), data)

export const removeProjectFile = async (directory: string, path: string): Promise<void> =>
  removeRecursive(await root(), projectPath(directory, path))

export const openProjectFile = async (directory: string, path: string): Promise<FileSystemWritableFileStream> =>
  openWritable(await root(), projectPath(directory, path))

export const readEditorState = async (): Promise<EditorState> => {
  const text = await root()
    .then((dir) => readText(dir, EDITOR_FILE))
    .catch(() => null)
  const parsed = text === null ? null : parseOrNull(text)
  if (typeof parsed !== "object" || parsed === null) return { lastOpened: {}, created: {}, exported: {} }
  const record = parsed as Record<string, unknown>
  return {
    lastOpened: timestamps(record.lastOpened),
    created: timestamps(record.created),
    exported: timestamps(record.exported),
    pendingRename: pendingRename(record.pendingRename),
  }
}

const pendingRename = (value: unknown): PendingRename | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const { from, to } = value as Record<string, unknown>
  return typeof from === "string" && typeof to === "string" ? { from, to } : undefined
}

const parseOrNull = (text: string): unknown => {
  try {
    return parse(text)
  } catch (e) {
    return null
  }
}

const timestamps = (value: unknown): Record<string, string> => {
  if (typeof value !== "object" || value === null) return {}
  const found: Record<string, string> = {}
  for (const [directory, at] of Object.entries(value as Record<string, unknown>)) {
    if (typeof at === "string") found[directory] = at
  }
  return found
}

export const recordOpened = (directory: string): Promise<void> => note("lastOpened", directory)

export const recordCreated = (directory: string): Promise<void> => note("created", directory)

export const recordExported = (directory: string): Promise<void> => note("exported", directory)

const note = async (field: "lastOpened" | "created" | "exported", directory: string): Promise<void> => {
  const state = await readEditorState()
  await writeEditorState({ ...state, [field]: { ...state[field], [directory]: new Date().toISOString() } })
}

export const forgetExport = async (directory: string): Promise<void> => {
  const state = await readEditorState()
  const exported = { ...state.exported }
  delete exported[directory]
  await writeEditorState({ ...state, exported })
}

export const recordPendingRename = async (rename: PendingRename | null): Promise<void> => {
  const state = await readEditorState()
  await writeEditorState({ ...state, pendingRename: rename ?? undefined })
}

export const projectSize = async (directory: string): Promise<number> => {
  const dir = await root()
  let total = 0
  for await (const file of walk(dir, `${PROJECTS}/${directory}`)) total += file.size
  return total
}

// An entry left behind would be inherited by the next project to reuse this directory.
export const forgetProject = async (directory: string): Promise<void> => {
  const state = await readEditorState()
  const lastOpened = { ...state.lastOpened }
  const created = { ...state.created }
  const exported = { ...state.exported }
  delete lastOpened[directory]
  delete created[directory]
  delete exported[directory]
  await writeEditorState({ ...state, lastOpened, created, exported })
}

export const writeEditorState = (state: EditorState): Promise<void> =>
  root().then((dir) => writeFile(dir, EDITOR_FILE, stringify(state)))
