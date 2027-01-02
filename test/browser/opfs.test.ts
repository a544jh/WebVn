import { beforeEach, describe, expect, it } from "vitest"
import {
  exists,
  isSupported,
  listDirectories,
  opfsRoot,
  readBlob,
  readText,
  removeRecursive,
  walk,
  WalkedFile,
} from "../../src/storage/opfs"
import { clearOpfs, failLookups } from "../helpers/opfs"
import { writeFile } from "../../src/storage/opfs"

let dir: FileSystemDirectoryHandle

beforeEach(async () => {
  dir = await clearOpfs("test-scratch-opfs")
})

const walked = async (start: FileSystemDirectoryHandle, path?: string): Promise<WalkedFile[]> => {
  const files: WalkedFile[] = []
  for await (const file of walk(start, path)) files.push(file)
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

const paths = async (start: FileSystemDirectoryHandle, path?: string): Promise<string[]> =>
  (await walked(start, path)).map((file) => file.path)

describe("opfs", () => {
  it("reports that this browser can hold a project", () => {
    expect(isSupported()).toBe(true)
  })

  it("round-trips text", async () => {
    await writeFile(dir, "script.yaml", "story:\n  - Hello\n")

    expect(await readText(dir, "script.yaml")).toBe("story:\n  - Hello\n")
  })

  it("round-trips binary", async () => {
    const bytes = new Uint8Array([0, 1, 2, 253, 254, 255])
    await writeFile(dir, "assets/backgrounds/a.png", new Blob([bytes]))

    const blob = await readBlob(dir, "assets/backgrounds/a.png")
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes)
  })

  it("creates the directories on the way to a nested path", async () => {
    await writeFile(dir, "projects/my-story/assets/sprites/A1/idle.png", "not really a png")

    expect(await readText(dir, "projects/my-story/assets/sprites/A1/idle.png")).toBe("not really a png")
  })

  it("overwrites rather than appending", async () => {
    await writeFile(dir, "script.yaml", "a much longer first version")
    await writeFile(dir, "script.yaml", "short")

    expect(await readText(dir, "script.yaml")).toBe("short")
  })

  it("says whether a path is there", async () => {
    await writeFile(dir, "a/b.txt", "x")

    expect(await exists(dir, "a/b.txt")).toBe(true)
    expect(await exists(dir, "a")).toBe(true)
    expect(await exists(dir, "a/c.txt")).toBe(false)
    expect(await exists(dir, "nowhere/at/all.txt")).toBe(false)
  })

  it("does not call a path absent, or a tree empty, when it could not look", async () => {
    await writeFile(dir, "a/b.txt", "x")

    const restore = failLookups("a")
    try {
      await expect(exists(dir, "a")).rejects.toThrow("The lookup failed")
      await expect(exists(dir, "a/b.txt")).rejects.toThrow("The lookup failed")
      await expect(walked(dir, "a")).rejects.toThrow("The lookup failed")
    } finally {
      restore()
    }
  })

  it("leaves nothing beside the file it wrote", async () => {
    await writeFile(dir, "script.yaml", "story:\n")

    expect(await paths(dir)).toEqual(["script.yaml"])
  })

  it("yields every file under a tree, with paths relative to where the walk started", async () => {
    await writeFile(dir, "manifest.yaml", "id: my-story")
    await writeFile(dir, "assets/backgrounds/a.png", "a")
    await writeFile(dir, "assets/sprites/A1/idle.png", "bb")

    expect(await paths(dir)).toEqual(["assets/backgrounds/a.png", "assets/sprites/A1/idle.png", "manifest.yaml"])
    expect(await paths(dir, "assets")).toEqual(["backgrounds/a.png", "sprites/A1/idle.png"])
  })

  it("skips an entry that vanished between the listing and the read, and throws on anything else", async () => {
    // Stands in for Chromium's swap file, which a walk can list mid-write and then be refused reading.
    await writeFile(dir, "real.txt", "kept")
    const real = await dir.getFileHandle("real.txt")
    const ghost = (name: string, error: DOMException): FileSystemFileHandle =>
      ({ kind: "file", name, getFile: () => Promise.reject(error) } as unknown as FileSystemFileHandle)
    const listing = (entries: Array<[string, FileSystemHandle]>): FileSystemDirectoryHandle =>
      ({
        kind: "directory",
        entries: async function* () {
          yield* entries
        },
      } as unknown as FileSystemDirectoryHandle)

    const gone = new DOMException("gone", "NotFoundError")
    const swapped = listing([
      ["real.txt.crswap", ghost("real.txt.crswap", gone)],
      ["real.txt", real],
    ])
    expect(await paths(swapped)).toEqual(["real.txt"])

    const refused = new DOMException("refused", "NotAllowedError")
    await expect(paths(listing([["locked.txt", ghost("locked.txt", refused)]]))).rejects.toThrow("refused")
  })

  it("carries each file's size, which is the only place a per-project figure can come from", async () => {
    await writeFile(dir, "a.txt", "12345")

    expect((await walked(dir))[0].size).toBe(5)
  })

  it("yields nothing for an empty directory, and nothing for one that is not there", async () => {
    await dir.getDirectoryHandle("empty", { create: true })

    expect(await paths(dir, "empty")).toEqual([])
    expect(await paths(dir, "no-such-directory")).toEqual([])
  })

  it("lists the directories under a path, and nothing for one that is not there", async () => {
    await writeFile(dir, "projects/my-story/manifest.yaml", "x")
    await writeFile(dir, "projects/other/manifest.yaml", "x")
    await writeFile(dir, "projects/loose-file.txt", "x")

    expect((await listDirectories(dir, "projects")).sort()).toEqual(["my-story", "other"])
    expect(await listDirectories(dir, "no-such-directory")).toEqual([])
  })

  it("empties a populated tree, and does not throw on one that is not there", async () => {
    await writeFile(dir, "projects/my-story/assets/backgrounds/a.png", "a")
    await writeFile(dir, "projects/my-story/manifest.yaml", "x")

    await removeRecursive(dir, "projects/my-story")

    expect(await paths(dir)).toEqual([])
    await expect(removeRecursive(dir, "projects/my-story")).resolves.toBeUndefined()
  })

  it("lets the last of two concurrent writes win, however long the earlier one takes", async () => {
    // Lopsided on purpose: "last queued" and "last to finish" differ only when the first write is bigger.
    const big = "x".repeat(8 * 1024 * 1024)
    await Promise.all([writeFile(dir, "script.yaml", big), writeFile(dir, "script.yaml", "second")])

    expect(await readText(dir, "script.yaml")).toBe("second")
    expect(await paths(dir)).toEqual(["script.yaml"])
  })

  it("hands back the origin private file system root", async () => {
    expect((await opfsRoot()).kind).toBe("directory")
  })
})
