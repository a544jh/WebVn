import { VnManifest } from "../../src/core/manifest"

export const TEST_MANIFEST: VnManifest = {
  id: "test-story",
  title: "Test Story",
  actors: {},
  backgrounds: {},
  audioAssets: {},
}

export const manifestNaming = (id: string, title = id): string => `formatVersion: 1\nid: ${id}\ntitle: ${title}\n`
