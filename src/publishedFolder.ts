// What the player, publish and URL import share about a published folder. Outside src/storage/ because the
// player needs it, and nothing the player imports may lead to zip.js.

import { seedState, VnManifest } from "./core/manifest"
import { declaredAssets } from "./domRenderer/assetPaths"

export const MANIFEST_FILE = "manifest.yaml"
export const SCRIPT_FILE = "script.yaml"

// If the build splits the player into more chunks, this list has to follow; nothing automated would notice.
// Archive import skips these names, so one that stops being published must still be skipped for older zips.
export const PLAYER_FILES: ReadonlyArray<{ readonly published: string; readonly served: string }> = [
  { published: "index.html", served: "player.html" },
  { published: "playerIndex.js", served: "playerIndex.js" },
]

// The production player that webpack.config.js builds for Publish, free of the dev server's live-reload code.
export const PUBLISHED_PLAYER_FOLDER = "published-player/"

export const pageFolder = (href: string): string => new URL(".", href).href

// Not `response.ok` alone: a single-page-app host answers a missing file with its front page and a 200.
export const isServedFile = (response: Response): boolean =>
  response.ok && !(response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")

export const publishedFiles = (manifest: VnManifest): string[] => {
  const { images, audio } = declaredAssets(seedState(manifest))
  return [MANIFEST_FILE, SCRIPT_FILE, ...new Set([...images, ...audio].map((asset) => asset.path))]
}

export type FolderAddress =
  | { readonly kind: "folder"; readonly url: string }
  | { readonly kind: "refused"; readonly problem: string }

// An address carrying `vn` is a player link and is refused. A last segment without a dot gets its `/` here,
// because GitHub Pages' own redirect to `/name/` has no CORS header and cannot be followed.
export const publishedFolderAt = (typed: string): FolderAddress => {
  let url: URL
  try {
    url = new URL(typed.trim())
  } catch (e) {
    return { kind: "refused", problem: NOT_AN_ADDRESS }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "refused", problem: NOT_AN_ADDRESS }
  if (url.searchParams.has("vn")) return { kind: "refused", problem: PLAYER_LINK }

  url.search = ""
  url.hash = ""
  const last = url.pathname.slice(url.pathname.lastIndexOf("/") + 1)
  if (last.includes(".")) url.pathname = url.pathname.slice(0, url.pathname.length - last.length)
  else if (last !== "") url.pathname += "/"
  return { kind: "folder", url: url.href }
}

const NOT_AN_ADDRESS = "That is not a web address. Paste one that starts with https:// or http://."
const PLAYER_LINK =
  "That is a player link. It carries a script but no art or audio - paste the address of the published folder instead."
