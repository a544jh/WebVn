import { ConsecutiveIntegerSet } from "../lib/ConsecutiveIntegerSet"
import { Actor, Actors, AudioAsset, DefaultActor, NARRATOR_ACTOR_ID, TextMode, VnPlayerState } from "./state"

// What a project declares about itself. An input to the parser, never a live field: `seedState` copies it
// into the starting state (ADR 0001). The maps are keyed by the id the script names, so a file can be
// renamed without touching the story.
export interface VnManifest {
  readonly id: string
  readonly title: string
  readonly actors: Record<string, Actor>
  readonly backgrounds: Record<string, string>
  readonly audioAssets: Record<string, AudioAsset>
}

export type AssetKind = "background" | "audio" | "sprite"

export type AssetDeclaration =
  | { readonly kind: Exclude<AssetKind, "sprite">; readonly id: string; readonly file: string }
  | { readonly kind: "sprite"; readonly actor: string; readonly id: string; readonly file: string }

// `key` is the manifest key path that declared it, which is what lets a failed load mark the right line.
export interface DeclaredAsset {
  readonly path: string
  readonly manifestKey: (string | number)[]
}

const DEFAULT_ACTOR: DefaultActor = {
  textColor: "white",
  nameTagColor: "white",
}

// `default` merges field by field over the engine's; any other actor replaces it whole.
function seedActors(manifest: VnManifest): Actors {
  return {
    ...manifest.actors,
    default: { ...DEFAULT_ACTOR, ...manifest.actors.default },
    [NARRATOR_ACTOR_ID]: manifest.actors[NARRATOR_ACTOR_ID] ?? {},
  }
}

export function seedState(manifest: VnManifest): VnPlayerState {
  return {
    id: manifest.id,
    title: manifest.title,
    actors: seedActors(manifest),
    backgrounds: { ...manifest.backgrounds },
    audioAssets: { ...manifest.audioAssets },
    commandIndex: 0,
    commandsApplied: 0,
    commands: [],
    labels: {},
    stopAfterRender: false,
    mode: TextMode.ADV,
    animatableState: {
      text: null,
      freeformInsertionPoint: { x: 0, y: 0, width: 1 },
      freeformText: [],
      sprites: {},
      background: {
        image: "#FFFFFF",
        panDuration: 0,
        panFrom: { x: 0, y: 0, w: 0, h: 0 },
        panTo: { x: 0, y: 0, w: 0, h: 0 },
        waitForPan: false,
        transition: "fade",
        transitionDuration: 0,
        shouldTransition: false,
      },
      audio: {
        bgm: null,
        loopBgm: true,
        sfx: null,
      },
    },
    decision: null,
    variables: {},
    seenCommands: new ConsecutiveIntegerSet(),
  }
}

// An id a script names, expecting the manifest to declare it.
export type Reference =
  | { readonly kind: "background"; readonly id: string }
  | { readonly kind: "audio"; readonly id: string }
  | { readonly kind: "actor"; readonly id: string }
  | { readonly kind: "sprite"; readonly actor: string; readonly id: string }

// Shared by the parse-time warning and the renderers' throws, so both say the same thing.
export function undeclaredMessage(reference: Reference): string {
  switch (reference.kind) {
    case "background":
      return `No background is declared as ${reference.id}`
    case "audio":
      return `No audio asset is declared as ${reference.id}`
    case "actor":
      return `No actor is declared as ${reference.id}`
    case "sprite":
      return `Actor ${reference.actor} declares no sprite named ${reference.id}`
  }
}
