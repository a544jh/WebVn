import { AssetDeclaration, DeclaredAsset } from "../core/manifest"
import { Actor, AudioAsset, SpriteInstance, VnPlayerState } from "../core/state"

// The one place an asset id or filename becomes a path, so what is preloaded and what is asked for cannot
// differ. The `assets/` level keeps media apart from the project's own files, and belongs here rather than in
// an AssetResolver, which only says where bytes come from.

const ASSETS = "assets/"
const AUDIO = ASSETS + "audio/"
const BACKGROUNDS = ASSETS + "backgrounds/"
const SPRITES = ASSETS + "sprites/"

export const audioFilePath = (file: string): string => AUDIO + file

export const audioAssetPath = (assets: Record<string, AudioAsset>, id: string): string | undefined => {
  const asset = assets[id]
  return asset === undefined ? undefined : audioFilePath(asset.file)
}

export const backgroundFilePath = (file: string): string => BACKGROUNDS + file

export const backgroundAssetPath = (backgrounds: Record<string, string>, id: string): string | undefined => {
  const file = backgrounds[id]
  return file === undefined ? undefined : backgroundFilePath(file)
}

export const spriteFilePath = (actor: string, file: string): string => `${SPRITES}${actor}/${file}`

export const spriteAssetPath = (actors: Record<string, Actor>, instance: SpriteInstance): string | undefined => {
  const file = actors[instance.actor]?.sprites?.[instance.sprite]
  return file === undefined ? undefined : spriteFilePath(instance.actor, file)
}

export const declaredFilePath = (declaration: AssetDeclaration): string =>
  declaration.kind === "sprite"
    ? spriteFilePath(declaration.actor, declaration.file)
    : declaration.kind === "audio"
    ? audioFilePath(declaration.file)
    : backgroundFilePath(declaration.file)

// The one walk of the three declarations, split by loader.
export const declaredAssets = (state: VnPlayerState): { images: DeclaredAsset[]; audio: DeclaredAsset[] } => {
  const images: DeclaredAsset[] = []
  const audio: DeclaredAsset[] = []

  for (const actor in state.actors) {
    const sprites = state.actors[actor].sprites ?? {}
    for (const id in sprites) {
      images.push({ path: spriteFilePath(actor, sprites[id]), manifestKey: ["actors", actor, "sprites", id] })
    }
  }
  for (const id in state.backgrounds) {
    images.push({ path: backgroundFilePath(state.backgrounds[id]), manifestKey: ["backgrounds", id] })
  }
  for (const id in state.audioAssets) {
    audio.push({ path: audioFilePath(state.audioAssets[id].file), manifestKey: ["audioAssets", id] })
  }

  return { images, audio }
}

// The inverse of `declaredFilePath`: what a path under `assets/` would be declared as.
export type AssetLocation =
  | { readonly kind: "background" | "audio"; readonly file: string }
  | { readonly kind: "sprite"; readonly actor: string; readonly file: string }

export const locateAsset = (path: string): AssetLocation | null => {
  const background = below(path, BACKGROUNDS)
  if (background !== null) return { kind: "background", file: background }
  const track = below(path, AUDIO)
  if (track !== null) return { kind: "audio", file: track }
  const sprite = below(path, SPRITES)
  const slash = sprite?.indexOf("/") ?? -1
  if (sprite === null || slash <= 0 || slash === sprite.length - 1) return null
  return { kind: "sprite", actor: sprite.slice(0, slash), file: sprite.slice(slash + 1) }
}

export const belowAssets = (path: string): string | null => below(path, ASSETS)

const below = (path: string, folder: string): string | null =>
  path.startsWith(folder) && path.length > folder.length ? path.slice(folder.length) : null
