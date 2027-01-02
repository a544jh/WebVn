import { beforeEach, describe, expect, it } from "vitest"
import { confirmDialog, dialogField, openDialog } from "../../src/chrome/dialog"
import { icon } from "../../src/chrome/icons"

// Deliberately without src/editor/editor.ts: the picker draws all of this before any editor exists.
import "../../src/chrome/chrome.css"
import "../../src/domRenderer/defaultTheme.css"

const token = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

beforeEach(() => {
  document.body.innerHTML = ""
})

describe("the chrome's vocabulary", () => {
  it("resolves the status tokens with no editor on the page", () => {
    expect(token("--vn-editor-status-ok")).toBe("green")
    expect(token("--vn-editor-status-warning")).toBe("orange")
    expect(token("--vn-editor-status-error")).toBe("red")
    expect(token("--vn-editor-marker-position")).toBe("blue")
  })

  it("renders the chrome in Source Sans 3 and the stage in Source Code Pro", () => {
    const stage = document.createElement("div")
    stage.classList.add("vn-textbox-renderer")
    document.body.appendChild(stage)

    expect(getComputedStyle(document.body).fontFamily).toContain("Source Sans 3")
    expect(getComputedStyle(stage).fontFamily).toContain("Source Code Pro")
  })

  it("gives a button the chrome's face, which it would not inherit on its own", () => {
    const button = document.createElement("button")
    document.body.appendChild(button)

    expect(getComputedStyle(button).fontFamily).toContain("Source Sans 3")
  })
})

describe("the icon helper", () => {
  it("returns an SVG element rather than markup", () => {
    expect(icon("chevron-left")).toBeInstanceOf(SVGElement)
  })

  it("hands out independent elements for one name", () => {
    const first = icon("plus")
    const second = icon("plus")

    expect(first).not.toBe(second)
    first.remove()
    expect(second.isConnected).toBe(false)
    expect(first.firstElementChild).not.toBe(second.firstElementChild)
  })

  it("takes its colour from whatever contains it", () => {
    const row = document.createElement("div")
    row.style.color = "rgb(255, 0, 0)"
    row.appendChild(icon("trash-2"))
    document.body.appendChild(row)

    expect(getComputedStyle(row.firstElementChild as SVGElement).stroke).toBe("rgb(255, 0, 0)")
  })

  it("draws one name at two sizes", () => {
    expect(icon("plus", 24).getAttribute("width")).toBe("24")
    expect(icon("plus").getAttribute("width")).toBe("16")
  })
})

describe("the dialog surface", () => {
  const dialogEl = (): HTMLDialogElement => document.querySelector("dialog.vn-dialog") as HTMLDialogElement

  it("resolves true on confirm and takes itself down", async () => {
    const answered = confirmDialog("Delete it?", ["This cannot be undone."], "Delete")
    ;(dialogEl().querySelector(".vn-dialog-confirm") as HTMLButtonElement).click()

    expect(await answered).toBe(true)
    expect(document.querySelector("dialog.vn-dialog")).toBe(null)
  })

  it("resolves false however it is closed", async () => {
    // Escape cannot be raised from script. It and Cancel both end in this same `close` event.
    const answered = confirmDialog("Delete it?", [], "Delete")
    dialogEl().close()

    expect(await answered).toBe(false)
    expect(document.querySelector("dialog.vn-dialog")).toBe(null)
  })

  it("keeps a refused confirm on screen, with what was typed still in it", async () => {
    const field = dialogField("Id", "Names its folder.")
    field.input.value = "half typed"
    let allow = false
    const answered = openDialog({ title: "Name it", content: field.row, validate: () => allow })

    const confirm = dialogEl().querySelector(".vn-dialog-confirm") as HTMLButtonElement
    confirm.click()
    expect(dialogEl()).not.toBe(null)
    expect((dialogEl().querySelector("input") as HTMLInputElement).value).toBe("half typed")

    allow = true
    confirm.click()
    expect(await answered).toBe(true)
  })

  it("puts a field's problem on the field, and takes it back off", () => {
    const field = dialogField("Id", "Names its folder.")
    const note = field.row.querySelector(".vn-dialog-hint") as HTMLElement
    expect(note.textContent).toBe("Names its folder.")

    field.setProblem("A project with this id already exists.")
    expect(note.textContent).toBe("A project with this id already exists.")
    expect(note.classList.contains("vn-dialog-hint-problem")).toBe(true)
    expect(field.input.classList.contains("vn-dialog-input-problem")).toBe(true)

    field.setProblem(null)
    expect(note.textContent).toBe("Names its folder.")
    expect(field.input.classList.contains("vn-dialog-input-problem")).toBe(false)
  })
})
