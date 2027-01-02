let asked: Promise<boolean> | null = null

export const requestPersistence = (): Promise<boolean> => {
  if (asked === null) asked = ask()
  return asked
}

const ask = async (): Promise<boolean> => {
  if (typeof navigator.storage?.persist !== "function") {
    console.warn("This browser cannot be asked to keep the project store, so it may be evicted under storage pressure")
    return false
  }
  const granted = await navigator.storage.persist().catch(() => false)
  if (!granted) {
    console.warn("The browser refused to keep the project store, so it may be evicted under storage pressure")
  }
  return granted
}

// Null when the browser will not say, which callers treat as a reason to proceed.
export const availableBytes = async (): Promise<number | null> => {
  if (typeof navigator.storage?.estimate !== "function") return null
  const { quota, usage } = await navigator.storage.estimate().catch(() => ({ quota: undefined, usage: undefined }))
  if (quota === undefined || usage === undefined) return null
  return Math.max(0, quota - usage)
}

export const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`

export const sizeLabel = (bytes: number): string =>
  bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : megabytes(bytes)

export const isPersisted = async (): Promise<boolean> => {
  if (typeof navigator.storage?.persisted !== "function") return false
  return navigator.storage.persisted().catch(() => false)
}
