import demoManifestYaml from "../test-assets/manifest.yaml?raw"
import { VnManifest } from "./core/manifest"
import { parseManifest } from "./yamlParser/parseManifest"

// For the test suites: nothing that ships imports this.

export { default as demoYaml } from "../test-assets/script.yaml?raw"

export { demoManifestYaml }

const [manifest, manifestErrors] = parseManifest(demoManifestYaml)

if (manifest === null) {
  throw new Error(
    "test-assets/manifest.yaml does not parse: " + manifestErrors.map((e) => `L${e.location.startLine}: ${e.message}`)
  )
}

export const demoManifest: VnManifest = manifest
