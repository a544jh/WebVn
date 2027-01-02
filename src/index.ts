import { VnPlayer } from "./core/player"
import { PathStep } from "./core/vnPath"
import { DomRenderer } from "./domRenderer/DomRenderer"
import { JumpMode, VnEditor } from "./editor/editor"
import "./index.html"
import "./chrome/chrome.css"
import "./debugPanel.css"

import "codemirror/lib/codemirror.css"

import { icon } from "./chrome/icons"
import { encodePayload, playerUrl } from "./scriptUrl"
import { BootedEditor, unsupportedBrowserReason } from "./editorBoot"
import { downloadBlob } from "./chrome/download"
import { exportProject } from "./storage/archive"
import { AppShell } from "./AppShell"
import { browserNavigation } from "./projectUrl"
import { pageFolder, PUBLISHED_PLAYER_FOLDER } from "./publishedFolder"
import { face, gateOnManifest, wireJumpRefusal, wirePublish } from "./sessionTools"

declare global {
  interface Window {
    vnPlayer: VnPlayer
    vnDomRenderer: DomRenderer
  }
}

const pickerDiv = document.getElementById("vn-picker") as HTMLDivElement
const sessionDiv = document.getElementById("vn-session") as HTMLDivElement
const vnDivContainer = document.getElementById("vn-div-container") as HTMLDivElement
const vnDiv = document.getElementById("vn-div") as HTMLDivElement
const vnEditorDiv = document.getElementById("vn-editor") as HTMLDivElement
const vnAssetPanelDiv = document.getElementById("vn-asset-panel") as HTMLDivElement
const vnLabelPanelDiv = document.getElementById("vn-label-panel") as HTMLDivElement
const backButton = document.getElementById("vn-btn-back") as HTMLButtonElement
const sessionTitle = document.getElementById("vn-session-title") as HTMLSpanElement

// Aborted when the session closes: the buttons outlive it, and a second boot would stack listeners on them.
let wiring = new AbortController()

// Wiring only: this module boots itself on import, so anything with a decision in it belongs where a test can
// reach it.
const shell = new AppShell(
  { pickerDiv, sessionDiv, vnDiv, vnEditorDiv, vnAssetPanelDiv, vnLabelPanelDiv, vnDivContainer },
  {
    onOpen: (booted) => {
      const { player, renderer, editor } = booted
      window.vnPlayer = player
      window.vnDomRenderer = renderer
      sessionTitle.textContent = player.state.title

      wiring = new AbortController()
      wireDebugPanel(player, renderer)
      wireJumpMode(editor)
      wireJumpRefusal(editor, document.getElementById("vn-session-message") as HTMLSpanElement)
      wireFullscreen(renderer)
      wireCopyPlayerLink(editor)
      wireExportZip(booted)
      wirePublish(
        document.getElementById("vn-btn-publish") as HTMLButtonElement,
        booted,
        { playerFolder: new URL(PUBLISHED_PLAYER_FOLDER, location.href).href, deliver: downloadBlob },
        wiring.signal
      )
    },
    onClose: () => wiring.abort(),
    navigation: browserNavigation(),
    demoFolder: pageFolder(location.href),
  }
)

boot().catch((e) => refuseToLoad("Something went wrong opening your project.", e))

async function boot(): Promise<void> {
  const unsupported = unsupportedBrowserReason()
  if (unsupported !== null) {
    refuseToLoad(unsupported)
    return
  }

  backButton.prepend(icon("chevron-left", 14))
  backButton.addEventListener("click", () => void shell.backToProjects())

  await shell.start()
}

function refuseToLoad(reason: string, details?: unknown): void {
  if (details !== undefined) console.error(details)
  const message = document.createElement("p")
  message.textContent = reason
  pickerDiv.replaceChildren(message)
}

function wireJumpMode(editor: VnEditor): void {
  // Read as well as listened for: Firefox restores the checked radio on a refresh without a change event, and
  // the radio outlives each session while the editor starts at its default.
  const checked = document.querySelector<HTMLInputElement>('input[name="vn-jump-mode"]:checked')
  if (checked !== null) editor.setJumpMode(checked.value as JumpMode)

  document.getElementById("vn-jump-mode")?.addEventListener(
    "change",
    (e) => {
      editor.setJumpMode((e.target as HTMLInputElement).value as JumpMode)
    },
    { signal: wiring.signal }
  )
}

function wireFullscreen(renderer: DomRenderer): void {
  const button = document.getElementById("vn-btn-fullscreen") as HTMLButtonElement
  face(button, "maximize", "Fullscreen")
  button.addEventListener("click", () => renderer.enterFullscreen(), { signal: wiring.signal })
}

function wireCopyPlayerLink(editor: VnEditor): void {
  const message = document.getElementById("vn-session-message") as HTMLSpanElement
  const button = document.getElementById("vn-btn-copy-player-link") as HTMLButtonElement
  face(button, "link", "Copy player link")

  const copyPlayerLink = async () => {
    const url = playerUrl(await encodePayload(editor.getManifestText(), editor.getScript()), location.href)
    try {
      await navigator.clipboard.writeText(url)
      message.textContent = "Copied the player link to the clipboard"
    } catch (e) {
      console.log(url)
      message.textContent = "Could not write to the clipboard - the link is in the console instead"
    }
  }
  button.addEventListener("click", () => void copyPlayerLink(), { signal: wiring.signal })
  message.textContent = ""

  gateOnManifest(editor, button, "manifest.yaml does not parse - a link copied now would not load")
}

function wireExportZip(session: BootedEditor): void {
  const message = document.getElementById("vn-session-message") as HTMLSpanElement
  const button = document.getElementById("vn-btn-export-zip") as HTMLButtonElement
  face(button, "upload", "Export ZIP")

  const exportZip = async () => {
    button.disabled = true
    button.textContent = "Exporting\u2026"
    try {
      await session.storing.flush()
      const result = await exportProject(session.directory)
      if (result.kind === "refused") {
        message.textContent = `Not exported: ${result.problem}. ${result.advice}`
      } else {
        message.textContent = `Exported ${result.filename}`
        downloadBlob(result.blob, result.filename)
      }
    } catch (e) {
      console.error("The project could not be exported", e)
      message.textContent = "Could not export the project - see the console"
    } finally {
      face(button, "upload", "Export ZIP")
      button.disabled = !session.editor.isManifestValid()
    }
  }
  button.addEventListener("click", () => void exportZip(), { signal: wiring.signal })

  gateOnManifest(session.editor, button, "manifest.yaml does not parse - a project cannot be exported until it does")
}

const STEP_CLASS: Record<PathStep["kind"], string> = {
  advance: "vn-path-advance",
  decision: "vn-path-decision",
  directJump: "vn-path-direct-jump",
}

function wireDebugPanel(player: VnPlayer, renderer: DomRenderer): void {
  const vnVarsDiv = document.getElementById("vn-variables")
  vnVarsDiv?.replaceChildren()
  const varHeader = document.createElement("h4")
  varHeader.innerText = "Variables"
  vnVarsDiv?.appendChild(varHeader)
  const varsContainer = document.createElement("div")
  vnVarsDiv?.appendChild(varsContainer)
  const pathContainer = document.createElement("div")
  pathContainer.classList.add("vn-path")
  vnVarsDiv?.appendChild(pathContainer)

  renderer.onRenderCallbacks.push(() => {
    varsContainer.innerHTML = ""
    let text = ""
    for (const variable in player.state.variables) {
      text += `${variable} = ${JSON.stringify(player.state.variables[variable])}\n`
    }
    text += `Seen commands: ${JSON.stringify(player.state.seenCommands.toJSON())}\n`
    varsContainer.innerText = text
    showPath(player, pathContainer)
  })
}

function showPath(player: VnPlayer, pathContainer: HTMLDivElement): void {
  pathContainer.innerHTML = ""
  pathContainer.appendChild(aside("Path:"))

  const steps = player.path.getSteps()
  if (steps.length === 0) {
    pathContainer.appendChild(aside("(nothing yet)"))
  }
  for (const step of steps) {
    const elem = document.createElement("span")
    elem.classList.add("vn-path-step", STEP_CLASS[step.kind])
    elem.innerText = stepLabel(step)
    pathContainer.appendChild(elem)
  }

  // A direct jump cannot be written as a shorthand path, and `toShorthandPath` would throw.
  pathContainer.appendChild(
    aside(
      player.path.containsDirectJump()
        ? "not saveable - use replay mode"
        : JSON.stringify(player.path.toShorthandPath())
    )
  )
}

function stepLabel(step: PathStep): string {
  switch (step.kind) {
    case "advance":
      return `${step.value}>`
    case "decision":
      return `choice ${step.value}`
    case "directJump":
      return `jump ${step.value}`
  }
}

function aside(text: string): HTMLSpanElement {
  const elem = document.createElement("span")
  elem.innerText = text
  return elem
}
