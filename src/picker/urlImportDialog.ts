import { dialogField, openDialog } from "../chrome/dialog"
import { publishedFolderAt } from "../publishedFolder"

export const askForPublishedFolder = async (): Promise<string | null> => {
  const address = dialogField("Address", "The folder's own address, or any page in it - index.html, manifest.yaml.")
  address.input.classList.add("vn-dialog-input-mono")
  address.input.spellcheck = false
  address.input.placeholder = "https://"
  address.input.addEventListener("input", () => address.setProblem(null))

  let folder: string | null = null
  const confirmed = await openDialog({
    title: "Import from URL",
    body: [
      "Paste the address of a published WebVn story. It arrives in your library as a new project, with its art and audio - a copy, so it keeps working if that site goes away.",
    ],
    content: address.row,
    confirmLabel: "Import",
    destructive: false,
    validate: () => {
      const meant = publishedFolderAt(address.input.value)
      address.setProblem(meant.kind === "refused" ? meant.problem : null)
      folder = meant.kind === "folder" ? meant.url : null
      return folder !== null
    },
  })
  return confirmed ? folder : null
}
