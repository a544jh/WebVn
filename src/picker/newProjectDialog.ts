import { dialogField, openDialog } from "../chrome/dialog"
import { validateProjectId } from "../yamlParser/parseManifest"

export interface NewProject {
  readonly id: string
  readonly title: string
}

export const askForNewProject = async (isTaken: (id: string) => boolean): Promise<NewProject | null> => {
  const title = dialogField("Title")
  title.input.addEventListener("input", () => title.setProblem(null))
  const id = dialogField(
    "Id",
    "Names its folder, its saves and its export file. Renaming later brings your work along, but breaks saves for anyone already playing a build you published."
  )
  id.input.classList.add("vn-dialog-input-mono")

  const form = document.createElement("div")
  form.classList.add("vn-dialog-form")
  form.append(title.row, id.row)

  let tracking = true
  id.input.addEventListener("input", () => {
    tracking = false
    id.setProblem(null)
  })
  title.input.addEventListener("input", () => {
    if (!tracking) return
    id.input.value = slugify(title.input.value)
    id.setProblem(null)
  })

  const confirmed = await openDialog({
    title: "New project",
    content: form,
    confirmLabel: "Create",
    destructive: false,
    validate: () => {
      const blankTitle = title.input.value.trim() === "" ? "Give the project a title." : null
      title.setProblem(blankTitle)

      const problem = idProblem(id.input.value.trim(), isTaken)
      id.setProblem(problem)
      return blankTitle === null && problem === null
    },
  })

  if (!confirmed) return null
  return { id: id.input.value.trim(), title: title.input.value.trim() }
}

const idProblem = (id: string, isTaken: (id: string) => boolean): string | null => {
  if (id === "") return "Give the project an id - the title has no letters or digits to make one from."
  const problem = validateProjectId(id)
  if (problem !== null) return `An id ${problem}`
  if (isTaken(id)) return "A project with this id already exists."
  return null
}

export const slugify = (title: string): string =>
  title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "")
