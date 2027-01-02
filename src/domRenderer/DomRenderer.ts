import { Renderer } from "../Renderer"
import { VnPlayer } from "../core/player"
import { EndlessLoopError, LOOP_LIMIT, MissingLabelError, State, VnPlayerState } from "../core/state"
import { TextBoxRenderer } from "./TextBoxRenderer"

import "./animations.css"
import "./defaultTheme.css"
import "./gg.css"
import { DecisionRenderer } from "./DecisionRenderer"
import { ImageAssetLoaderSrc } from "../assetLoaders/ImageAssetLoaderSrc"
import { SpriteRenderer } from "./SpriteRenderer"
import { BackgroundRenderer } from "./BackgroundRenderer"
import { AudioAssetLoaderSrc } from "../assetLoaders/AudioAssetLoaderSrc"
import { AudioRenderer } from "./AudioRenderer"
import { saveToLocalStorage, VnSaveSlotData } from "../core/save"
import { MenuCreator } from "./menus/MenuCreator"
import { pauseMenu } from "./menus/PauseMenu"
import { FreeformTextRenderer } from "./FreeformTextRenderer"
import { declaredAssets } from "./assetPaths"
import { DeclaredAsset } from "../core/manifest"
import { AssetResolver } from "../assetLoaders/AssetResolver"
import { createStageDialog, StageDialogSpec } from "./menus/StageDialog"

export interface DomRendererOptions {
  container?: HTMLElement
  resolver?: AssetResolver
}

export class DomRenderer implements Renderer {
  public onRenderCallbacks: Array<() => void> = []
  public onFinishedCallbacks: Array<() => void> = []
  public onLoopCallbacks: Array<(jumpIndex: number | null) => void> = []
  private consecutiveCommands = 0

  private finished: boolean
  private renderGeneration = 0

  private root: HTMLDivElement
  private container: HTMLElement
  private menuDiv: HTMLDivElement
  private player: VnPlayer

  // Everything `teardown` has to take off: the listeners on `document`, and those on a root the next renderer
  // over this element will share.
  private listeners = new AbortController()

  // Restored on teardown: the action bar is page markup that the next renderer over this root queries for.
  private initialHtml: string

  private skipTimer: number | null = null

  private scaleTimer: number | null = null

  // Checked wherever something outside can still reach in, such as an asset load resolving after teardown.
  private torn = false

  private committedState: VnPlayerState | null

  private dismissDialog: (() => void) | null = null

  // The Story error is up, and the next render takes it down.
  private stuck = false

  private SKIP_DELAY = 50

  public ignoreInputs = false
  public skipMode = false
  public autoplayInterval: number | null = null
  private wheelDelta = 0
  private lastPointerType = "mouse"

  private textBoxRenderer: TextBoxRenderer
  private freeformTextRenderer: FreeformTextRenderer
  private decisionRenderer: DecisionRenderer
  private spriteRenderer: SpriteRenderer
  private backgroundRenderer: BackgroundRenderer
  private audioRenderer: AudioRenderer

  private imageLoader: ImageAssetLoaderSrc
  private audioLoader: AudioAssetLoaderSrc

  private arrow: HTMLDivElement

  // `container` is what the scene is scaled inside in fullscreen; it sits outside the root, so it is passed in.
  // `resolver` says where asset bytes come from, and defaults to relative paths.
  constructor(elem: HTMLDivElement, player: VnPlayer, options: DomRendererOptions = {}) {
    this.finished = true

    this.root = elem
    this.container = options.container ?? elem
    this.initialHtml = elem.innerHTML
    const { signal } = this.listeners

    this.menuDiv = document.createElement("div")
    this.menuDiv.classList.add("vn-menu-container")
    this.menuDiv.addEventListener(
      "click",
      (e) => {
        e.stopPropagation()
      },
      { signal }
    )

    this.player = player

    this.committedState = null
    this.root.addEventListener(
      "click",
      (e) => {
        if (this.skipMode) {
          this.skipMode = false
          e.stopPropagation()
        }
      },
      { capture: true, signal }
    )
    this.root.addEventListener(
      "click",
      () => {
        this.disableAutoplay()
        this.advance()
      },
      { signal }
    )
    this.root.addEventListener("wheel", this.handleScrollWheelEvent.bind(this), { passive: false, signal })
    this.root.addEventListener("contextmenu", this.handleContextMenuEvent.bind(this), { signal })
    this.root.addEventListener("pointerdown", (e) => (this.lastPointerType = e.pointerType), {
      capture: true,
      signal,
    })
    document.addEventListener("keydown", this.handleKeyDownEvent.bind(this), { signal })
    // Registered here rather than in `enterFullscreen`, because Esc and the browser can leave fullscreen too.
    document.addEventListener(
      "fullscreenchange",
      () => {
        if (document.fullscreenElement === null) this.restoreScale()
      },
      { signal }
    )
    this.root.querySelector(".vn-action-back")?.addEventListener(
      "click",
      (e) => {
        e.stopPropagation()
        this.undo()
      },
      { signal }
    )
    this.root.querySelector(".vn-action-skip")?.addEventListener(
      "click",
      (e) => {
        e.stopPropagation()
        this.enterSkipMode()
      },
      { signal }
    )
    this.root.querySelector(".vn-action-auto")?.addEventListener(
      "click",
      (e) => {
        e.stopPropagation()
        this.toggleAutoplay()
      },
      { signal }
    )
    this.root.querySelector(".vn-action-menu")?.addEventListener(
      "click",
      (e) => {
        e.stopPropagation()
        this.showMenu(pauseMenu)
      },
      { signal }
    )

    // The sub-renderers measure the root in their constructors, so building one into a hidden element gives a
    // 0x0 canvas and no error. This log is the only symptom besides a blank stage.
    if (elem.clientWidth === 0 || elem.clientHeight === 0) {
      console.error(
        "The vn root has no size yet - it is hidden, detached, or unstyled. The background will not paint and " +
          "sprites will be mispositioned. Lay the root out before constructing a DomRenderer over it."
      )
    }

    this.imageLoader = new ImageAssetLoaderSrc(options.resolver)
    this.audioLoader = new AudioAssetLoaderSrc(options.resolver)

    this.textBoxRenderer = new TextBoxRenderer(this.root)
    this.freeformTextRenderer = new FreeformTextRenderer(this.root)
    this.decisionRenderer = new DecisionRenderer(this.root, this)
    this.spriteRenderer = new SpriteRenderer(this.root, this, this.imageLoader)
    this.backgroundRenderer = new BackgroundRenderer(this.root, this, this.imageLoader)
    this.audioRenderer = new AudioRenderer(this, this.audioLoader)

    this.arrow = document.createElement("div")
    this.arrow.classList.add("vn-arrow", "vn-anim-bounce")
    this.root.appendChild(this.arrow)
  }

  // Swap the story in and render; the auto-advance in `render` walks to the first stop. No await may come
  // between the two: `render` bumps `renderGeneration`, which is all that stops a pass still in flight from
  // auto-advancing the new story.
  public loadStory(state: VnPlayerState, animate: boolean): void {
    if (this.torn) return
    this.consecutiveCommands = 0
    this.player.loadState(state)
    this.render(animate)
  }

  public render(animate: boolean): void {
    if (this.torn) return
    if (this.stuck) this.closeMenu()
    // Supersedes any render still waiting on animations. Its completion callback must then do nothing: a sprite's
    // transitionend can resolve long after the render that started it was replaced.
    const generation = ++this.renderGeneration
    this.ignoreInputs = false
    const state = this.player.state

    this.onRenderCallbacks.forEach((cb) => cb())

    this.finished = false
    this.arrow.style.display = "none"

    const animationsFinished: Array<Promise<void | void[]>> = []

    const committedText = this.committedState === null ? null : this.committedState.animatableState.text

    animationsFinished.push(this.textBoxRenderer.render(committedText, state.animatableState.text, animate))
    animationsFinished.push(
      this.freeformTextRenderer.render(
        state.animatableState.freeformText,
        this.committedState?.animatableState.freeformText,
        animate
      )
    )
    animationsFinished.push(this.decisionRenderer.render(state.decision, animate))
    animationsFinished.push(this.spriteRenderer.render(state.animatableState.sprites, state.actors, animate))
    animationsFinished.push(
      this.backgroundRenderer.render(state.animatableState.background, state.backgrounds, animate)
    )
    animationsFinished.push(this.audioRenderer.render(state.animatableState.audio, state.audioAssets))

    this.committedState = state

    Promise.all(animationsFinished).then(() => {
      if (generation !== this.renderGeneration) return
      if (this.committedState?.decision === null) this.arrow.style.display = ""

      if (!this.player.isNextCommandSeen() || this.player.state.decision !== null) {
        this.root.querySelector(".vn-action-skip")?.classList.add("vn-action-disabled")
      } else {
        this.root.querySelector(".vn-action-skip")?.classList.remove("vn-action-disabled")
      }

      this.finished = true
      this.onFinishedCallbacks.forEach((cb) => cb())
      if (!this.player.state.stopAfterRender) {
        // Counts only commands run without a stop in between.
        if (++this.consecutiveCommands > LOOP_LIMIT) {
          this.showLoopError()
          return
        }
        if (!this.walkOrStop(() => this.player.advance())) return
        this.render(animate)
      }
    })
  }

  public showMenu(menuCreator: MenuCreator): void {
    this.disableAutoplay()
    this.skipMode = false
    this.dismissDialog?.()
    this.stuck = false
    this.menuDiv.innerHTML = ""
    menuCreator(this.menuDiv, this)
    this.root.appendChild(this.menuDiv)
  }

  public closeMenu(): void {
    this.dismissDialog?.()
    this.stuck = false
    this.menuDiv.remove()
    this.menuDiv.innerHTML = ""
  }

  // Asks a question in place of the open menu's content. Resolves with the answer's index, or null when it is
  // backed out of. Browser dialogs are not an option: they leave fullscreen.
  public ask(spec: StageDialogSpec): Promise<number | null> {
    this.dismissDialog?.()
    return new Promise((resolve) => {
      let dialog: HTMLDivElement | null = null
      const finish = (answer: number | null): void => {
        dialog?.remove()
        this.menuDiv.classList.remove("vn-menu-with-dialog")
        this.dismissDialog = null
        resolve(answer)
      }
      dialog = createStageDialog(spec, finish)
      this.dismissDialog = () => finish(null)
      this.menuDiv.classList.add("vn-menu-with-dialog")
      this.menuDiv.appendChild(dialog)
    })
  }

  private showLoopError(): void {
    const jump = State.loopJump(this.player.state)
    const at = jump === null ? undefined : this.player.state.commands[jump].getSourceLocation()
    console.error(
      `The story loops endlessly: ${LOOP_LIMIT} commands in a row without a stop` +
        (at === undefined ? "" : `, going round at the jump on line ${at.startLine} of the script`)
    )
    this.onLoopCallbacks.forEach((cb) => cb(jump))
    this.showStoryError("The script loops endlessly here, so the story cannot continue.")
  }

  private showMissingLabelError(label: string): void {
    console.error(`The story jumps to "${label}", a label it does not have`)
    this.showStoryError(`The script jumps to "${label}", a label that does not exist, so the story cannot continue.`)
  }

  // The story cannot go on, and the script is at fault. Shown in an otherwise empty menu, so the stage takes no
  // taps that would run into it again. Go back is an undo, and is greyed when the path is empty, since that
  // undo replays into the same error.
  private showStoryError(line: string): void {
    const moved = !this.player.state.stopAfterRender
    const canGoBack = !moved || this.player.path.getActions().length > 0
    this.showMenu(() => undefined)
    this.stuck = true
    void this.ask({
      title: "Story error",
      line,
      answers: [{ label: "Go back", disabled: !canGoBack }, { label: "Start over" }],
    }).then((answer) => {
      if (answer === null) return
      this.closeMenu()
      if (answer === 0) {
        if (moved) this.undo()
        else this.render(false)
      } else {
        this.loadStory(this.player.startingState, true)
      }
    })
  }

  // Every step the renderer makes the player take goes through here, which is where a broken story is caught.
  private walkOrStop(walk: () => void): boolean {
    try {
      walk()
      return true
    } catch (e) {
      if (!(e instanceof EndlessLoopError || e instanceof MissingLabelError)) throw e
      this.skipMode = false
      if (e instanceof MissingLabelError) this.showMissingLabelError(e.label)
      else this.showLoopError()
      return false
    }
  }

  public advance(): void {
    if (this.ignoreInputs) return
    this.consecutiveCommands = 0
    if (this.finished) {
      if (!this.walkOrStop(() => this.player.advance())) return
      this.render(true)
    } else {
      this.render(false)
    }

    this.persistGlobalSave()
  }

  public makeDecision(id: number): void {
    this.consecutiveCommands = 0
    if (!this.walkOrStop(() => this.player.makeDecision(id))) return
    this.render(true)
  }

  public undo(): void {
    this.consecutiveCommands = 0
    if (!this.walkOrStop(() => this.player.undo())) return
    this.render(false)
  }

  private skipModeTick() {
    // A tick is already in flight when skip mode is cancelled.
    if (!this.skipMode) return
    const unseen = !this.player.isNextCommandSeen()
    if (!this.walkOrStop(() => this.player.advanceUntilStop())) return
    this.render(unseen)
    if (unseen) this.skipMode = false
    if (this.player.state.decision !== null) {
      this.skipMode = false
    }
    if (this.skipMode) this.scheduleSkipTick()
  }

  public enterSkipMode(): void {
    this.disableAutoplay()
    if (this.skipMode) return
    if (!this.player.isNextCommandSeen() || this.player.state.decision !== null) return
    this.skipMode = true
    this.scheduleSkipTick()
  }

  private scheduleSkipTick(): void {
    this.skipTimer = window.setTimeout(this.skipModeTick.bind(this), this.SKIP_DELAY)
  }

  public toggleAutoplay(): void {
    if (this.autoplayInterval) {
      this.disableAutoplay()
    } else {
      this.enableAutoplay()
    }
  }

  public enableAutoplay(): void {
    this.root.querySelector(".vn-action-auto")?.classList.add("vn-actionstate-enabled")
    this.autoplayInterval = window.setInterval(() => {
      this.advance()
    }, 7000)
  }

  public disableAutoplay(): void {
    if (this.autoplayInterval) {
      this.root.querySelector(".vn-action-auto")?.classList.remove("vn-actionstate-enabled")
      window.clearInterval(this.autoplayInterval)
      this.autoplayInterval = null
    }
  }

  // Stops everything and leaves the root as it was found. One-way; the next session builds its own renderer.
  // The generation bump stops a pass still pending from auto-advancing the story.
  public teardown(): void {
    this.torn = true
    this.renderGeneration++
    this.listeners.abort()

    this.skipMode = false
    if (this.skipTimer !== null) {
      window.clearTimeout(this.skipTimer)
      this.skipTimer = null
    }
    this.disableAutoplay()
    if (this.scaleTimer !== null) {
      window.clearTimeout(this.scaleTimer)
      this.scaleTimer = null
    }

    // These two own something outside the root: detached audio elements, and a requestAnimationFrame loop.
    this.audioRenderer.teardown()
    this.backgroundRenderer.teardown()

    this.root.innerHTML = this.initialHtml
    this.restoreScale()
  }

  private persistGlobalSave(): void {
    saveToLocalStorage(this.player.state.id, this.player.getGlobalSaveData())
  }

  public getSaves(): VnSaveSlotData[] {
    return this.player.saves
  }

  // False after a direct jump, which no save path can describe.
  public canSave(): boolean {
    return !this.player.path.containsDirectJump()
  }

  public saveToSlot(slot: number): void {
    this.player.saveToSlot(slot)
    this.persistGlobalSave()
  }

  public loadFromSlot(slot: number): void {
    this.player.loadFromSlot(slot)
    this.render(false)
  }

  public deleteSave(slot: number): void {
    this.player.saves.splice(slot, 1)
    this.persistGlobalSave()
  }

  public canLoadFromSlot(slot: number): boolean {
    return this.player.canLoadFromSlot(slot)
  }

  public getCommittedState(): VnPlayerState | null {
    return this.committedState
  }

  // Down replays one seen step without animation, up undoes one. Trackpads send bursts of small pixel deltas,
  // so those accumulate to about one mouse notch.
  private handleScrollWheelEvent(e: WheelEvent) {
    if (this.isMenuOpen()) {
      // The save list scrolls; what it has no use for is swallowed so the page behind never scrolls.
      this.wheelDelta = 0
      if (!canScrollBy(e.target, this.menuDiv, e.deltaY)) e.preventDefault()
      return
    }
    e.preventDefault()

    const delta = normalizeWheelDelta(e)
    if (delta === 0) return
    if (Math.sign(delta) !== Math.sign(this.wheelDelta)) this.wheelDelta = 0
    this.wheelDelta += delta
    if (Math.abs(this.wheelDelta) < WHEEL_STEP_THRESHOLD) return
    this.wheelDelta = 0

    this.skipMode = false
    this.disableAutoplay()

    if (delta > 0) {
      this.skipToNextStop()
    } else {
      this.undo()
    }
  }

  // One skip-mode tick: never goes past what has already been seen.
  public skipToNextStop(): void {
    if (this.ignoreInputs) return
    if (this.player.state.decision !== null) return
    if (!this.player.isNextCommandSeen()) return
    this.consecutiveCommands = 0
    if (!this.walkOrStop(() => this.player.advanceUntilStop())) return
    this.render(false)

    this.persistGlobalSave()
  }

  public isMenuOpen(): boolean {
    return this.menuDiv.parentNode !== null
  }

  private handleContextMenuEvent(e: MouseEvent) {
    // A long press fires contextmenu too, and would open the menu on a slow tap.
    const pointerType = e instanceof PointerEvent ? e.pointerType : this.lastPointerType
    if (pointerType === "touch") return

    e.preventDefault()
    if (this.stuck) return
    if (this.dismissDialog !== null) {
      this.dismissDialog()
    } else if (this.isMenuOpen()) {
      this.closeMenu()
    } else {
      this.showMenu(pauseMenu)
    }
  }

  private handleKeyDownEvent(e: KeyboardEvent) {
    if (this.isMenuOpen()) return
    if (e.key === "PageUp") {
      e.preventDefault()
      this.undo()
    }
  }

  // Resolves with the declarations whose file could not be loaded, each with its manifest key. A missing file is
  // not a reason to refuse a story: declaring art before drawing it is the normal order.
  public async loadAssets(
    state: VnPlayerState = this.player.state,
    options: { rebuild?: boolean } = {}
  ): Promise<DeclaredAsset[]> {
    // Cleared rather than replaced: the sub-renderers hold these two objects.
    if (options.rebuild === true) {
      this.imageLoader.clear()
      this.audioLoader.clear()
    }
    const { images, audio } = declaredAssets(state)
    images.forEach((asset) => this.imageLoader.registerAsset(asset.path))
    audio.forEach((asset) => this.audioLoader.registerAsset(asset.path))

    const [imagesFailed, audioFailed] = await Promise.all([this.imageLoader.loadAll(), this.audioLoader.loadAll()])
    const failed = new Set([...imagesFailed, ...audioFailed])
    // New bytes under an unchanged path change no state, so `render` would leave the old image up. Audio is left
    // alone, since repainting it would restart the music.
    if (options.rebuild === true) {
      this.backgroundRenderer.repaint(state.animatableState.background, state.backgrounds)
      this.spriteRenderer.repaint(state.animatableState.sprites, state.actors)
    }
    return [...images, ...audio].filter((asset) => failed.has(asset.path))
  }

  public enterFullscreen(): void {
    this.container.requestFullscreen({ navigationUI: "hide" }).then(() => {
      // Desktop browsers refuse to lock; scaling works without it.
      screen.orientation.lock("landscape").catch(() => undefined)
      this.scaleTimer = window.setTimeout(() => this.setScale(), 500)
    }) // Let the mobile browser's own UI settle before measuring.
  }

  // The scene has a fixed size in CSS pixels, so fullscreen is a scale rather than a relayout.
  private setScale(): void {
    if (this.torn) return
    const containerWidth = this.container.clientWidth
    const vnWidth = this.root.clientWidth
    const containerHeight = this.container.clientHeight
    const vnHeight = this.root.clientHeight

    let scale
    if (containerWidth / containerHeight > vnWidth / vnHeight) {
      scale = containerHeight / vnHeight
      this.container.style.paddingLeft = (containerWidth - vnWidth * scale) / 2 + "px"
    } else {
      scale = containerWidth / vnWidth
      this.container.style.paddingTop = (containerHeight - vnHeight * scale) / 2 + "px"
    }
    this.root.style.margin = "initial"
    this.root.style.transform = `scale(${scale})`
    this.root.style.transformOrigin = "top left"
  }

  private restoreScale(): void {
    this.container.style.paddingLeft = ""
    this.container.style.paddingTop = ""
    this.root.style.margin = ""
    this.root.style.transform = ""
    this.root.style.transformOrigin = ""
  }
}

// About one mouse wheel notch: Chrome reports 100px per notch in pixel mode.
const WHEEL_STEP_THRESHOLD = 100

// Line- and page-mode events are one whole step each, whatever their magnitude.
const normalizeWheelDelta = (e: WheelEvent): number => {
  if (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL) return e.deltaY
  return Math.sign(e.deltaY) * WHEEL_STEP_THRESHOLD
}

const canScrollBy = (target: EventTarget | null, menuRoot: HTMLElement, deltaY: number): boolean => {
  let elem = target instanceof Element ? target : null
  while (elem !== null && menuRoot.contains(elem)) {
    if (scrollsInDirection(elem, deltaY)) return true
    elem = elem.parentElement
  }
  return false
}

const scrollsInDirection = (elem: Element, deltaY: number): boolean => {
  const overflowY = getComputedStyle(elem).overflowY
  if (overflowY !== "auto" && overflowY !== "scroll") return false
  // scrollTop is fractional under fractional zoom.
  if (deltaY < 0) return elem.scrollTop > 1
  return elem.scrollTop < elem.scrollHeight - elem.clientHeight - 1
}

export type ResolvePromiseFn = (value?: void | PromiseLike<void>) => void

export const createResolvablePromise = (): [Promise<void>, ResolvePromiseFn] => {
  let resolveFn: ResolvePromiseFn | undefined = undefined
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve
  })

  if (resolveFn === undefined) {
    throw Error("This shouldn't happen...")
  }

  return [promise, resolveFn]
}
export function lerp(start: number, end: number, t: number): number {
  return start * (1 - t) + end * t
}
