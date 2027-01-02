// The stage's own dialog, drawn inside the vn root because confirm() and alert() leave fullscreen. Separate
// from src/chrome/dialog.ts, and with its own class names: the editor puts both on one page.

export interface StageDialogAnswer {
  label: string
  disabled?: boolean
}

export interface StageDialogSpec {
  title: string
  detail?: HTMLElement
  line: string
  answers: StageDialogAnswer[]
}

export function createStageDialog(spec: StageDialogSpec, onAnswer: (index: number) => void): HTMLDivElement {
  const text = element("vn-stage-dialog-text")
  text.append(element("vn-stage-dialog-title", spec.title))
  if (spec.detail !== undefined) text.append(spec.detail)
  text.append(element("vn-stage-dialog-line", spec.line))

  const answers = element("vn-stage-dialog-answers")
  spec.answers.forEach((answer, index) => {
    const elem = element("vn-stage-dialog-answer", answer.label)
    elem.setAttribute("role", "button")
    if (answer.disabled === true) {
      elem.classList.add("vn-stage-dialog-answer-disabled")
      elem.setAttribute("aria-disabled", "true")
    } else {
      elem.addEventListener("click", () => onAnswer(index))
    }
    answers.append(elem)
  })

  const boxes = element("vn-stage-dialog-boxes")
  boxes.append(text, answers)

  const dialog = element("vn-stage-dialog")
  dialog.setAttribute("role", "dialog")
  dialog.setAttribute("aria-modal", "true")
  dialog.append(boxes)
  return dialog
}

function element(className: string, text?: string): HTMLDivElement {
  const elem = document.createElement("div")
  elem.classList.add(className)
  if (text !== undefined) elem.innerText = text
  return elem
}
