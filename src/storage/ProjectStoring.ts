import { requestPersistence } from "./persistence"
import { writeManifest, writeScript } from "./projectStore"

// Writes the editor's buffers to the project store: debounced for typing, at once for the editor's own edits.

export type StoreState = "stored" | "unstored" | "failed"

export type StoredBuffer = "script" | "manifest"

// The debounce is the guarantee and every flush a bonus: no unload-time hook can promise that an async write
// completes, so do not lengthen this on the theory that the flushes cover it.
export const STORE_DEBOUNCE_MS = 2000

export class ProjectStoring {
  private pending = new Map<StoredBuffer, string>()
  private timer: number | null = null
  private writing: Promise<void> = Promise.resolve()

  private listeners = new AbortController()

  constructor(private directory: string, private onStateChange: (state: StoreState) => void, editorRoot: HTMLElement) {
    const { signal } = this.listeners

    editorRoot.addEventListener("focusout", () => void this.flush(), { signal })

    // Not `unload`: it blocks bfcache, and mobile browsers often kill a hidden tab without firing it.
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") void this.flush()
      },
      { signal }
    )
    window.addEventListener("pagehide", () => void this.flush(), { signal })
  }

  // Listeners first, so a `focusout` raised by the teardown cannot queue a write behind the last flush. Left
  // on, a closed session's storer could write its older text over a newer session's.
  public async stop(): Promise<void> {
    this.listeners.abort()
    await this.flush()
  }

  // Stored whether or not it parses: a broken manifest is still the author's work.
  public changed(buffer: StoredBuffer, text: string): void {
    this.pending.set(buffer, text)
    this.onStateChange("unstored")
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => void this.flush(), STORE_DEBOUNCE_MS)
  }

  // For an edit the editor made itself. Each is half of a pair whose other half is already on disk (an asset
  // file and its declaration), so debouncing it would leave the project inconsistent for the interval.
  public storeNow(buffer: StoredBuffer, text: string): void {
    this.pending.set(buffer, text)
    void this.flush()
  }

  public flush(): Promise<void> {
    if (this.timer !== null) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
    if (this.pending.size === 0) return this.writing

    const batch = this.pending
    this.pending = new Map()
    // Chained, so that two flushes in flight cannot report their states out of order.
    this.writing = this.writing.catch(() => undefined).then(() => this.write(batch))
    return this.writing
  }

  private async write(batch: Map<StoredBuffer, string>): Promise<void> {
    void requestPersistence()

    try {
      for (const [buffer, text] of batch) {
        if (buffer === "script") await writeScript(this.directory, text)
        else await writeManifest(this.directory, text)
      }
    } catch (e) {
      console.error("Could not store the project", e)
      this.onStateChange("failed")
      return
    }
    if (this.pending.size === 0) this.onStateChange("stored")
  }
}
