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

  // Every listener this renderer adds, so `teardown` can take them all off at once. The two on
  // `document` are the ones that outlive the root - a superseded renderer would otherwise answer the
  // keyboard - but the root's own go through it too: the root is supplied rather than created, and a
  // remount into the same element would otherwise stack a second set of click and wheel handlers on
  // it.
  private listeners = new AbortController()

  // The markup the root was handed, restored on teardown so the element is left as it was found.
  // The action bar lives in it (src/index.html, src/player.html), and a remount re-queries those
  // elements - so emptying the root outright would leave the next session without one.
  private initialHtml: string

  // The self-rescheduling skip tick, kept so teardown can cancel it rather than leaving one in
  // flight against a story nobody is looking at. `skipMode` going false already stops the *next*
  // one; this is about the one already scheduled.
  private skipTimer: number | null = null

  // The settle-and-measure that follows a fullscreen request, for the same reason: half a second is
  // long enough to leave a project in, and `setScale` writes a transform onto a root this renderer
  // shares with whatever comes next.
  private scaleTimer: number | null = null

  // **A torn-down renderer does nothing.** The net under every late continuation rather than a guard
  // per hazard: a session is closed by a click that can land in the middle of an asset load, and the
  // `loadStory` waiting behind that load would otherwise paint a story into a root the next session
  // is about to be given. Checked wherever something outside this class can still reach in.
  private torn = false

  private committedState: VnPlayerState | null

  // Backs the stage dialog that is up out of it, answering null - see `ask`. Null when none is up.
  private dismissDialog: (() => void) | null = null

  // The stage's Story error is up. The story cannot move from here, so the menu it sits in will not
  // close on a right-click, and the next render - whoever asks for it - takes it down.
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

  // The two optional dependencies travel in one object rather than as a third and fourth positional
  // argument, so a caller that wants only the resolver does not have to name a container it does
  // not have.
  //
  // `container` is the element the scene is scaled inside when it goes fullscreen. It sits outside
  // the root, so it is passed in rather than found: this renderer touches nothing above `elem`
  // except the document-level listeners below. It defaults to the root, which scales to 1 and pads
  // nothing - a renderer mounted without a container is simply never scaled.
  //
  // `resolver` says where an asset's bytes come from and is handed straight to both loaders. It
  // defaults to relative paths, which is what the standalone player, the deployed demo and every
  // test want; the editor passes an OPFS-backed one.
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
        // prevent interacting with VN when menu is open..
        e.stopPropagation()
      },
      { signal }
    )

    this.player = player

    this.committedState = null
    this.root.addEventListener(
      "click",
      (e) => {
        // click anywhere to cancel skip mode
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
    // remembered for the contextmenu handler: not every browser gives that event a pointerType
    this.root.addEventListener("pointerdown", (e) => (this.lastPointerType = e.pointerType), {
      capture: true,
      signal,
    })
    document.addEventListener("keydown", this.handleKeyDownEvent.bind(this), { signal })
    // For the life of this renderer, and registered here rather than alongside the request in
    // `enterFullscreen`: leaving fullscreen is not something that request can await, since Esc and
    // the browser's own chrome both do it, and a listener added per request would pile up one per
    // click.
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

    // **The sub-renderers below measure this root in their constructors**, and BackgroundRenderer
    // sizes its canvas from what it reads - so a renderer built into an element that has not been
    // laid out gets a 0x0 canvas that never paints and a scene size of zero that puts every sprite
    // and freeform box in the wrong place. Nothing throws, so the only symptom is a blank stage.
    //
    // Said out loud rather than fixed here: making the measurement lazy is a change across three
    // sub-renderers and the canvas maths, with its own blast radius. Shipped once (2026-09-05, the
    // picker's first version revealed the session *after* booting into it), which is why this is
    // worth a line of console over a comment nobody reads.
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

  // Play a story from the top: swap it into the player and render, which leaves the auto-advance
  // in `render` to walk to the first stop, painting every frame on the way. That walk is the point
  // - it is what plays an intro or a title screen - so pass `animate: true` unless the caller wants
  // to land on the first stop without watching it happen, the way the editor does.
  //
  // The swap and the render must stay in one synchronous step. `render` bumps `renderGeneration`,
  // which is what tells a pass still in flight that it no longer owns the loop; a `loadState` that
  // is not immediately followed by a render leaves the old pass free to auto-advance the new story
  // instead, and it will step commands nobody asked it to.
  public loadStory(state: VnPlayerState, animate: boolean): void {
    if (this.torn) return
    // A story starting is a deliberate input, like a click: the walk to its first stop is counted
    // from nothing, or a Start over after the loop guard would trip it again at once.
    this.consecutiveCommands = 0
    this.player.loadState(state)
    this.render(animate)
  }

  public render(animate: boolean): void {
    if (this.torn) return
    // The Story error describes the frame the story stopped on. A render paints a new one -
    // Go back, Start over, or the editor reloading the script the author just fixed - so it goes.
    if (this.stuck) this.closeMenu()
    // A new render supersedes any render still waiting on animations. Its completion
    // callback below must then do nothing: sub-renderer promises can resolve long after
    // (e.g. a sprite's transitionend), and acting on them would mark the renderer
    // finished (or auto-advance) based on a render that is no longer on screen.
    const generation = ++this.renderGeneration
    this.ignoreInputs = false
    const state = this.player.state

    this.onRenderCallbacks.forEach((cb) => cb())

    this.finished = false
    this.arrow.style.display = "none"

    const animationsFinished: Array<Promise<void | void[]>> = []

    // TODO: diffing (when we know more about other animations)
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
        // Counted only while the story keeps going without a stop, so a long run that does end on
        // one is never mistaken for a loop. The player's own walks to a stop count the same way.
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
    // opening a menu is a deliberate input, like a click: it takes over from skip mode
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

  // Asks a question on the stage, inside the open menu and in the place of what that menu shows - the
  // save list is hidden rather than removed, so it keeps its scroll position for the answer to come
  // back to. Resolves with the index of the answer, or null when the question is backed out of: a
  // right-click, or the menu closing or changing under it.
  //
  // Hidden rather than covered because every stage surface is translucent: a list under the dialog's
  // boxes read through the question.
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

  // The loop guard, which replaces an `alert()`. Reached three ways: the render loop's own count
  // above, and the walks skip mode and the scroll wheel make, which throw an EndlessLoopError.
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

  // A jump, or the option just picked, goes to a label the story does not have. Nothing to tell the
  // editor: the parse has marked that line already.
  private showMissingLabelError(label: string): void {
    console.error(`The story jumps to "${label}", a label it does not have`)
    this.showStoryError(`The script jumps to "${label}", a label that does not exist, so the story cannot continue.`)
  }

  // The story cannot go on from here, and it is the script's fault rather than the reader's.
  //
  // In an empty menu, so the stage under it is dimmed and takes no taps - a tap would run into the
  // same thing again. Two ways out:
  // - Go back. From the render loop the player is on its way between two stops, and since
  //   `VnPlayer.advance` records only an advance made from a stop, one undo pops the reader's last
  //   advance or answer and lands on the line they last read. From a step that threw, the player never
  //   moved, so that line is where it still is, and it is drawn again: an option that was picked has
  //   played its blink, and the decision has to take another. Greyed out when there is nothing to go
  //   back to: undoing an empty path replays from the top, which is the same error again.
  // - Start over, from the top. `loadState` keeps `seenCommands`, so skip mode runs back to where the
  //   reader was.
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

  // Runs one of the player's steps, showing a Story error instead if the story is broken there: it gave
  // up on a loop, or jumps to a label it does not have. Anything else it throws is a bug, and is let
  // through as one.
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
    // a tick is already in flight when skip mode is cancelled - cancelling has to mean that
    // nothing more is skipped, or the story steps once more behind a menu that just opened
    if (!this.skipMode) return
    const unseen = !this.player.isNextCommandSeen()
    if (!this.walkOrStop(() => this.player.advanceUntilStop())) return
    // into unread text: shown as it plays, and skipping stops there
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
    // Scoped to this renderer's own root. Page-wide was survivable while one vn was all a page could
    // hold; it is simply wrong now that a session and a picker share one.
    this.root.querySelector(".vn-action-auto")?.classList.add("vn-actionstate-enabled")
    this.autoplayInterval = window.setInterval(() => {
      this.advance()
    }, 7000)
    // TODO: less hacky with timeout based on text length
  }

  public disableAutoplay(): void {
    if (this.autoplayInterval) {
      this.root.querySelector(".vn-action-auto")?.classList.remove("vn-actionstate-enabled")
      window.clearInterval(this.autoplayInterval)
      this.autoplayInterval = null
    }
  }

  // Put this renderer down: it answers nothing, runs nothing, and leaves the root as it found it.
  // A page load used to be the only teardown there was; the picker is what brings a second renderer
  // into the same page, and a superseded one otherwise answers the keyboard and steps a story nobody
  // is looking at, into elements that are no longer on screen.
  //
  // The generation bump is the same guard a new render uses: a pass whose sprite transitions are
  // still pending resolves after this, and its completion callback would otherwise auto-advance the
  // story it was rendering.
  //
  // One-way. There is no matching `start()` - the session this belonged to is gone, and the next one
  // constructs a renderer of its own.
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

    // The two sub-renderers that own something outside this root: audio plays from detached
    // elements the loaders hand out, and the background keeps asking for frames. Everything else a
    // sub-renderer made is inside the root and goes away with the markup below.
    this.audioRenderer.teardown()
    this.backgroundRenderer.teardown()

    // Restored rather than emptied: the action bar is markup this renderer was handed rather than
    // markup it made, and the next renderer over this element re-queries it.
    this.root.innerHTML = this.initialHtml
    this.restoreScale()
  }

  // Keyed by the project the state names, so a reload carries the key with it and no caller can
  // swap the story without swapping the key. A project renamed mid-session therefore writes to the
  // new key from the adoption on: nothing re-reads the old one and nothing migrates, so the slots
  // already in memory land under the new key on the next save. That is the crudest form of a
  // project rename, and design-docs/PROJECT_STORAGE.md's library is what makes it a real operation.
  private persistGlobalSave(): void {
    saveToLocalStorage(this.player.state.id, this.player.getGlobalSaveData())
  }

  public getSaves(): VnSaveSlotData[] {
    return this.player.saves
  }

  // False once the author has made a direct jump in the editor, which lands somewhere no save path
  // can describe. The pause menu greys out Save rather than letting toShorthandPath throw.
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

  // Stored at once, like a save. It used to wait for the next advance, so a reader who deleted a slot
  // and closed the tab found it back - and deleting is the one thing left to do with a save that will
  // not load.
  public deleteSave(slot: number): void {
    this.player.saves.splice(slot, 1)
    this.persistGlobalSave()
  }

  // Whether a slot would load, for the Load menu to draw before the click - see VnPlayer.
  public canLoadFromSlot(slot: number): boolean {
    return this.player.canLoadFromSlot(slot)
  }

  public getCommittedState(): VnPlayerState | null {
    return this.committedState
  }

  // Scrolling down replays one step of already-seen story with no animations, scrolling up
  // undoes one step. A wheel gesture is not one event: mice send one notch (100px in pixel
  // mode, a few lines in line mode) but trackpads send a burst of small pixel deltas, so
  // pixel deltas are accumulated until they add up to about a notch.
  private handleScrollWheelEvent(e: WheelEvent) {
    if (this.isMenuOpen()) {
      // the menu owns the wheel while it is up - the save list scrolls. What the menu has no
      // use for is swallowed rather than passed on, so the page hosting the VN (the editor)
      // never scrolls out from under an open menu either.
      this.wheelDelta = 0
      if (!canScrollBy(e.target, this.menuDiv, e.deltaY)) e.preventDefault()
      return
    }
    e.preventDefault()

    const delta = normalizeWheelDelta(e)
    if (delta === 0) return
    // a change of direction starts a new gesture
    if (Math.sign(delta) !== Math.sign(this.wheelDelta)) this.wheelDelta = 0
    this.wheelDelta += delta
    if (Math.abs(this.wheelDelta) < WHEEL_STEP_THRESHOLD) return
    this.wheelDelta = 0

    // scrolling is a deliberate input - it takes over from skip/auto, like a click does
    this.skipMode = false
    this.disableAutoplay()

    if (delta > 0) {
      this.skipToNextStop()
    } else {
      this.undo()
    }
  }

  // One tick of what skip mode does: move to the next stop with the animations skipped, but
  // never past the end of what has already been seen - fast-forwarding into unread text is
  // what skip mode deliberately refuses to do.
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

  // Right click is the menu button, as in most visual novels: it opens the pause menu, and
  // backs out of whichever menu is open. The browser's own context menu is suppressed over the
  // game window either way - it has nothing to offer on top of the VN.
  private handleContextMenuEvent(e: MouseEvent) {
    // a long press fires this too, and a player tapping to advance holds a moment longer often
    // enough that the menu would come up unasked. Leave that gesture to the platform.
    const pointerType = e instanceof PointerEvent ? e.pointerType : this.lastPointerType
    if (pointerType === "touch") return

    e.preventDefault()
    if (this.stuck) return
    if (this.dismissDialog !== null) {
      // one level at a time: out of the question and back to the list it was asking about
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

  // Defaults to the player's own state, but a caller booting a story can pass it before the swap:
  // the assets to preload come from the story, not from whatever the player is holding.
  //
  // Resolves with the declarations this state makes that could not be loaded - the path, and the key
  // the manifest declares it under, so the editor can mark the line rather than only say the name. A
  // file that is not there yet is not a reason to refuse a story - declaring an asset before drawing
  // it is the normal authoring order - but it is invisible until the story reaches it and a
  // sub-renderer throws on the null, so the caller is told at load time instead. Scoped to what this
  // state declares, since the loaders keep every path they have ever been handed and an old typo is
  // not this story's.
  public async loadAssets(
    state: VnPlayerState = this.player.state,
    options: { rebuild?: boolean } = {}
  ): Promise<DeclaredAsset[]> {
    // **Cleared rather than replaced**, because the three sub-renderers were handed these two
    // objects in their constructors: minting new loaders here would leave every one of them reading
    // the old ones. Every asset then reloads, which is a cost the session already pays on every
    // manifest adoption - these are local reads - and the overlapping-render hazard is covered by
    // `renderGeneration`.
    if (options.rebuild === true) {
      this.imageLoader.clear()
      this.audioLoader.clear()
    }
    const { images, audio } = declaredAssets(state)
    images.forEach((asset) => this.imageLoader.registerAsset(asset.path))
    audio.forEach((asset) => this.audioLoader.registerAsset(asset.path))

    const [imagesFailed, audioFailed] = await Promise.all([this.imageLoader.loadAll(), this.audioLoader.loadAll()])
    const failed = new Set([...imagesFailed, ...audioFailed])
    // **A rebuild repaints, and a plain load does not.** New bytes under an unchanged path change no
    // state, so an ordinary `render` leaves the scene exactly as it is: the background canvas is only
    // redrawn when the background moved, and a sprite element is only remade when its path changed.
    // Forgetting the committed state does not reach it either - the two conditions compare values
    // that are both `undefined` on a still scene. So the two sub-renderers that hold an image are
    // told to repaint what they are showing, which cannot flash, because it is the frame that is
    // already there drawn from the files as they now are.
    //
    // Audio is deliberately not repainted: `AudioRenderer` plays a detached clone, and restarting the
    // music because an author replaced a file is a worse surprise than hearing the old track until
    // the next `bgm`.
    if (options.rebuild === true) {
      this.backgroundRenderer.repaint(state.animatableState.background, state.backgrounds)
      this.spriteRenderer.repaint(state.animatableState.sprites, state.actors)
    }
    return [...images, ...audio].filter((asset) => failed.has(asset.path))
  }

  // Called by whatever chrome offers a fullscreen button - the button itself lives outside the vn,
  // so it stays with the entry point and this is what it calls. Exiting is not the caller's to
  // trigger; the constructor's `fullscreenchange` listener restores the scale however it happens.
  public enterFullscreen(): void {
    this.container.requestFullscreen({ navigationUI: "hide" }).then(() => {
      // Rejects on desktop browsers, which expose the API but refuse to lock. Nothing to
      // do about that, and the scaling below still works, so swallow it.
      screen.orientation.lock("landscape").catch(() => undefined)
      this.scaleTimer = window.setTimeout(() => this.setScale(), 500)
    }) // hackety hack to let mobile ui settle..
  }

  // Fits the scene into the container it was given, letterboxing whichever axis is left over. The
  // scene has a fixed size in css pixels, so going fullscreen is a scale rather than a relayout.
  private setScale(): void {
    if (this.torn) return
    const containerWidth = this.container.clientWidth // width of screen in css pixels
    const vnWidth = this.root.clientWidth
    const containerHeight = this.container.clientHeight
    const vnHeight = this.root.clientHeight

    let scale
    // if screen is wider than vn aspect ratio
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

// util stuff ...

// About one mouse wheel notch: Chrome reports 100px per notch in pixel mode.
const WHEEL_STEP_THRESHOLD = 100

// Line- and page-mode wheels are discrete devices, so one of their events is one whole
// step regardless of the reported magnitude.
const normalizeWheelDelta = (e: WheelEvent): number => {
  if (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL) return e.deltaY
  return Math.sign(e.deltaY) * WHEEL_STEP_THRESHOLD
}

// Whether anything between the wheel's target and the menu root can still scroll the way the
// wheel is pointing. Tells a gesture the menu will act on from one that would otherwise fall
// through to the page behind the VN.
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
  // scrollTop is fractional under fractional zoom, so leave a pixel of slack at either end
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
    // just making typescript happy...
    throw Error("This shouldn't happen...")
  }

  return [promise, resolveFn]
}
export function lerp(start: number, end: number, t: number): number {
  return start * (1 - t) + end * t
}
