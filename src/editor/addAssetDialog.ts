import { dialogField, dialogSelect, DialogText, identifier, openDialog } from "../chrome/dialog"
import { Loadable } from "../assetLoaders/probe"
import { AssetDeclaration, AssetKind } from "../core/manifest"
import { AssetLocation, declaredFilePath } from "../domRenderer/assetPaths"
import { validateActorId, validateAssetId } from "../yamlParser/parseManifest"
import { declarationOf } from "./undeclaredFiles"

// Matched by position rather than by text, because an author may give an actor exactly this name.
const NEW_ACTOR = "New actor..."

const KINDS: Record<Loadable, ReadonlyArray<[label: string, kind: AssetKind]>> = {
  image: [
    ["Background", "background"],
    ["Sprite", "sprite"],
  ],
  audio: [["Audio", "audio"]],
}

const NOUNS: Record<AssetKind, string> = {
  background: "A background",
  audio: "An audio asset",
  sprite: "A sprite",
}

const scriptUse = (kind: AssetKind, id: string): DialogText =>
  kind === "sprite"
    ? "What the script names this sprite."
    : ["What the script names. ", identifier(`${kind === "background" ? "bg" : "bgm"}: ${id}`)]

export interface AssetChoices {
  readonly actors: string[]
  readonly isDeclared: (declaration: AssetDeclaration) => boolean
  // A set rather than a lookup, because `validate` is synchronous. The project lock keeps it current.
  readonly taken: ReadonlySet<string>
  readonly undeclared: ReadonlyMap<string, string>
}

export const askForAsset = async (
  file: File,
  loads: Loadable,
  choices: AssetChoices
): Promise<AssetDeclaration | null> => {
  const kinds = KINDS[loads]
  const kind = dialogSelect(
    "Kind",
    kinds.map(([label]) => label)
  )
  kind.control.disabled = kinds.length === 1

  const actor = dialogSelect("Actor", [...choices.actors, NEW_ACTOR])
  const actorName = dialogField("Actor name")

  const id = dialogField("Id")
  id.input.classList.add("vn-dialog-input-mono")
  id.input.value = basename(file.name)

  // Asked for rather than derived from the id, which may hold characters a filename cannot.
  const fileName = dialogField("File name")
  fileName.input.classList.add("vn-dialog-input-mono")
  fileName.input.value = file.name

  const form = document.createElement("div")
  form.classList.add("vn-dialog-form")
  form.append(kind.row, actor.row, actorName.row, id.row, fileName.row)

  const chosenKind = (): AssetKind => kinds[kind.control.selectedIndex][1]
  const newActor = (): boolean => actor.control.selectedIndex === choices.actors.length
  const chosenActor = (): string => (newActor() ? actorName.input.value.trim() : actor.control.value)

  const described = (): AssetDeclaration => {
    const chosen = chosenKind()
    const fields = { id: id.input.value.trim(), file: fileName.input.value.trim() }
    return chosen === "sprite" ? { kind: chosen, actor: chosenActor(), ...fields } : { kind: chosen, ...fields }
  }

  const refresh = (): void => {
    const sprite = chosenKind() === "sprite"
    actor.row.hidden = !sprite
    actorName.row.hidden = !sprite || !newActor()
    id.setHint(scriptUse(chosenKind(), id.input.value.trim() === "" ? "…" : id.input.value.trim()))
    fileName.setHint(["Stored as ", identifier(declaredFilePath(described()))])
  }

  actorName.setHint([
    "Must be capitalized - the script speaks as ",
    identifier("Name:"),
    ". Only ",
    identifier("default"),
    " and ",
    identifier("narrator"),
    " are lowercase.",
  ])

  for (const field of [kind, actor, actorName, id, fileName]) {
    field.control.addEventListener("input", () => {
      field.setProblem(null)
      refresh()
    })
    field.control.addEventListener("change", refresh)
  }
  refresh()

  const confirmed = await openDialog({
    title: "Add asset",
    body: [["Adding ", identifier(file.name), `, ${fileSize(file.size)}.`]],
    content: form,
    confirmLabel: "Add",
    destructive: false,
    validate: () => {
      const declaration = described()
      const actorProblem =
        declaration.kind === "sprite" && newActor()
          ? declaration.actor === ""
            ? "Give the actor a name."
            : validateActorId(declaration.actor)
          : null
      actorName.setProblem(actorProblem)

      const idProblem =
        validateAssetId(declaration.kind, declaration.id) ??
        (choices.isDeclared(declaration) ? `${NOUNS[declaration.kind]} with this id is already declared.` : null)
      id.setProblem(idProblem)

      const path = declaredFilePath(declaration)
      const holder = choices.undeclared.get(path)
      const fileProblem: DialogText | null =
        declaration.file === ""
          ? "Give the file a name."
          : holder !== undefined
          ? [
              identifier(path),
              ` is in this project but not declared. Declare it from its row under ${holder}, or give this file another name.`,
            ]
          : choices.taken.has(path)
          ? `${path} is already in this project. Give this file another name.`
          : null
      fileName.setProblem(fileProblem)

      return actorProblem === null && idProblem === null && fileProblem === null
    },
  })

  return confirmed ? described() : null
}

export interface DeclareChoices {
  readonly actorDeclared: boolean
  readonly held: (declaration: AssetDeclaration) => HeldDeclaration | null
}

export interface HeldDeclaration {
  readonly file: string
  readonly missing: boolean
}

export const askToDeclare = async (
  declares: AssetLocation,
  choices: DeclareChoices
): Promise<AssetDeclaration | null> => {
  const id = dialogField("Id")
  id.input.classList.add("vn-dialog-input-mono")
  id.input.value = basename(declares.file.slice(declares.file.lastIndexOf("/") + 1))

  const form = document.createElement("div")
  form.classList.add("vn-dialog-form")
  form.append(id.row)

  const asked = (): AssetDeclaration => declarationOf(declares, id.input.value.trim())
  const refresh = (): void =>
    id.setHint(scriptUse(declares.kind, id.input.value.trim() === "" ? "…" : id.input.value.trim()))
  id.input.addEventListener("input", () => {
    id.setProblem(null)
    refresh()
  })
  refresh()

  const already = "It is already in this project, so nothing is copied."
  const body: DialogText[] = [
    declares.kind === "sprite"
      ? ["Declaring ", identifier(declares.file), " as a sprite for ", identifier(declares.actor), `. ${already}`]
      : ["Declaring ", identifier(declares.file), ` as ${ARTICLED[declares.kind]}. ${already}`],
  ]
  if (declares.kind === "sprite" && !choices.actorDeclared) {
    body.push([identifier(declares.actor), " is not declared yet, so this declares the actor too."])
  }

  const confirmed = await openDialog({
    title: "Declare asset",
    body,
    content: form,
    confirmLabel: "Declare",
    destructive: false,
    validate: () => {
      const declaration = asked()
      const problem =
        validateAssetId(declaration.kind, declaration.id) ?? heldProblem(declaration, choices.held(declaration))
      id.setProblem(problem)
      return problem === null
    },
  })

  return confirmed ? asked() : null
}

const heldProblem = (declaration: AssetDeclaration, held: HeldDeclaration | null): DialogText | null =>
  held === null
    ? null
    : held.missing
    ? [
        identifier(declaration.id),
        " is already declared, and its file ",
        identifier(held.file),
        " is missing. To use this file for it, change ",
        identifier(held.file),
        " to ",
        identifier(declaration.file),
        " in ",
        identifier("manifest.yaml"),
        ".",
      ]
    : `${NOUNS[declaration.kind]} with this id is already declared.`

const ARTICLED: Record<Exclude<AssetKind, "sprite">, string> = {
  background: "a background",
  audio: "an audio asset",
}

const basename = (name: string): string => name.replace(/(?!^)\.[^.]*$/, "")

const fileSize = (bytes: number): string =>
  bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`
