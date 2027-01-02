import { AssetDeclaration } from "../core/manifest"
import { VnPlayerState } from "../core/state"
import { AssetLocation, belowAssets, declaredAssets, locateAsset } from "../domRenderer/assetPaths"
import { validateActorId } from "../yamlParser/parseManifest"

// The files under assets/ that no declaration points at, in the groups the asset panel draws.

export interface UndeclaredFile {
  readonly path: string
  readonly name: string
  // Null where nothing could declare it: outside the three groups' folders, or in a sprite folder whose
  // name no actor could have.
  readonly declares: AssetLocation | null
}

export interface UndeclaredSprites {
  readonly actor: string
  readonly files: UndeclaredFile[]
}

export interface UndeclaredFiles {
  readonly backgrounds: UndeclaredFile[]
  readonly audio: UndeclaredFile[]
  readonly sprites: UndeclaredSprites[]
  readonly other: UndeclaredFile[]
}

// Only under assets/: the storer writes into the project root, where a listing can catch Chromium's
// temporary .crswap files.
export const undeclaredFiles = (listing: Iterable<string>, state: VnPlayerState): UndeclaredFiles => {
  const { images, audio } = declaredAssets(state)
  const declared = new Set([...images, ...audio].map((asset) => asset.path))

  const backgrounds: UndeclaredFile[] = []
  const tracks: UndeclaredFile[] = []
  const sprites = new Map<string, UndeclaredFile[]>()
  const other: UndeclaredFile[] = []

  for (const path of [...listing].sort(byPath)) {
    const name = belowAssets(path)
    if (name === null || declared.has(path)) continue

    const location = locateAsset(path)
    if (location === null) {
      other.push({ path, name, declares: null })
    } else if (location.kind === "sprite") {
      const files = sprites.get(location.actor) ?? []
      files.push({ path, name: location.file, declares: validateActorId(location.actor) === null ? location : null })
      sprites.set(location.actor, files)
    } else {
      ;(location.kind === "background" ? backgrounds : tracks).push({ path, name: location.file, declares: location })
    }
  }

  return {
    backgrounds,
    audio: tracks,
    sprites: [...sprites.keys()].sort(byPath).map((actor) => ({ actor, files: sprites.get(actor) ?? [] })),
    other,
  }
}

export const nothingUndeclared = (files: UndeclaredFiles): boolean =>
  files.backgrounds.length === 0 && files.audio.length === 0 && files.sprites.length === 0 && files.other.length === 0

export const declarationOf = (location: AssetLocation, id: string): AssetDeclaration => ({ ...location, id })

const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
