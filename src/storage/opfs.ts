export interface WalkedFile {
  readonly path: string
  readonly handle: FileSystemFileHandle
  readonly size: number
}

export const opfsRoot = (): Promise<FileSystemDirectoryHandle> => navigator.storage.getDirectory()

// Checked on the prototype because this is synchronous and getting a handle is not.
export const isSupported = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof navigator.storage?.getDirectory === "function" &&
  typeof FileSystemFileHandle !== "undefined" &&
  typeof FileSystemFileHandle.prototype.createWritable === "function"

const segments = (path: string): string[] => path.split("/").filter((segment) => segment !== "")

const directoryAt = async (
  dir: FileSystemDirectoryHandle,
  path: string,
  create: boolean
): Promise<FileSystemDirectoryHandle> => {
  let handle = dir
  for (const name of segments(path)) handle = await handle.getDirectoryHandle(name, { create })
  return handle
}

const locate = async (
  dir: FileSystemDirectoryHandle,
  path: string,
  create: boolean
): Promise<{ parent: FileSystemDirectoryHandle; name: string }> => {
  const parts = segments(path)
  const name = parts.pop()
  if (name === undefined) throw new Error(`"${path}" names no file`)
  return { parent: await directoryAt(dir, parts.join("/"), create), name }
}

const isNotFound = (e: unknown): boolean => e instanceof DOMException && e.name === "NotFoundError"

const isTypeMismatch = (e: unknown): boolean => e instanceof DOMException && e.name === "TypeMismatchError"

const nullIfNotFound = (e: unknown): null => {
  if (isNotFound(e)) return null
  throw e
}

export const readBlob = async (dir: FileSystemDirectoryHandle, path: string): Promise<Blob> => {
  const { parent, name } = await locate(dir, path, false)
  return (await parent.getFileHandle(name)).getFile()
}

export const readText = async (dir: FileSystemDirectoryHandle, path: string): Promise<string> =>
  (await readBlob(dir, path)).text()

// Throws when it could not look. Callers delete what is absent, so a failed lookup must never read as absent.
export const exists = async (dir: FileSystemDirectoryHandle, path: string): Promise<boolean> => {
  const found = await locate(dir, path, false).catch(nullIfNotFound)
  if (found === null) return false
  try {
    await found.parent.getFileHandle(found.name)
    return true
  } catch (e) {
    if (isTypeMismatch(e)) return true // a directory has the name
    if (isNotFound(e)) return false
    throw e
  }
}

// Writes are serialized per path so the last one queued wins, not whichever finishes last. Keyed on the path
// rather than the handle, because `getDirectoryHandle` returns a fresh object every time.
const inFlight = new Map<string, Promise<void>>()

export const writeFile = (dir: FileSystemDirectoryHandle, path: string, data: Blob | string): Promise<void> => {
  const previous = inFlight.get(path) ?? Promise.resolve()
  const write = previous.catch(() => undefined).then(() => writeNow(dir, path, data))
  inFlight.set(path, write)
  void write
    .catch(() => undefined)
    .then(() => {
      if (inFlight.get(path) === write) inFlight.delete(path)
    })
  return write
}

// Already atomic: nothing reaches the file until the stream closes. A tmp file moved into place would add no
// safety, and a crash between the two would leave a stray file for every walk to pick up.
const writeNow = async (dir: FileSystemDirectoryHandle, path: string, data: Blob | string): Promise<void> => {
  const { parent, name } = await locate(dir, path, true)
  const handle = await parent.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  if (typeof data === "string") {
    await writable.write(data)
    await writable.close()
    return
  }
  // `pipeTo` closes the stream itself, which is the commit; a `close()` after it would throw.
  await data.stream().pipeTo(writable)
}

// For bytes that are still arriving. Not serialized like `writeFile`, so only for a directory whose project
// lock is held and that nothing else is writing to.
export const openWritable = async (
  dir: FileSystemDirectoryHandle,
  path: string
): Promise<FileSystemWritableFileStream> => {
  const { parent, name } = await locate(dir, path, true)
  return (await parent.getFileHandle(name, { create: true })).createWritable()
}

export const listDirectories = async (dir: FileSystemDirectoryHandle, path: string): Promise<string[]> => {
  const start = await directoryAt(dir, path, false).catch(() => null)
  if (start === null) return []
  const names: string[] = []
  for await (const [name, handle] of start.entries()) {
    if (handle.kind === "directory") names.push(name)
  }
  return names
}

// Nothing for a tree that is not there, but throws for one it could not open: a rename deletes its source
// after copying what this yields.
export async function* walk(dir: FileSystemDirectoryHandle, path = ""): AsyncGenerator<WalkedFile> {
  const start = await directoryAt(dir, path, false).catch(nullIfNotFound)
  if (start === null) return
  yield* walkFrom(start, "")
}

// Chromium writes through a `<name>.crswap` beside the target, listed while the write is open and gone once
// it lands, so an entry that vanished before it was read is skipped. One still open is yielded as if it were
// the author's: only walk a tree nothing is writing into.
async function* walkFrom(dir: FileSystemDirectoryHandle, prefix: string): AsyncGenerator<WalkedFile> {
  for await (const [name, handle] of dir.entries()) {
    const path = prefix === "" ? name : `${prefix}/${name}`
    if (handle.kind === "directory") {
      yield* walkFrom(handle as FileSystemDirectoryHandle, path)
    } else {
      const file = handle as FileSystemFileHandle
      const contents = await file.getFile().catch(nullIfNotFound)
      if (contents === null) continue
      yield { path, handle: file, size: contents.size }
    }
  }
}

export const copyTree = async (
  dir: FileSystemDirectoryHandle,
  from: string,
  to: string,
  skip: (path: string) => boolean = () => false
): Promise<void> => {
  for await (const file of walk(dir, from)) {
    if (skip(file.path)) continue
    await writeFile(dir, `${to}/${file.path}`, await file.handle.getFile())
  }
}

export const removeRecursive = async (dir: FileSystemDirectoryHandle, path: string): Promise<void> => {
  try {
    const { parent, name } = await locate(dir, path, false)
    await parent.removeEntry(name, { recursive: true })
  } catch (e) {
    if (!isNotFound(e)) throw e
  }
}
