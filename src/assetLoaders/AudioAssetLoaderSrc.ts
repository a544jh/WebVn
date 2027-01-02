import { AssetLoader } from "./AssetLoader"
import { AssetResolver, RelativePathResolver } from "./AssetResolver"
import { loadAllOf } from "./loadAll"

export class AudioAssetLoaderSrc implements AssetLoader<HTMLAudioElement> {
  private assets: Record<string, HTMLAudioElement | null> = {}
  private readonly failed: Set<string> = new Set()
  private resolver: AssetResolver

  constructor(resolver: AssetResolver = new RelativePathResolver()) {
    this.resolver = resolver
  }

  public registerAsset(path: string): void {
    if (this.assets[path] === undefined) this.assets[path] = null
  }

  public getAsset(path: string): HTMLAudioElement | null | undefined {
    const asset = this.assets[path]
    if (asset === null || asset === undefined) {
      return asset
    }
    return asset.cloneNode() as HTMLAudioElement
  }

  public async loadAsset(path: string): Promise<void> {
    if (this.assets[path] !== undefined && this.assets[path] !== null) {
      return
    }
    const audio = await loadAudio(await this.resolver.resolve(path)).catch(() => {
      throw new Error("Could not load " + path)
    })
    this.assets[path] = audio
  }

  public loadAll(): Promise<string[]> {
    return loadAllOf(Object.keys(this.assets), this.failed, this.loadAsset.bind(this))
  }

  public clear(): void {
    this.assets = {}
    this.failed.clear()
  }
}

export const loadAudio = (url: string): Promise<HTMLAudioElement> => {
  const audio = new Audio(url)
  return new Promise((resolve, reject) => {
    audio.addEventListener("canplaythrough", () => resolve(audio))
    // A missing file never fires `canplaythrough`, so without this the promise stays pending forever.
    audio.addEventListener("error", () => reject(new Error("Could not load " + url)))
  })
}
