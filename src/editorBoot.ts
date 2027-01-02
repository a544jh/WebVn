import { seedState, VnManifest } from "./core/manifest"
import { VnPlayer } from "./core/player"
import { loadSaveData } from "./core/save"
import { DomRenderer } from "./domRenderer/DomRenderer"
import { AssetPanel } from "./editor/assetPanel"
import { VnEditor } from "./editor/editor"
import { LabelPanel } from "./editor/labelPanel"
import { OpfsAssetResolver } from "./storage/OpfsAssetResolver"
import { isSupported } from "./storage/opfs"
import { areLocksSupported, ProjectLock, takeProjectLock } from "./storage/projectLock"
import {
  isProject,
  readProject,
  recordOpened,
  removeProjectFile,
  walkProject,
  writeProjectFile,
} from "./storage/projectStore"
import { ProjectStoring } from "./storage/ProjectStoring"
import { YamlParser } from "./yamlParser/YamlParser"

export type EditorBoot = BootedEditor | RefusedBoot

export interface RefusedBoot {
  readonly kind: "refused"
  readonly reason: string
  readonly advice: string
}

export interface BootedEditor {
  readonly kind: "booted"
  readonly directory: string
  readonly lock: ProjectLock
  readonly player: VnPlayer
  readonly renderer: DomRenderer
  readonly editor: VnEditor
  readonly assetPanel: AssetPanel
  readonly labelPanel: LabelPanel
  readonly storing: ProjectStoring
  // Fills the buffers. Left to the caller, which first wires whatever has to hear how the manifest fared.
  readonly openProject: () => Promise<void>
  readonly close: () => Promise<void>
}

export interface EditorElements {
  readonly vnDiv: HTMLDivElement
  readonly vnEditorDiv: HTMLDivElement
  readonly vnAssetPanelDiv: HTMLElement
  readonly vnLabelPanelDiv: HTMLElement
  readonly vnDivContainer?: HTMLElement
}

const UNSUPPORTED_REASON = "This browser cannot store projects, so the editor will not load."
const UNSUPPORTED_ADVICE = "Try a recent Chrome or Edge."

export const unsupportedBrowserReason = (): string | null =>
  isSupported() && areLocksSupported() ? null : `${UNSUPPORTED_REASON} ${UNSUPPORTED_ADVICE}`

// `held` is a lock the caller already took: a rename locks the destination before closing the old session.
export const bootEditor = async (
  elements: EditorElements,
  directory: string,
  held?: ProjectLock
): Promise<EditorBoot> => {
  if (unsupportedBrowserReason() !== null) {
    return { kind: "refused", reason: UNSUPPORTED_REASON, advice: UNSUPPORTED_ADVICE }
  }

  // Before anything is written, `lastOpened` included: a refused tab must leave no trace.
  const lock = held ?? (await takeProjectLock(directory))
  if (lock === null) {
    return {
      kind: "refused",
      reason: `"${directory}" is already open in another tab.`,
      advice: "Close it there, or pick a different project.",
    }
  }
  // Asked with the lock held, because a delete takes the same lock, so the answer stays true. The directory can
  // come from a URL, and a name OPFS does not allow makes the lookup throw.
  const found = await isProject(directory).catch((e) => {
    console.error(`"${directory}" could not be looked up`, e)
    return false
  })
  if (!found) {
    if (held === undefined) await lock.release()
    return {
      kind: "refused",
      reason: `There is no project called "${directory}".`,
      advice: "Pick a project from the list.",
    }
  }
  // Refused rather than thrown: the caller has already hidden the picker, and nothing else would release the lock.
  const files = await readProject(directory).catch((e) => {
    console.error(`"${directory}" could not be read`, e)
    return null
  })
  if (files === null) {
    if (held === undefined) await lock.release()
    return {
      kind: "refused",
      reason: `"${directory}" could not be read, so it was not opened.`,
      advice: "Nothing in it was changed. Try again, or reload the page.",
    }
  }
  const { manifestText, scriptText } = files
  await recordOpened(directory)

  const [manifest, manifestErrors] = YamlParser.parseManifest(manifestText)
  if (manifest === null) {
    // Opened anyway, under a placeholder: refusing would leave the author nowhere to fix the manifest.
    console.warn(
      "manifest.yaml does not parse:\n" + manifestErrors.map((e) => `L${e.location.startLine}: ${e.message}`).join("\n")
    )
  }
  const openWith = manifest ?? placeholderManifest(directory)

  const player = new VnPlayer(seedState(openWith), loadSaveData(openWith.id))

  const resolver = new OpfsAssetResolver(directory)
  const renderer = new DomRenderer(elements.vnDiv, player, {
    container: elements.vnDivContainer,
    resolver,
  })

  const editor = new VnEditor(elements.vnEditorDiv, player, YamlParser, renderer, openWith)

  // The panel gets functions rather than an import, which keeps the store out of src/editor/.
  const assetPanel = new AssetPanel(elements.vnAssetPanelDiv, {
    player,
    editor,
    resolver,
    files: {
      list: async () => {
        const paths = new Set<string>()
        for await (const file of walkProject(directory)) paths.add(file.path)
        return paths
      },
      write: (path, data) => writeProjectFile(directory, path, data),
      remove: (path) => removeProjectFile(directory, path),
    },
  })

  const labelPanel = new LabelPanel(elements.vnLabelPanelDiv, { player, editor, renderer })

  const storing = new ProjectStoring(directory, (state) => editor.setStoreState(state), elements.vnEditorDiv)
  editor.onBufferChangeCallbacks.push((buffer, text, typed) =>
    typed ? storing.changed(buffer, text) : storing.storeNow(buffer, text)
  )

  return {
    kind: "booted",
    directory,
    lock,
    player,
    renderer,
    editor,
    assetPanel,
    labelPanel,
    storing,
    openProject: () => editor.loadProject(manifestText, scriptText),
    close: async () => {
      // The storer first, so its flush keeps the last of the typing; the lock last, after every write.
      await storing.stop()
      renderer.teardown()
      assetPanel.stop()
      labelPanel.stop()
      elements.vnEditorDiv.innerHTML = ""
      await lock.release()
    },
  }
}

const placeholderManifest = (directory: string): VnManifest => ({
  id: directory,
  title: directory,
  actors: {},
  backgrounds: {},
  audioAssets: {},
})
