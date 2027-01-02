import { AssetLoader } from "../assetLoaders/AssetLoader"
import { undeclaredMessage } from "../core/manifest"
import { AudioAsset, AudioState } from "../core/state"
import { audioAssetPath } from "./assetPaths"
import { createResolvablePromise, DomRenderer, lerp } from "./DomRenderer"

export class AudioRenderer {
  private bgmElem: HTMLAudioElement | null

  // The only handle on what is playing: the loaders hand out detached `<audio>` clones, which outlive the DOM.
  private playing = new Set<HTMLAudioElement>()

  // The fades are self-rescheduling timers, and check this after teardown.
  private stopped = false

  constructor(private renderer: DomRenderer, private assetLoader: AssetLoader<HTMLAudioElement>) {
    this.bgmElem = null
  }

  public teardown(): void {
    this.stopped = true
    for (const elem of this.playing) elem.pause()
    this.playing.clear()
    this.bgmElem = null
  }

  public async render(state: AudioState, assets: Record<string, AudioAsset>): Promise<void> {
    const prev = this.renderer.getCommittedState()?.animatableState.audio

    if (state.sfx !== null) {
      const newAudio = this.assetLoader.getAsset(pathOf(assets, state.sfx))
      if (!newAudio) throw new Error("Could not play audio " + state.sfx)
      this.started(newAudio)
      newAudio.play()
    }

    if (this.bgmElem != null && state.bgm === null) {
      this.fadeOut(this.bgmElem)
      this.bgmElem = null
    } else if (state.bgm !== null && (state.bgm !== prev?.bgm || this.bgmElem === null)) {
      const newAudio = this.assetLoader.getAsset(pathOf(assets, state.bgm))
      if (!newAudio) throw new Error("Could not play audio " + state.bgm)

      let fadingOutOld = false
      if (this.bgmElem !== null) {
        fadingOutOld = true
        this.fadeOut(this.bgmElem).then(() => {
          if (this.bgmElem !== null) this.fadeIn(this.bgmElem)
        })
      }

      this.bgmElem = newAudio
      this.bgmElem.addEventListener("ended", () => {
        this.bgmElem = null
      })

      this.bgmElem.loop = state.loopBgm
      if (!fadingOutOld) {
        this.fadeIn(this.bgmElem)
      }
    } else if (state.bgm !== null && this.bgmElem !== null && state.loopBgm !== prev?.loopBgm) {
      this.bgmElem.loop = state.loopBgm
    }
  }

  private started(elem: HTMLAudioElement): void {
    this.playing.add(elem)
    elem.addEventListener("ended", () => this.playing.delete(elem))
  }

  private fadeOut(elem: HTMLAudioElement): Promise<void> {
    elem.dataset.cancelFadeIn = "true"
    const fadeTime = 1500
    const startVol = elem.volume
    const step = 20
    let curTime = 0
    const [promise, resolve] = createResolvablePromise()
    const fadeVol = () => {
      let completion = curTime / fadeTime
      if (completion > 1) completion = 1
      const newVol = lerp(startVol, 0, completion)
      elem.volume = newVol
      if (completion < 1 && !this.stopped) {
        curTime += step
        setTimeout(fadeVol, step)
      } else {
        elem.pause()
        this.playing.delete(elem)
        // Resolved even after teardown, so the swap awaiting it does not hang.
        resolve()
      }
    }
    setTimeout(fadeVol, step)
    return promise
  }

  private fadeIn(elem: HTMLAudioElement) {
    if (this.stopped) return
    elem.volume = 0
    this.started(elem)
    elem.play()
    const fadeTime = 1500
    const endVol = 1
    const step = 20
    let curTime = 0
    const fadeVol = () => {
      let completion = curTime / fadeTime
      if (completion > 1) completion = 1
      const newVol = lerp(0, endVol, completion)
      elem.volume = newVol
      if (completion < 1 && elem.dataset.cancelFadeIn !== "true" && !this.stopped) {
        curTime += step
        setTimeout(fadeVol, step)
      }
    }
    setTimeout(fadeVol, step)
  }
}

function pathOf(assets: Record<string, AudioAsset>, id: string): string {
  const path = audioAssetPath(assets, id)
  if (path === undefined) throw new Error(undeclaredMessage({ kind: "audio", id }))
  return path
}
