import { describe, expect, it, vi } from "vitest"
import { loadableAs } from "../../src/assetLoaders/probe"
import { PNG } from "../helpers/pickedFiles"

// Stands in for a browser that never says whether it can play a file, as mobile Safari does.
vi.mock("../../src/assetLoaders/AudioAssetLoaderSrc", () => ({ loadAudio: () => new Promise(() => undefined) }))

describe("probing a file on a browser that never answers about audio", () => {
  it("still finds an image", async () => {
    expect(await loadableAs(new File([PNG], "jetty.png"), 50)).toBe("image")
  })

  it("answers neither for the rest, rather than leaving Add asset waiting", async () => {
    expect(await loadableAs(new File(["not art"], "notes.txt"), 50)).toBeNull()
  })
})
