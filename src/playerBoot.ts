import { RelativePathResolver } from "./assetLoaders/AssetResolver"
import { DeclaredAsset, seedState } from "./core/manifest"
import { VnPlayer } from "./core/player"
import { loadSaveData } from "./core/save"
import { DomRenderer } from "./domRenderer/DomRenderer"
import { isServedFile, MANIFEST_FILE, SCRIPT_FILE } from "./publishedFolder"
import { decodePayload } from "./scriptUrl"
import { YamlParser } from "./yamlParser/YamlParser"

// The standalone player's boot. With no payload it plays the published folder it is served from.

export interface PlayerBootOptions {
  readonly root: HTMLDivElement
  readonly container?: HTMLElement
  // Absolute and ending in `/`. Told rather than worked out, because a suite's own page is not the folder.
  readonly folder: string
  readonly payload: string | null
}

export interface BootedPlayer {
  readonly kind: "booted"
  readonly player: VnPlayer
  readonly renderer: DomRenderer
  readonly missing: readonly DeclaredAsset[]
  readonly firstStop: Promise<void>
}

export interface RefusedPlayer {
  readonly kind: "refused"
  readonly reason: string
  readonly details?: unknown
}

export type PlayerBoot = BootedPlayer | RefusedPlayer

const refuse = (problem: string, details?: unknown): RefusedPlayer => ({
  kind: "refused",
  reason: `The VN could not be loaded: ${problem}.`,
  details,
})

// A page opened from `file:` may not fetch its neighbours, so the YAML fails even though images would load.
const FROM_DISK =
  "it has to be opened from a web host, and opening index.html straight from your computer will not start it"

const fetchDocuments = async (folder: string): Promise<[string, string] | RefusedPlayer> => {
  const onDisk = new URL(folder).protocol === "file:"
  const texts: string[] = []
  for (const file of [MANIFEST_FILE, SCRIPT_FILE]) {
    const response = await fetch(new URL(file, folder)).catch((e: unknown) => e)
    if (!(response instanceof Response) || !isServedFile(response)) {
      return onDisk ? refuse(FROM_DISK, response) : refuse(`its ${file} would not load`, response)
    }
    texts.push(await response.text())
  }
  return [texts[0], texts[1]]
}

export const bootPlayer = async (options: PlayerBootOptions): Promise<PlayerBoot> => {
  let documents: [string, string] | RefusedPlayer
  if (options.payload === null) documents = await fetchDocuments(options.folder)
  else {
    // No falling back to the demo: playing another story would hide that the link is broken.
    documents = await decodePayload(options.payload).catch((e: unknown) =>
      refuse("its player link could not be read", e)
    )
  }
  if (!Array.isArray(documents)) return documents
  const [manifestText, script] = documents

  const [manifest, manifestErrors] = YamlParser.parseManifest(manifestText)
  if (manifest === null) {
    return refuse(
      `its ${MANIFEST_FILE} does not parse`,
      manifestErrors.map((e) => `L${e.location.startLine}: ${e.message}`).join("\n")
    )
  }

  document.title = manifest.title

  const player = new VnPlayer(seedState(manifest), loadSaveData(manifest.id))
  const renderer = new DomRenderer(options.root, player, {
    container: options.container,
    resolver: new RelativePathResolver(options.folder),
  })

  const [state, scriptErrors] = YamlParser.parseStory(script, manifest)
  // Not a refusal: a script with errors is still playable (ADR 0002).
  if (scriptErrors.length > 0) {
    console.warn("Script errors:\n" + scriptErrors.map((e) => `L${e.location.startLine}: ${e.message}`).join("\n"))
  }
  const missing = await renderer.loadAssets(state)
  if (missing.length > 0) {
    console.warn("Declared files that could not be loaded: " + missing.map((asset) => asset.path).join(", "))
  }

  const firstStop = new Promise<void>((resolve) => {
    const stopped = () => {
      if (!player.state.stopAfterRender) return
      renderer.onFinishedCallbacks.splice(renderer.onFinishedCallbacks.indexOf(stopped), 1)
      resolve()
    }
    renderer.onFinishedCallbacks.push(stopped)
  })
  renderer.loadStory(state, true)

  return { kind: "booted", player, renderer, missing, firstStop }
}
