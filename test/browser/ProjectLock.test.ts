import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { takeProjectLock, ProjectLock } from "../../src/storage/projectLock"
import { createProject, readEditorState } from "../../src/storage/projectStore"
import { clearOpfsStore } from "../helpers/opfs"
import { bootStoredEditor, releaseStoredEditorLock } from "../helpers/vnHarness"

const SCRATCH = "test-scratch-project-lock"

const DIRECTORY = "lock-test-story"

const MANIFEST = `formatVersion: 1
id: ${DIRECTORY}
title: Lock Test
`

const SCRIPT = "story:\n  - Locked\n"

let taken: ProjectLock[] = []

const holdAsAnotherTab = async (directory: string): Promise<ProjectLock> => {
  const lock = await takeProjectLock(directory)
  if (lock === null) throw new Error("the lock was already held before the test started")
  taken.push(lock)
  return lock
}

const heldLockNames = async (): Promise<string[]> =>
  ((await navigator.locks.query()).held ?? []).map((info) => info.name ?? "")

beforeEach(async () => {
  await releaseStoredEditorLock()
  await clearOpfsStore(SCRATCH)
  await createProject(DIRECTORY, { manifestText: MANIFEST, scriptText: SCRIPT })
})

afterEach(async () => {
  await Promise.all(taken.map((lock) => lock.release()))
  taken = []
})

describe("navigator.locks", () => {
  it("refuses a second exclusive request while the first is held, and grants it after a release", async () => {
    const first = await holdAsAnotherTab(DIRECTORY)

    expect(await takeProjectLock(DIRECTORY)).toBe(null)

    await first.release()
    const second = await takeProjectLock(DIRECTORY)
    expect(second).not.toBe(null)
    await second?.release()
  })

  it("holds the lock for the life of the session rather than releasing it on the next tick", async () => {
    await holdAsAnotherTab(DIRECTORY)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(await heldLockNames()).toContain(`vn-project-${DIRECTORY}`)
  })
})

describe("booting a second tab on one project", () => {
  it("takes the lock, holds it afterwards, and records what it opened", async () => {
    const booted = await bootStoredEditor(DIRECTORY)

    expect(booted.kind).toBe("booted")
    expect(await heldLockNames()).toContain(`vn-project-${DIRECTORY}`)
    expect(Object.keys((await readEditorState()).lastOpened ?? {})).toEqual([DIRECTORY])
  })

  it("refuses cleanly when the lock cannot be taken, mounting nothing and writing nothing", async () => {
    await holdAsAnotherTab(DIRECTORY)

    const booted = await bootStoredEditor(DIRECTORY)

    expect(booted.kind).toBe("refused")
    if (booted.kind === "booted") throw new Error("unreachable")
    expect(booted.reason).toContain("another tab")
    expect((await readEditorState()).lastOpened).toEqual({})
  })
})
