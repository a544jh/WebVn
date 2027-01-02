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

// Null if the read is refused, as Chromium does while a write to the file is open, so a poll can keep going.
export const storedManifest = async (directory: string): Promise<string | null> => {
  try {
    return (await readProject(directory)).manifestText
  } catch {
    return null
  }
}
