import "./chrome.css"
import "./dialog.css"

// Used instead of window.prompt and window.confirm because a validation message has to appear beside
// the field it is about.

export type DialogText = string | ReadonlyArray<string | Node>

export const identifier = (text: string): HTMLElement => {
  const elem = document.createElement("span")
  elem.classList.add("vn-dialog-identifier")
  elem.textContent = text
  return elem
}

const fill = (elem: HTMLElement, text: DialogText): void => {
  if (typeof text === "string") elem.textContent = text
  else elem.replaceChildren(...text)
}

export interface DialogOptions {
  readonly title: string
  readonly body?: DialogText[]
  readonly content?: HTMLElement
  readonly confirmLabel?: string
  readonly cancelLabel?: string
  // Return false to refuse the confirm: the dialog stays up, and the caller says why beside the field.
  readonly validate?: () => boolean
  readonly destructive?: boolean
  readonly dismissOnly?: boolean
}

export const openDialog = (options: DialogOptions): Promise<boolean> => {
  const dialog = document.createElement("dialog")
  dialog.classList.add("vn-dialog")

  const heading = document.createElement("h2")
  heading.classList.add("vn-dialog-title")
  heading.textContent = options.title
  dialog.appendChild(heading)

  for (const paragraph of options.body ?? []) {
    const elem = document.createElement("p")
    elem.classList.add("vn-dialog-body")
    fill(elem, paragraph)
    dialog.appendChild(elem)
  }

  if (options.content !== undefined) dialog.appendChild(options.content)

  const buttons = document.createElement("div")
  buttons.classList.add("vn-dialog-buttons")

  const cancel = document.createElement("button")
  cancel.type = "button"
  cancel.classList.add("vn-dialog-cancel")
  cancel.textContent = options.cancelLabel ?? "Cancel"
  cancel.addEventListener("click", () => dialog.close("cancel"))

  const confirm = document.createElement("button")
  confirm.type = "button"
  confirm.classList.add("vn-dialog-confirm")
  if (options.destructive === true) confirm.classList.add("vn-dialog-destructive")
  confirm.textContent = options.confirmLabel ?? "OK"
  confirm.addEventListener("click", () => {
    if (options.validate?.() ?? true) dialog.close("confirm")
  })

  if (options.dismissOnly !== true) buttons.appendChild(cancel)
  buttons.appendChild(confirm)
  dialog.appendChild(buttons)

  document.body.appendChild(dialog)
  const answered = new Promise<boolean>((resolve) => {
    dialog.addEventListener("close", () => {
      dialog.remove()
      resolve(dialog.returnValue === "confirm")
    })
  })
  dialog.showModal()
  return answered
}

export const noticeDialog = (title: string, body: DialogText[]): Promise<boolean> =>
  openDialog({ title, body, confirmLabel: "Close", dismissOnly: true })

export const confirmDestroyingProject = (
  title: string,
  what: string,
  confirmLabel: string,
  ...also: string[]
): Promise<boolean> =>
  confirmDialog(
    title,
    [what, "It cannot be recovered from here - only an archive you exported has a copy of it.", ...also],
    confirmLabel
  )

export const confirmOverwritingProject = (
  directory: string,
  folder: string,
  // A gerund: "renaming", "importing".
  by: string,
  ...also: string[]
): Promise<boolean> =>
  confirmDestroyingProject(
    `Overwrite "${directory}"?`,
    `A project is already filed under ${folder}, and ${by} onto it destroys that project - its script, its manifest, every asset and its saves.`,
    "Overwrite",
    ...also
  )

export const confirmDialog = (
  title: string,
  body: DialogText[],
  confirmLabel: string,
  destructive = true
): Promise<boolean> => openDialog({ title, body, confirmLabel, destructive })

export interface DialogRow<C extends HTMLElement> {
  readonly row: HTMLElement
  readonly control: C
  setProblem(message: DialogText | null): void
  setHint(hint: DialogText | undefined): void
}

export interface DialogField extends DialogRow<HTMLInputElement> {
  readonly input: HTMLInputElement
}

export const dialogField = (label: string, hint?: DialogText): DialogField => {
  const input = document.createElement("input")
  input.type = "text"
  input.classList.add("vn-dialog-input")
  const row = dialogRow(label, input, hint)
  return { ...row, input: row.control }
}

export const dialogSelect = (label: string, options: string[], hint?: DialogText): DialogRow<HTMLSelectElement> => {
  const select = document.createElement("select")
  select.classList.add("vn-dialog-input")
  for (const value of options) {
    const option = document.createElement("option")
    option.value = value
    option.textContent = value
    select.appendChild(option)
  }
  return dialogRow(label, select, hint)
}

const dialogRow = <C extends HTMLElement>(label: string, control: C, hint?: DialogText): DialogRow<C> => {
  const row = document.createElement("label")
  row.classList.add("vn-dialog-field")

  const caption = document.createElement("span")
  caption.classList.add("vn-dialog-label")
  caption.textContent = label
  row.appendChild(caption)

  row.appendChild(control)

  const note = document.createElement("span")
  note.classList.add("vn-dialog-hint")
  row.appendChild(note)

  let current = hint
  const show = (problem: DialogText | null) => {
    control.classList.toggle("vn-dialog-input-problem", problem !== null)
    note.classList.toggle("vn-dialog-hint-problem", problem !== null)
    const text = problem ?? current ?? ""
    if (typeof text === "string") note.textContent = text
    else note.replaceChildren(...text)
    note.hidden = note.textContent === ""
    if (problem === null) note.removeAttribute("role")
    else note.setAttribute("role", "alert")
  }
  show(null)

  return {
    row,
    control,
    setProblem: show,
    setHint: (next) => {
      current = next
      if (!note.classList.contains("vn-dialog-hint-problem")) show(null)
    },
  }
}
