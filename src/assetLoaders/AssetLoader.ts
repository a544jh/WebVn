export interface AssetLoader<T> {
  registerAsset(path: string): void
  getAsset(path: string): T | null | undefined
  loadAsset(path: string): Promise<void>
  // Resolves with the paths that failed instead of rejecting: declaring an asset before its file exists is
  // normal. A failed path is reported again on later loads but never retried.
  loadAll(): Promise<string[]>
  // Forgets every asset and every failure. Needed when a file's bytes change under the same path, since
  // `loadAsset` returns early on a path it already holds.
  clear(): void
}
