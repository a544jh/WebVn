import { identifier, noticeDialog, openDialog } from "./chrome/dialog"
import { icon, IconName } from "./chrome/icons"
import { VnEditor } from "./editor/editor"
import { BootedEditor } from "./editorBoot"
import { publishProject, PublishResult } from "./storage/archive"

export const face = (button: HTMLButtonElement, name: IconName, label: string): void => {
  button.replaceChildren(icon(name, 14), document.createTextNode(label))
}

export const gateOnManifest = (editor: VnEditor, button: HTMLButtonElement, reason: string): void => {
  const gate = () => {
    const valid = editor.isManifestValid()
    button.disabled = !valid
    button.title = valid ? "" : reason
  }
  editor.onManifestStateChangeCallbacks.push(gate)
  gate()
}

// Cleared only while the line still holds this message, so that it does not take another tool's with it.
export const wireJumpRefusal = (editor: VnEditor, message: HTMLElement): void => {
  let said: string | null = null
  editor.onJumpRefusalCallbacks.push((refusal) => {
    if (refusal !== null) message.textContent = refusal
    else if (message.textContent === said) message.textContent = ""
    said = refusal
  })
}

export interface PublishWiring {
  readonly playerFolder: string
  readonly deliver: (blob: Blob, filename: string) => void
}

type Session = Pick<BootedEditor, "directory" | "storing" | "editor">

export const wirePublish = (
  button: HTMLButtonElement,
  session: Session,
  wiring: PublishWiring,
  signal?: AbortSignal
): void => {
  face(button, "globe", "Publish")

  const publish = async () => {
    button.disabled = true
    button.textContent = "Publishing\u2026"
    await publishSession(session, wiring, () => {
      face(button, "globe", "Publish")
      button.disabled = !session.editor.isManifestValid()
    })
  }
  button.addEventListener("click", () => void publish(), { signal })

  gateOnManifest(session.editor, button, "manifest.yaml does not parse - a project cannot be published until it does")
}

export const publishSession = async (session: Session, wiring: PublishWiring, settled?: () => void): Promise<void> => {
  let result: PublishResult | null
  try {
    await session.storing.flush()
    result = await publishProject(session.directory, wiring.playerFolder)
  } catch (e) {
    console.error("The project could not be published", e)
    result = null
  }
  if (result !== null && result.kind === "published") wiring.deliver(result.blob, result.filename)
  settled?.()
  await announce(result)
}

const announce = (result: PublishResult | null): Promise<unknown> => {
  if (result === null) return noticeDialog("Not published", ["The project could not be published - see the console."])
  if (result.kind === "published") {
    return noticeDialog("Published", [
      ["Your browser is saving ", identifier(result.filename), ". It is the whole story, ready for readers."],
      "To let people read it, extract it onto any static web host and open the folder's address.",
      "Opening index.html straight from your disk will not work. It has to be served from a web host.",
    ])
  }
  if (result.kind === "missing") return missingFiles(result.files)
  return noticeDialog("Not published", [`The project was not published: ${result.problem}.`, result.advice])
}

const missingFiles = (files: readonly string[]): Promise<unknown> => {
  const list = document.createElement("ul")
  list.classList.add("vn-dialog-list")
  for (const path of files) {
    const item = document.createElement("li")
    item.textContent = path
    list.appendChild(item)
  }
  const fix = document.createElement("p")
  fix.classList.add("vn-dialog-body")
  fix.textContent =
    "Add each one in the asset panel, or remove its declaration. Each is marked orange on the line that declares it."

  const content = document.createElement("div")
  content.classList.add("vn-dialog-form")
  content.append(list, fix)

  return openDialog({
    title: "Not published",
    body: [
      "These files are declared in manifest.yaml but are missing, and a reader would reach a scene that breaks without them:",
    ],
    content,
    confirmLabel: "Close",
    dismissOnly: true,
  })
}
