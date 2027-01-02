import { takeProjectLock } from "./projectLock"
import {
  completeRename,
  deleteProject,
  isProject,
  listProjectDirectories,
  readEditorState,
  recordPendingRename,
} from "./projectStore"

// Finishes a rename whose tab was killed, and deletes the manifest-less directories that crashed renames and
// imports leave. Runs before every walk of the project list, so the list never shows a row about to go.
export const recoverProjects = async (): Promise<void> => {
  await attempt(finishInterruptedRename)
  await attempt(sweepResidue)
}

// Must never stop the picker drawing, which is the author's only way to their projects. A browser can refuse
// the delete; the marker then stays for the next render to retry.
const attempt = async (step: () => Promise<void>): Promise<void> => {
  try {
    await step()
  } catch (e) {
    console.warn("Could not finish tidying the project store - the library is listed anyway", e)
  }
}

// The marker is only a hint about where to look. The destination's manifest decides: without one the rename
// never committed, with one only the clean-up is left.
const finishInterruptedRename = async (): Promise<void> => {
  const { pendingRename } = await readEditorState()
  if (pendingRename === undefined) return
  const { from, to } = pendingRename

  if (!(await isProject(to))) {
    await recordPendingRename(null)
    return
  }

  // Once committed, both directories are valid projects, so another tab may have the source open.
  const lock = await takeProjectLock(from)
  if (lock === null) return
  try {
    await completeRename(from, to)
  } finally {
    await lock.release()
  }
}

// A manifest with no script is not swept: `createProject` passes through that state.
const sweepResidue = async (): Promise<void> => {
  for (const directory of await listProjectDirectories()) {
    if (await isProject(directory)) continue

    // A rename or import running in another tab is manifest-less until it commits, and holds this lock.
    const lock = await takeProjectLock(directory)
    if (lock === null) continue
    try {
      await deleteProject(directory)
    } catch (e) {
      console.warn(`Could not remove ${directory}, which is not a project`, e)
    } finally {
      await lock.release()
    }
  }
}
