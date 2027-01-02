import { AssetResolver } from "../assetLoaders/AssetResolver"
import { Loadable, loadableAs } from "../assetLoaders/probe"
import { confirmDialog, identifier, noticeDialog } from "../chrome/dialog"
import { icon, IconName } from "../chrome/icons"
import { referenceCount } from "../core/commands/references"
import { DeclaredAsset, Reference } from "../core/manifest"
import { VnPlayer } from "../core/player"
import { AssetLocation, declaredFilePath } from "../domRenderer/assetPaths"
import { askForAsset, askToDeclare } from "./addAssetDialog"
import {
  actorBranches,
  branchCount,
  DeclaredBranch,
  DeclaredLeaf,
  declaredGroups,
  declaredLeaf,
  declaresActor,
  leafKey,
  nothingDeclared,
} from "./declarations"
import { element, text } from "./domHelpers"
import { VnEditor } from "./editor"
import {
  nothingUndeclared,
  UndeclaredFile,
  undeclaredFiles,
  UndeclaredFiles,
  UndeclaredSprites,
} from "./undeclaredFiles"
import "../chrome/chrome.css"
import "./assetPanel.css"

// Passed in by editorBoot.ts, so that src/editor/ never imports the store.
export interface AssetFiles {
  list(): Promise<Set<string>>
  write(path: string, data: Blob): Promise<void>
  remove(path: string): Promise<void>
}

export interface AssetPanelDeps {
  readonly player: VnPlayer
  readonly editor: VnEditor
  readonly files: AssetFiles
  readonly resolver: AssetResolver
}

// Every write is gated on the manifest parsing. While it does not, the panel shows the last adopted
// manifest, and its rows may name declarations the buffer no longer has.
const GATED = "manifest.yaml does not parse - there is nowhere safe to insert a declaration until it does"

export class AssetPanel {
  private listeners = new AbortController()

  private stopped = false

  // Kept here and not in the DOM, which every draw replaces. The same goes for `working`.
  private collapsed = new Set<string>()

  private working: string | null = null

  private files: ReadonlySet<string> = new Set()

  // Listings are numbered so that an older one resolving late cannot replace a newer one.
  private asked = 0
  private shown = 0

  constructor(private root: HTMLElement, private deps: AssetPanelDeps) {
    deps.editor.onManifestSettledCallbacks.push(() => this.draw())
    this.draw()
    void this.relist().then(() => this.draw())
  }

  public stop(): void {
    this.stopped = true
    this.listeners.abort()
    this.root.replaceChildren()
  }

  private draw(): void {
    if (this.stopped) return
    this.root.replaceChildren(this.panel())
  }

  // Run at mount and after every job, which is enough because only this panel writes under assets/ while
  // the project lock is held.
  private async relist(): Promise<void> {
    const asked = ++this.asked
    let files: Set<string>
    try {
      files = await this.deps.files.list()
    } catch (e) {
      console.error("The project's files could not be listed, so the panel shows the last listing", e)
      return
    }
    if (asked <= this.shown) return
    this.files = files
    this.shown = asked
  }

  private panel(): HTMLElement {
    const panel = element("div", "vn-asset-panel")
    const state = this.deps.player.state
    const missing = missingKeys(this.deps.editor.getMissingAssets())
    const groups = declaredGroups(state)
    const undeclared = undeclaredFiles(this.files, state)

    panel.appendChild(this.bar())
    panel.appendChild(this.list(groups, undeclared, missing))
    panel.appendChild(this.footer())
    return panel
  }

  private bar(): HTMLElement {
    const bar = element("div", "vn-asset-panel-bar")
    bar.appendChild(text("span", "vn-asset-panel-caption", "Assets"))
    if (!this.deps.editor.isManifestValid()) {
      bar.appendChild(text("span", "vn-asset-panel-stale", "the last manifest that parsed"))
    }
    return bar
  }

  private list(groups: DeclaredBranch[], undeclared: UndeclaredFiles, missing: Set<string>): HTMLElement {
    const list = element("div", "vn-asset-list")
    if (nothingDeclared(groups) && nothingUndeclared(undeclared)) {
      if (this.shown > 0) list.appendChild(emptyState())
      return list
    }
    for (const branch of merged(groups, undeclared, missing)) this.drawBranch(list, branch, missing, 0)
    return list
  }

  private drawBranch(list: HTMLElement, branch: DrawnBranch, missing: Set<string>, depth: number): void {
    list.appendChild(this.header(branch, depth))
    if (this.collapsed.has(branch.key)) return
    for (const leaf of branch.leaves) list.appendChild(this.row(leaf, missing))
    for (const file of branch.files) list.appendChild(this.undeclaredRow(file, depth > 0))
    for (const child of branch.branches) this.drawBranch(list, child, missing, depth + 1)
  }

  private header(branch: DrawnBranch, depth: number): HTMLElement {
    const folded = this.collapsed.has(branch.key)
    const header = element("button", "vn-asset-group")
    header.type = "button"
    if (depth > 0) header.classList.add("vn-asset-actor")
    header.classList.toggle("vn-asset-missing", branch.missing)
    header.classList.toggle("vn-asset-undeclared", branch.tally.kind === "not declared")
    header.setAttribute("aria-expanded", String(!folded))
    header.dataset.vnAssetGroup = branch.key

    header.appendChild(icon(folded ? "chevron-right" : "chevron-down", 13))
    header.appendChild(text("span", "vn-asset-group-name", branch.name))
    if (branch.tally.kind === "count") {
      header.appendChild(text("span", "vn-asset-group-count", String(branch.tally.declarations)))
    } else if (branch.tally.kind === "not declared") {
      header.appendChild(text("span", "vn-asset-group-note", NOT_DECLARED))
    }
    header.addEventListener(
      "click",
      () => {
        if (folded) this.collapsed.delete(branch.key)
        else this.collapsed.add(branch.key)
        this.draw()
      },
      { signal: this.listeners.signal }
    )
    return header
  }

  private undeclaredRow(file: UndeclaredFile, sprite: boolean): HTMLElement {
    const row = element("div", "vn-asset-row")
    row.classList.add("vn-asset-undeclared")
    if (sprite) row.classList.add("vn-asset-row-sprite")
    row.dataset.vnUndeclared = file.path

    row.appendChild(text("span", "vn-asset-name", file.name))
    row.appendChild(text("span", "vn-asset-undeclared-note", NOT_DECLARED))
    row.appendChild(this.undeclaredControls(file))
    return row
  }

  private undeclaredControls(file: UndeclaredFile): HTMLElement {
    const controls = element("div", "vn-asset-controls")
    controls.appendChild(
      this.control("vn-asset-preview", "eye", `Preview ${file.name}`, "Open this file in a new tab", () =>
        this.preview(file.path)
      )
    )
    const declares = file.declares
    if (declares !== null) {
      controls.appendChild(
        this.control("vn-asset-declare", "list-plus", `Declare ${file.name}`, "Declare this file", () =>
          this.declare(declares)
        )
      )
    }
    controls.appendChild(
      this.control("vn-asset-remove", "trash-2", `Remove ${file.name}`, "Remove this file", () => this.removeFile(file))
    )
    return controls
  }

  private row(leaf: DeclaredLeaf, missing: Set<string>): HTMLElement {
    const key = leafKey(leaf.manifestKey)
    const failed = missing.has(key)
    // A failed load is not always a missing file: the file may be there and not decode as its kind.
    const gone = failed && !this.files.has(leaf.path)

    const row = element("div", "vn-asset-row")
    if (leaf.kind === "sprite") row.classList.add("vn-asset-row-sprite")
    row.classList.toggle("vn-asset-missing", failed)
    row.dataset.vnAsset = key

    row.appendChild(text("span", "vn-asset-id", leaf.id))
    row.appendChild(text("span", "vn-asset-file", leaf.file))
    if (failed) row.appendChild(text("span", "vn-asset-note", gone ? "file missing" : "won't load"))
    row.appendChild(this.controls(leaf, gone))
    return row
  }

  private controls(leaf: DeclaredLeaf, gone: boolean): HTMLElement {
    const controls = element("div", "vn-asset-controls")
    if (!gone) {
      controls.appendChild(
        this.control("vn-asset-preview", "eye", `Preview ${leaf.id}`, "Open this file in a new tab", () =>
          this.preview(leaf.path)
        )
      )
    }
    controls.append(...this.replaceControl(leaf, gone))
    controls.appendChild(
      this.control("vn-asset-remove", "trash-2", `Remove ${leaf.id}`, "Remove this asset", () => this.remove(leaf))
    )
    return controls
  }

  // The input is the button's sibling: as its child, its click would bubble back to the button's handler
  // and click the input again, without end.
  private replaceControl(leaf: DeclaredLeaf, gone: boolean): HTMLElement[] {
    const input = element("input", "vn-asset-file-input")
    input.classList.add("vn-asset-replace-input")
    input.type = "file"
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0]
        input.value = ""
        if (file !== undefined) void this.replace(leaf, file, gone)
      },
      { signal: this.listeners.signal }
    )
    const click = () => Promise.resolve(input.click())
    const button = gone
      ? this.control("vn-asset-replace", "plus", `Add a file for ${leaf.id}`, "Add file", click)
      : this.control("vn-asset-replace", "replace", `Replace ${leaf.id}`, "Replace file", click)
    return [input, button]
  }

  // Unconfirmed on purpose, unlike remove: replacing art again and again is how the panel is used.
  private async replace(leaf: DeclaredLeaf, file: File, gone: boolean): Promise<void> {
    const needs: Loadable = leaf.kind === "audio" ? "audio" : "image"
    if ((await loadableAs(file)) !== needs) {
      const what = needs === "audio" ? "a sound this browser can play" : "an image this browser can show"
      const kept = gone ? "nothing was copied into the project" : `${leaf.path} was left as it was`
      await noticeDialog(gone ? "The file was not added" : "The asset was not replaced", [
        `${file.name} is not ${what}, so ${kept}.`,
      ])
      return
    }

    await this.work(gone ? "Adding\u2026" : "Replacing\u2026", async () => {
      try {
        await this.deps.files.write(leaf.path, file)
      } catch (e) {
        console.error("The asset could not be written into the project", e)
        await noticeDialog(gone ? "The file was not added" : "The asset was not replaced", [
          `${leaf.path} could not be written, so nothing changed.`,
        ])
        return
      }
      // The path has not changed, and the loaders skip a path they already hold, so without a rebuild the
      // old bytes stay on screen.
      await this.deps.editor.reloadAssets({ rebuild: true })
    })
  }

  private async preview(path: string): Promise<void> {
    try {
      window.open(await this.deps.resolver.resolve(path), "_blank")
    } catch (e) {
      console.error(`${path} could not be opened`, e)
      await noticeDialog("The asset could not be opened", [`${path} is not in this project.`])
    }
  }

  private async declare(declares: AssetLocation): Promise<void> {
    const state = this.deps.player.state
    const missing = missingKeys(this.deps.editor.getMissingAssets())
    const declaration = await askToDeclare(declares, {
      actorDeclared: declares.kind !== "sprite" || declaresActor(state, declares.actor),
      held: (asked) => {
        const leaf = declaredLeaf(state, asked)
        return leaf === undefined
          ? null
          : { file: leaf.file, missing: missing.has(leafKey(leaf.manifestKey)) && !this.files.has(leaf.path) }
      },
    })
    if (declaration === null) return

    await this.work("Declaring\u2026", async () => {
      const refused = await this.deps.editor.declareAsset(declaration)
      if (refused !== null) await noticeDialog("The asset was not declared", [refused])
    })
  }

  private async removeFile(file: UndeclaredFile): Promise<void> {
    if (!(await confirmFileRemoval(file))) return

    await this.work("Removing\u2026", async () => {
      try {
        await this.deps.files.remove(file.path)
      } catch (e) {
        console.error(`${file.path} could not be deleted`, e)
        await noticeDialog("The file was not removed", [`${file.path} could not be deleted, so it is still here.`])
      }
    })
  }

  private control(
    className: string,
    name: IconName,
    label: string,
    saying: string,
    onClick: () => Promise<void>
  ): HTMLButtonElement {
    const button = element("button", "vn-asset-control")
    button.classList.add(className)
    button.type = "button"
    button.setAttribute("aria-label", label)
    button.appendChild(icon(name, 15))
    const gated = name !== "eye" && !this.deps.editor.isManifestValid()
    button.disabled = gated || this.working !== null
    button.title = gated ? GATED : saying
    button.addEventListener("click", () => void onClick(), { signal: this.listeners.signal })
    return button
  }

  private async remove(leaf: DeclaredLeaf): Promise<void> {
    const named = referenceCount(this.deps.player.state.commands, referenceTo(leaf))
    if (!(await confirmRemoval(leaf, named))) return

    await this.work("Removing\u2026", async () => {
      // The declaration first, the reverse of add: a file deleted while it is still declared would be
      // reported as missing.
      const refused = await this.deps.editor.undeclareAsset(leaf.manifestKey)
      if (refused !== null) {
        await noticeDialog("The asset was not removed", [refused, "Nothing was deleted."])
        return
      }
      try {
        await this.deps.files.remove(leaf.path)
      } catch (e) {
        console.error(`${leaf.path} could not be deleted, so a file the project no longer declares is left behind`, e)
      }
    })
  }

  private footer(): HTMLElement {
    const footer = element("div", "vn-asset-panel-footer")

    const input = element("input", "vn-asset-file-input")
    input.classList.add("vn-asset-add-input")
    input.type = "file"
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0]
        input.value = ""
        if (file !== undefined) void this.add(file)
      },
      { signal: this.listeners.signal }
    )

    const add = element("button", "vn-asset-add")
    add.type = "button"
    add.appendChild(icon("plus", 16))
    add.appendChild(document.createTextNode(this.working ?? "Add asset"))
    add.disabled = this.working !== null || !this.deps.editor.isManifestValid()
    if (!this.deps.editor.isManifestValid()) add.title = GATED
    add.addEventListener("click", () => input.click(), { signal: this.listeners.signal })

    footer.append(input, add)
    return footer
  }

  private async add(file: File): Promise<void> {
    const loads = await loadableAs(file)
    if (loads === null) {
      await noticeDialog("The asset was not added", [
        `${file.name} is not an image this browser can show or a sound it can play, so nothing was copied into the project.`,
      ])
      return
    }

    const state = this.deps.player.state
    // Listed again because a name the dialog wrongly lets through is a file it overwrites.
    const taken = await this.deps.files.list()
    const declaration = await askForAsset(file, loads, {
      actors: actorBranches(state).map((branch) => branch.name),
      isDeclared: (asked) => declaredLeaf(state, asked) !== undefined,
      taken,
      undeclared: rowGroups(merged(declaredGroups(state), undeclaredFiles(taken, state), new Set())),
    })
    if (declaration === null) return

    // Asked before the copy, so that a refused declaration leaves no stray file behind.
    const cannot = this.deps.editor.canDeclareAsset(declaration)
    if (cannot !== null) {
      await noticeDialog("The asset was not added", [cannot, "Nothing was copied into the project."])
      return
    }

    await this.work("Adding\u2026", async () => {
      // The file first: adopting a declaration whose file is not there yet would report it as missing.
      try {
        await this.deps.files.write(declaredFilePath(declaration), file)
      } catch (e) {
        console.error("The asset could not be written into the project", e)
        await noticeDialog("The asset was not added", [
          `${file.name} could not be written into this project, so nothing was declared.`,
        ])
        return
      }
      const refused = await this.deps.editor.declareAsset(declaration)
      if (refused === null) return
      // Reachable only when the manifest buffer changed during the copy.
      await noticeDialog("The declaration was not written", [
        refused,
        `${file.name} was copied into this project, so declaring it by hand in manifest.yaml is all that is left.`,
      ])
    })
  }

  private async work(saying: string, job: () => Promise<void>): Promise<void> {
    // Back can close the session, and release its lock, while a dialog is up. A stopped panel must not
    // write into that project.
    if (this.stopped || this.working !== null) return
    this.working = saying
    this.draw()
    try {
      await job()
    } finally {
      await this.relist()
      this.working = null
      this.draw()
    }
  }
}

const referenceTo = (leaf: DeclaredLeaf): Reference =>
  leaf.kind === "sprite" ? { kind: "sprite", actor: leaf.actor, id: leaf.id } : { kind: leaf.kind, id: leaf.id }

const confirmRemoval = (leaf: DeclaredLeaf, named: number): Promise<boolean> =>
  confirmDialog(
    "Remove asset",
    [
      ["Remove ", identifier(leaf.id), " from this project? Its file ", identifier(leaf.file), " is deleted."],
      named === 0
        ? [identifier(leaf.id), " is not named anywhere in ", identifier("script.yaml"), "."]
        : [
            identifier(leaf.id),
            ` is named on ${named} ${named === 1 ? "line" : "lines"} in `,
            identifier("script.yaml"),
            ". They will stop drawing anything until you declare it again.",
          ],
    ],
    "Remove"
  )

const NOT_DECLARED = "not declared"

type Tally = { readonly kind: "count"; readonly declarations: number } | { readonly kind: "not declared" | "none" }

interface DrawnBranch {
  readonly name: string
  readonly key: string
  readonly tally: Tally
  readonly missing: boolean
  readonly leaves: DeclaredLeaf[]
  readonly files: UndeclaredFile[]
  readonly branches: DrawnBranch[]
}

const merged = (groups: DeclaredBranch[], undeclared: UndeclaredFiles, missing: Set<string>): DrawnBranch[] => {
  const drawn = groups.map((group) =>
    group.key === "backgrounds"
      ? declaredBranch(group, missing, undeclared.backgrounds, [])
      : group.key === "audioAssets"
      ? declaredBranch(group, missing, undeclared.audio, [])
      : declaredBranch(group, missing, [], actorsWith(group.branches, undeclared.sprites, missing))
  )
  if (undeclared.other.length > 0) {
    drawn.push({
      name: "Other files",
      key: "other",
      tally: { kind: "none" },
      missing: false,
      leaves: [],
      files: undeclared.other,
      branches: [],
    })
  }
  return drawn
}

const declaredBranch = (
  branch: DeclaredBranch,
  missing: Set<string>,
  files: UndeclaredFile[],
  branches: DrawnBranch[]
): DrawnBranch => ({
  name: branch.name,
  key: branch.key,
  tally: { kind: "count", declarations: branchCount(branch) },
  missing: branchMissing(branch, missing),
  leaves: branch.leaves,
  files,
  branches,
})

const actorsWith = (declared: DeclaredBranch[], folders: UndeclaredSprites[], missing: Set<string>): DrawnBranch[] => {
  const drawn = declared.map((branch) =>
    declaredBranch(branch, missing, folders.find((folder) => folder.actor === branch.name)?.files ?? [], [])
  )
  for (const folder of folders) {
    if (declared.some((branch) => branch.name === folder.actor)) continue
    drawn.push({
      name: folder.actor,
      key: leafKey(["actors", folder.actor]),
      tally: { kind: "not declared" },
      missing: false,
      leaves: [],
      files: folder.files,
      branches: [],
    })
  }
  return drawn
}

const rowGroups = (branches: DrawnBranch[]): Map<string, string> => {
  const groups = new Map<string, string>()
  const visit = (branch: DrawnBranch): void => {
    for (const file of branch.files) groups.set(file.path, branch.name)
    branch.branches.forEach(visit)
  }
  branches.forEach(visit)
  return groups
}

const missingKeys = (failed: DeclaredAsset[]): Set<string> => new Set(failed.map((asset) => leafKey(asset.manifestKey)))

const branchMissing = (branch: DeclaredBranch, missing: Set<string>): boolean =>
  branch.leaves.some((leaf) => missing.has(leafKey(leaf.manifestKey))) ||
  branch.branches.some((child) => branchMissing(child, missing))

const confirmFileRemoval = (file: UndeclaredFile): Promise<boolean> =>
  confirmDialog(
    "Remove file",
    [
      ["Remove ", identifier(file.path), " from this project? The file is deleted."],
      "No declaration points at it, so nothing the story draws changes.",
    ],
    "Remove"
  )

const emptyState = (): HTMLElement => {
  const empty = element("div", "vn-asset-empty")
  empty.append("Nothing declared yet.", element("br", ""), "Add a file, or write it into manifest.yaml.")
  return empty
}
