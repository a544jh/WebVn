import { VnPlayer } from "./core/player"
import { DomRenderer } from "./domRenderer/DomRenderer"
import "./player.html"

import { bootPlayer } from "./playerBoot"
import { pageFolder } from "./publishedFolder"

declare global {
  interface Window {
    vnPlayer: VnPlayer
    vnDomRenderer: DomRenderer
  }
}

const vnDivContainer = document.getElementById("vn-div-container") as HTMLDivElement
const vnDiv = document.getElementById("vn-div") as HTMLDivElement

bootPlayer({
  root: vnDiv,
  container: vnDivContainer,
  folder: pageFolder(location.href),
  payload: new URLSearchParams(location.search).get("vn"),
})
  .then((booted) => {
    if (booted.kind === "refused") {
      showLoadError(booted.reason, booted.details)
      return
    }
    window.vnPlayer = booted.player
    window.vnDomRenderer = booted.renderer
    document.getElementById("vn-btn-fullscreen")?.addEventListener("click", () => booted.renderer.enterFullscreen())
  })
  .catch((e) => showLoadError("The VN could not be loaded.", e))

function showLoadError(reason: string, details: unknown): void {
  if (details !== undefined) console.error(details)
  const message = document.createElement("p")
  message.textContent = reason
  vnDiv.appendChild(message)
}
