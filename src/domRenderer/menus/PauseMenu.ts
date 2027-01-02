import { DomRenderer } from "../DomRenderer"
import { saveMenu, loadMenu } from "./SaveLoadMenu"

export function pauseMenu(root: HTMLDivElement, renderer: DomRenderer): void {
  const nowPlaying = nowPlayingElem(renderer)
  if (nowPlaying !== null) root.appendChild(nowPlaying)

  const container = document.createElement("div")
  container.classList.add("vn-pause-menu-container")

  container.appendChild(
    createItem("Return", () => {
      renderer.closeMenu()
    })
  )

  container.appendChild(
    createItem(
      "Save",
      () => {
        renderer.showMenu(saveMenu)
      },
      !renderer.canSave()
    )
  )

  container.appendChild(
    createItem("Load", () => {
      renderer.showMenu(loadMenu)
    })
  )

  root.appendChild(container)
}

// Null for an undeclared or untitled track: an id is for the author, not the reader.
function nowPlayingElem(renderer: DomRenderer): HTMLDivElement | null {
  const state = renderer.getCommittedState()
  const bgm = state?.animatableState.audio.bgm
  if (state === null || bgm === null || bgm === undefined) return null

  const title = state.audioAssets[bgm]?.title
  if (title === undefined) return null
  const artist = state.audioAssets[bgm].artist

  const elem = document.createElement("div")
  elem.classList.add("vn-now-playing")

  const text = document.createElement("div")
  text.classList.add("vn-now-playing-title")
  text.innerText = `Now playing: ${title}` + (artist === undefined ? "" : ` by ${artist}`)
  elem.appendChild(text)

  return elem
}

function createItem(text: string, action: () => void, disabled = false): HTMLDivElement {
  const elem = document.createElement("div")
  elem.setAttribute("role", "button")
  elem.classList.add("vn-pause-menu-item")
  if (disabled) {
    elem.classList.add("vn-pause-menu-item-disabled")
    elem.setAttribute("aria-disabled", "true")
  } else {
    elem.addEventListener("click", action)
  }
  elem.innerText = text
  return elem
}
