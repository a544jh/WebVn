import { AssetDeclaration, AssetKind } from "../core/manifest"
import { DEFAULT_ACTOR_ID, NARRATOR_ACTOR_ID, VnPlayerState } from "../core/state"
import { audioFilePath, backgroundFilePath, spriteFilePath } from "../domRenderer/assetPaths"

// What the manifest declares, as the tree the asset panel draws. Files nothing declares are kept out,
// in undeclaredFiles.ts, so that whatever offers ids from this walk never offers a file.

interface LeafFields {
  readonly id: string
  readonly file: string
  readonly path: string
  // The key path in manifest.yaml, which is also what `loadAssets` reports a failed load under.
  readonly manifestKey: (string | number)[]
}

export type DeclaredLeaf =
  | ({ readonly kind: Exclude<AssetKind, "sprite"> } & LeafFields)
  | ({ readonly kind: "sprite"; readonly actor: string } & LeafFields)

export interface DeclaredBranch {
  readonly name: string
  readonly key: string
  readonly leaves: DeclaredLeaf[]
  readonly branches: DeclaredBranch[]
}

// Rows are identified by key rather than by path, because two ids may name the same file.
export const leafKey = (manifestKey: (string | number)[]): string => manifestKey.join("/")

export const branchCount = (branch: DeclaredBranch): number => branch.leaves.length + branch.branches.length

export const nothingDeclared = (groups: DeclaredBranch[]): boolean => groups.every((group) => branchCount(group) === 0)

export const declaredGroups = (state: VnPlayerState): DeclaredBranch[] => [
  {
    name: "Backgrounds",
    key: "backgrounds",
    branches: [],
    leaves: Object.entries(state.backgrounds).map(([id, file]) => ({
      kind: "background",
      id,
      file,
      path: backgroundFilePath(file),
      manifestKey: ["backgrounds", id],
    })),
  },
  {
    name: "Audio",
    key: "audioAssets",
    branches: [],
    leaves: Object.entries(state.audioAssets).map(([id, asset]) => ({
      kind: "audio",
      id,
      file: asset.file,
      path: audioFilePath(asset.file),
      manifestKey: ["audioAssets", id],
    })),
  },
  { name: "Actors", key: "actors", leaves: [], branches: actorBranches(state) },
]

export const actorBranches = (state: VnPlayerState): DeclaredBranch[] =>
  Object.entries(state.actors)
    .filter(([id]) => declaresActor(state, id))
    .map(([actor, declared]) => ({
      name: actor,
      key: leafKey(["actors", actor]),
      branches: [],
      leaves: Object.entries(declared.sprites ?? {}).map(([id, file]) => ({
        kind: "sprite" as const,
        actor,
        id,
        file,
        path: spriteFilePath(actor, file),
        manifestKey: ["actors", actor, "sprites", id],
      })),
    }))

// `seedActors` adds `default` and `narrator` to every state, so those two count as declared only once
// they declare a sprite.
export const declaresActor = (state: VnPlayerState, id: string): boolean => {
  const actor = state.actors[id]
  return actor !== undefined && (!isEngineActor(id) || Object.keys(actor.sprites ?? {}).length > 0)
}

export const declaredLeaf = (state: VnPlayerState, declaration: AssetDeclaration): DeclaredLeaf | undefined => {
  const [backgrounds, audio, actors] = declaredGroups(state)
  const { id } = declaration
  if (declaration.kind === "sprite") {
    const { actor } = declaration
    return actors.branches.find((branch) => branch.name === actor)?.leaves.find((leaf) => leaf.id === id)
  }
  return (declaration.kind === "background" ? backgrounds : audio).leaves.find((leaf) => leaf.id === id)
}

const isEngineActor = (id: string): boolean => id === DEFAULT_ACTOR_ID || id === NARRATOR_ACTOR_ID
