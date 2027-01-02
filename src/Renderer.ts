import { DeclaredAsset } from "./core/manifest"
import { VnPlayerState } from "./core/state"

export interface Renderer {
  render: (animate: boolean) => void
  // Swaps in a story and plays it to its first stop, in one synchronous step.
  loadStory: (state: VnPlayerState, animate: boolean) => void
  onRenderCallbacks: Array<() => void>
  onFinishedCallbacks: Array<() => void>
  onLoopCallbacks: Array<(jumpIndex: number | null) => void>
  // Resolves with the declarations whose file could not be loaded. `rebuild` forgets what is already loaded,
  // for a file whose bytes changed under the same path.
  loadAssets(state?: VnPlayerState, options?: { rebuild?: boolean }): Promise<DeclaredAsset[]>
}
