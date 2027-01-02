import { Composer, Document, isNode, LineCounter, Node, Parser } from "yaml"
import { ErrorLevel, ParserError, SourceLocation } from "../core/commands/Parser"

export const FIRST_LINE: SourceLocation = { startLine: 1, endLine: 1 }

// Returns every document, so that a caller can refuse a stray `---` rather than drop what follows it.
export const composeDocuments = (text: string): [Document[], LineCounter] => {
  const lineCounter = new LineCounter()
  const parser = new Parser(lineCounter.addNewLine)
  const composer = new Composer()
  return [Array.from(composer.compose(parser.parse(text), true, text.length)), lineCounter]
}

export const yamlProblems = (doc: Document, lc: LineCounter): ParserError[] => {
  const problems: ParserError[] = []
  for (const warning of doc.warnings) {
    problems.push(yamlProblem("YAML parse warning: " + warning.message, warning.pos[0], lc, ErrorLevel.WARNING))
  }
  for (const error of doc.errors) {
    problems.push(yamlProblem("YAML parse error: " + error.message, error.pos[0], lc, ErrorLevel.ERROR))
  }
  return problems
}

const yamlProblem = (message: string, offset: number, lc: LineCounter, level: ErrorLevel): ParserError => {
  const line = lc.linePos(offset).line
  return new ParserError(message, { startLine: line, endLine: line }, level)
}

export const getLines = (item: Node, lc: LineCounter): SourceLocation => {
  const endPos = lc.linePos(item.range?.[1] || 0)
  const endLine = endPos.col === 1 ? endPos.line - 1 : endPos.line
  return { startLine: lc.linePos(item.range?.[0] || 0).line, endLine }
}

export const documentLines = (doc: Document, lc: LineCounter): SourceLocation =>
  isNode(doc.contents) ? getLines(doc.contents, lc) : FIRST_LINE

export const multiDocumentError = (docs: Document[], lc: LineCounter, subject: string): ParserError | undefined => {
  if (docs.length <= 1) return undefined
  return new ParserError(`${subject} is a single YAML document.`, documentLines(docs[1], lc), ErrorLevel.ERROR)
}

// Splits where the composer finds a boundary, so a `---` inside a block scalar is not one.
export const splitDocuments = (text: string): string[] => {
  const [docs] = composeDocuments(text)
  const starts = [0]
  for (const doc of docs.slice(1)) {
    if (doc.range === undefined) return [text]
    starts.push(doc.range[0])
  }
  return starts.map((start, i) => {
    const part = text.slice(start, i + 1 < starts.length ? starts[i + 1] : undefined)
    return i === 0 ? part : part.replace(/^---[^\S\n]*\n?/, "")
  })
}
