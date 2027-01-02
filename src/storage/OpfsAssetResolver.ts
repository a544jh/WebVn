import { AssetResolver } from "../assetLoaders/AssetResolver"
import { readProjectFile } from "./projectStore"

export class OpfsAssetResolver implements AssetResolver {
  constructor(private directory: string) {}

  public async resolve(path: string): Promise<string> {
    const blob = await readProjectFile(this.directory, path)
    // Never revoked: `getAsset` hands out clones, and a clone re-loads its `src`, so a revoked URL is an
    // element that silently never loads.
    return URL.createObjectURL(blob)
  }
}
