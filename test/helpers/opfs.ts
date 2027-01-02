import { opfsRoot, removeRecursive } from "../../src/storage/opfs"
import { readProject, setStoreRoot } from "../../src/storage/projectStore"

// OPFS and navigator.locks are origin-wide and the browser suites run in parallel, so a suite names its
// scratch directory and its project directories after itself. Two suites sharing a project directory name
// contend for one lock even though their scratch directories differ.

export const clearOpfs = async (name: string): Promise<FileSystemDirectoryHandle> => {
  const root = await opfsRoot()
  await removeRecursive(root, name)
  return root.getDirectoryHandle(name, { create: true })
}

export const clearOpfsStore = async (name: string): Promise<FileSystemDirectoryHandle> => {
  const dir = await clearOpfs(name)
  setStoreRoot(() => Promise.resolve(dir))
  return dir
}

export const storeRoot = async (name: string): Promise<FileSystemDirectoryHandle> =>
  (await opfsRoot()).getDirectoryHandle(name, { create: true })

// Fails every lookup of one name with an error that is not "not found", which is all a browser says when it
// could not look. Returns the undo.
export const failLookups = (name: string): (() => void) =>
  interceptLookups(name, () => Promise.reject(new DOMException("The lookup failed", "InvalidStateError")))

// Runs `before` ahead of every lookup of one name, file or directory. Returns the undo.
export const interceptLookups = (name: string, before: () => Promise<void>): (() => void) => {
  const proto = FileSystemDirectoryHandle.prototype
  const { getFileHandle, getDirectoryHandle } = proto
  proto.getFileHandle = async function (this: FileSystemDirectoryHandle, asked, options) {
    if (asked === name) await before()
    return getFileHandle.call(this, asked, options)
  }
  proto.getDirectoryHandle = async function (this: FileSystemDirectoryHandle, asked, options) {
    if (asked === name) await before()
    return getDirectoryHandle.call(this, asked, options)
  }
  return () => Object.assign(proto, { getFileHandle, getDirectoryHandle })
}

// Fails the first `times` reads of files with one name, or all of them, while lookups still find the file. A
// write landing in the middle of a read looks the same. Returns the undo.
export const failReads = (name: string, times = Infinity): (() => void) => {
  const proto = FileSystemFileHandle.prototype
  const { getFile } = proto
  let left = times
  proto.getFile = async function (this: FileSystemFileHandle) {
    if (this.name === name && left-- > 0) throw new DOMException("The read failed", "NotReadableError")
    return getFile.call(this)
  }
  return () => Object.assign(proto, { getFile })
}

// Null if the read is refused, as Chromium does while a write to the file is open, so a poll can keep going.
export const storedManifest = async (directory: string): Promise<string | null> => {
  try {
    return (await readProject(directory)).manifestText
  } catch {
    return null
  }
}
