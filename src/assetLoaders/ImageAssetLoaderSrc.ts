import { AssetLoader } from "./AssetLoader"
import { AssetResolver, RelativePathResolver } from "./AssetResolver"
import { loadAllOf } from "./loadAll"

export class ImageAssetLoaderSrc implements AssetLoader<HTMLImageElement> {
  private assets: Record<string, HTMLImageElement | null> = {}
  private readonly failed: Set<string> = new Set()
  private resolver: AssetResolver

  constructor(resolver: AssetResolver = new RelativePathResolver()) {
    this.resolver = resolver
  }

  // Idempotent: every load registers the whole project again, and must not drop what is already decoded.
  public registerAsset(path: string): void {
    if (this.assets[path] === undefined) this.assets[path] = null
  }

  public getAsset(path: string): HTMLImageElement | null | undefined {
    const asset = this.assets[path]
    if (asset === null || asset === undefined) {
      return asset
    }
    return asset.cloneNode() as HTMLImageElement
  }

  public async loadAsset(path: string): Promise<void> {
    if (this.assets[path] !== undefined && this.assets[path] !== null) {
      return
    }
    const img = await loadImage(await this.resolver.resolve(path))
    // Keyed by the logical path, not the URL: render-time lookups and failure reports both use the path.
    this.assets[path] = img
  }

  public loadAll(): Promise<string[]> {
    return loadAllOf(Object.keys(this.assets), this.failed, this.loadAsset.bind(this))
  }

  public clear(): void {
    this.assets = {}
    this.failed.clear()
  }
}

export const loadImage = async (url: string): Promise<HTMLImageElement> => {
  const img = new Image()
  img.src = url
  await img.decode()
  return img
}
