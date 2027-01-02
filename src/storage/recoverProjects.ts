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

const sweepResidue = async (): Promise<void> => {
  for (const directory of await listProjectDirectories()) {
    try {
      await sweepUnlessProject(directory)
    } catch (e) {
      console.warn(`Could not tell whether ${directory} is a project, or could not remove it`, e)
    }
  }
}

// A manifest with no script is not swept: `createProject` passes through that state.
const sweepUnlessProject = async (directory: string): Promise<void> => {
  if (await isProject(directory)) return

  // A rename or import running in another tab is manifest-less until it commits, and holds this lock.
  const lock = await takeProjectLock(directory)
  if (lock === null) return
  try {
    // Asked again, because that tab may have committed and let go of the lock since the first answer.
    if (await isProject(directory)) return
    await deleteProject(directory)
  } finally {
    await lock.release()
  }
}
