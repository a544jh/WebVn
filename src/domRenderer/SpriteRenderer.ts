import { ImageAssetLoaderSrc } from "../assetLoaders/ImageAssetLoaderSrc"
import { undeclaredMessage } from "../core/manifest"
import { Actor, SpriteInstance } from "../core/state"
import { spriteAssetPath } from "./assetPaths"
import { createResolvablePromise, DomRenderer } from "./DomRenderer"

export class SpriteRenderer {
  private root: HTMLDivElement
  private readonly TRANSITION_DURATION = "500ms"
  private readonly sceneWidth: number
  private readonly sceneHeight: number

  constructor(vnRoot: HTMLDivElement, private renderer: DomRenderer, private assetLoader: ImageAssetLoaderSrc) {
    this.root = document.createElement("div")
    this.root.id = "vn-sprite-renderer"
    vnRoot.appendChild(this.root)
    this.sceneWidth = this.root.clientWidth
    this.sceneHeight = this.root.clientHeight
  }

  // BackgroundRenderer.repaint for sprites: an element keeps showing its old object URL until it is remade.
  public repaint(sprites: Record<string, SpriteInstance>, actors: Record<string, Actor>): void {
    for (const id in sprites) {
      const spriteElem = this.getSpriteElem(id)
      if (spriteElem === null) continue
      try {
        const newElem = this.createSpriteElem(id, sprites[id], actors)
        this.setPosition(newElem, sprites[id])
        spriteElem.replaceWith(newElem)
      } catch (e) {
        console.error(`The sprite ${id} could not be repainted`, e)
      }
    }
  }

  public async render(
    sprites: Record<string, SpriteInstance>,
    actors: Record<string, Actor>,
    animate: boolean
  ): Promise<void[]> {
    const animPromises: Promise<void>[] = []

    for (const id in sprites) {
      const spriteElem = this.getSpriteElem(id)
      if (spriteElem !== null) {
        const prevSprite = this.renderer.getCommittedState()?.animatableState.sprites[id]

        if (!animate) {
          // Even if the state didn't change: an animation from a previous render may still be in flight, and its
          // transitionend listeners must not stay armed.
          if (prevSprite !== undefined && this.resolve(actors, prevSprite) !== this.resolve(actors, sprites[id])) {
            const newElem = this.createSpriteElem(id, sprites[id], actors)
            this.setPosition(newElem, sprites[id])
            spriteElem.replaceWith(newElem)
          } else {
            // Cloning cancels transitions and drops listeners.
            const clone = spriteElem.cloneNode() as HTMLImageElement
            clone.style.transitionDuration = ""
            clone.style.opacity = ""
            this.setPosition(clone, sprites[id])
            spriteElem.replaceWith(clone)
          }
          continue
        }

        if (prevSprite !== undefined && sprites[id] !== prevSprite) {
          if (
            prevSprite.x !== sprites[id].x ||
            prevSprite.y !== sprites[id].y ||
            prevSprite.anchorX !== sprites[id].anchorX ||
            prevSprite.anchorY !== sprites[id].anchorY
          ) {
            spriteElem.style.transitionDuration = this.TRANSITION_DURATION
            this.addTransitionEndPromise(animPromises, spriteElem)
            this.setPosition(spriteElem, sprites[id])
          }
          if (this.resolve(actors, prevSprite) !== this.resolve(actors, sprites[id])) {
            const newElem = this.createSpriteElem(id, sprites[id], actors)

            delete spriteElem.dataset.vnSpriteId // so the removal loop below takes it

            spriteElem.addEventListener("transitionend", () => {
              spriteElem.remove()
            })
            spriteElem.style.opacity = "0"
            spriteElem.style.transitionDuration = this.TRANSITION_DURATION

            this.addTransitionEndPromise(animPromises, newElem)
            newElem.style.opacity = "0"
            newElem.style.transitionDuration = this.TRANSITION_DURATION
            this.setPosition(newElem, prevSprite)

            this.root.appendChild(newElem)
            newElem.offsetHeight // force reflow

            newElem.style.opacity = "1"
            this.setPosition(newElem, sprites[id])
          }
        }
        continue
      }

      const newSprite = sprites[id]
      const newElem = this.createSpriteElem(id, newSprite, actors)
      this.setPosition(newElem, newSprite)

      this.root.appendChild(newElem)

      if (animate) {
        this.addTransitionEndPromise(animPromises, newElem)
        newElem.style.opacity = "0"
        newElem.style.transitionDuration = this.TRANSITION_DURATION
        newElem.offsetHeight // force reflow
        newElem.style.opacity = "1"
      }
    }

    const elems = [...this.root.children]
    for (const elem of elems as HTMLImageElement[]) {
      const id = elem.dataset.vnSpriteId
      if (id === undefined || (id !== undefined && sprites[id] === undefined)) {
        if (!animate) {
          elem.remove()
        } else {
          const [promise, resolve] = createResolvablePromise()
          animPromises.push(promise)

          // Resolve only after the element has left the DOM, or the next render still finds it there.
          delete elem.dataset.vnSpriteId
          elem.style.transitionDuration = this.TRANSITION_DURATION
          elem.style.opacity = "0"
          elem.addEventListener("transitionend", () => {
            elem.remove()
            resolve()
          })
        }
      }
    }

    return Promise.all(animPromises)
  }

  private createSpriteElem(id: string, sprite: SpriteInstance, actors: Record<string, Actor>): HTMLImageElement {
    const elem = this.assetLoader.getAsset(this.resolve(actors, sprite))
    if (!elem) throw new Error("Can't render unloaded sprite")
    elem.dataset.vnSpriteId = id
    return elem
  }

  // Throws rather than returning undefined: two undeclared names would otherwise compare as the same file.
  private resolve(actors: Record<string, Actor>, sprite: SpriteInstance): string {
    const path = spriteAssetPath(actors, sprite)
    if (path === undefined)
      throw new Error(undeclaredMessage({ kind: "sprite", actor: sprite.actor, id: sprite.sprite }))
    return path
  }

  private getSpriteElem(id: string): HTMLImageElement {
    return this.root.querySelector(`[data-vn-sprite-id=${id}]`) as HTMLImageElement
  }

  private setPosition(elem: HTMLImageElement, sprite: SpriteInstance): void {
    const xPos = this.sceneWidth * sprite.x - elem.width * sprite.anchorX
    const yPos = this.sceneHeight * sprite.y - elem.height * sprite.anchorY

    const transformStr = `translate(${Math.round(xPos)}px, ${Math.round(yPos)}px)`

    elem.style.transform = transformStr
  }

  private addTransitionEndPromise(animPromises: Promise<void>[], elem: HTMLImageElement): void {
    const [promise, resolve] = createResolvablePromise()
    animPromises.push(promise)
    const handler = () => {
      elem.removeEventListener("transitionend", handler)
      resolve()
    }
    elem.addEventListener("transitionend", handler)
  }
}
