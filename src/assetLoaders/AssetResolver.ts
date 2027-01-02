// Where a file's bytes come from: a path inside the project (`assets/backgrounds/a.png`) to a URL an element
// can load. Which file an id means is src/domRenderer/assetPaths.ts's question.
export interface AssetResolver {
  resolve(path: string): Promise<string>
}

// The player's resolver. `base` is the published folder's address.
export class RelativePathResolver implements AssetResolver {
  constructor(private base?: string) {}

  public resolve(path: string): Promise<string> {
    return Promise.resolve(this.base === undefined ? path : new URL(path, this.base).href)
  }
}
