// One tab per project, or two tabs would silently overwrite each other's edits. A Web Lock rather than stored
// state, because a killed tab releases it by itself.

export interface ProjectLock {
  // Resolves once the lock is actually gone; a re-request that does not await this is refused.
  release(): Promise<void>
}

export const areLocksSupported = (): boolean => typeof navigator !== "undefined" && navigator.locks !== undefined

// Keyed on the directory, which writes address, not on the manifest's id, which the author can edit.
const lockName = (directory: string): string => `vn-project-${directory}`

// Null when the lock is held, by another tab or by this one: it is not reentrant.
export const takeProjectLock = async (directory: string): Promise<ProjectLock | null> => {
  const granted = deferred<boolean>()
  // A Web Lock is held while its callback's promise is pending; `release` settles this one.
  const holding = deferred<void>()

  const request = navigator.locks.request(lockName(directory), { mode: "exclusive", ifAvailable: true }, (lock) => {
    if (lock === null) {
      granted.resolve(false)
      return
    }
    granted.resolve(true)
    return holding.promise
  })
  // Without this, a request that rejects before its callback runs leaves the await below hanging.
  request.catch(() => granted.resolve(false))

  if (!(await granted.promise)) return null
  return {
    release: async () => {
      holding.resolve()
      await request
    },
  }
}

const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void } => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
