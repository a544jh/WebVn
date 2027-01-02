import { describe, expect, it } from "vitest"
import { AssetResolver } from "../../src/assetLoaders/AssetResolver"
import { ImageAssetLoaderSrc } from "../../src/assetLoaders/ImageAssetLoaderSrc"

// The loaders hand out clones, and a clone loads its src again. A revoked object URL therefore draws a blank
// element with nothing thrown or logged, which is why OpfsAssetResolver never revokes one.

const IMAGE_FILE = "/test-assets/assets/backgrounds/a.png"
const LOGICAL_PATH = "assets/backgrounds/a.png"

class ObjectUrlResolver implements AssetResolver {
  public url = ""
  constructor(private blob: Blob) {}
  public resolve(): Promise<string> {
    this.url = URL.createObjectURL(this.blob)
    return Promise.resolve(this.url)
  }
}

const loadedFromObjectUrl = async (): Promise<{ loader: ImageAssetLoaderSrc; resolver: ObjectUrlResolver }> => {
  const blob = await (await fetch(IMAGE_FILE)).blob()
  const resolver = new ObjectUrlResolver(blob)
  const loader = new ImageAssetLoaderSrc(resolver)
  loader.registerAsset(LOGICAL_PATH)
  expect(await loader.loadAll()).toEqual([])
  return { loader, resolver }
}

const clonePaints = async (elem: HTMLImageElement | null | undefined): Promise<boolean> => {
  if (elem === null || elem === undefined) throw new Error("getAsset handed back nothing at all")
  try {
    await elem.decode()
  } catch (e) {
    return false
  }
  return elem.naturalWidth > 0
}

describe("object URL lifetime", () => {
  it("paints every clone taken while the URL is live", async () => {
    const { loader, resolver } = await loadedFromObjectUrl()

    expect(await clonePaints(loader.getAsset(LOGICAL_PATH))).toBe(true)
    expect(await clonePaints(loader.getAsset(LOGICAL_PATH))).toBe(true)
    expect(await clonePaints(loader.getAsset(LOGICAL_PATH))).toBe(true)

    URL.revokeObjectURL(resolver.url)
  })

  it("hands back a clone that silently never loads once the URL is revoked", async () => {
    const { loader, resolver } = await loadedFromObjectUrl()
    expect(await clonePaints(loader.getAsset(LOGICAL_PATH))).toBe(true)

    URL.revokeObjectURL(resolver.url)

    expect(await clonePaints(loader.getAsset(LOGICAL_PATH))).toBe(false)
  })
})
