import { Document, isAlias, isMap, isNode, isPair, isScalar, isSeq, LineCounter, YAMLSeq } from "yaml"
import { ErrorLevel, getCommandHandler, ParserError, VnParser } from "../core/commands/Parser"
import { NARRATOR_ACTOR_ID, VnPlayerState } from "../core/state"
import { seedState, VnManifest } from "../core/manifest"
import { Command } from "../core/commands/Command"
import { Say } from "../core/commands/text/Say"
import { checkJumpTargets } from "../core/commands/controlFlow/jumpTargets"
import { updateLabels } from "../core/commands/controlFlow/Label"
import { checkReferences } from "../core/commands/references"
import { composeDocuments, FIRST_LINE, getLines, multiDocumentError, yamlProblems } from "./yamlDocument"
import { parseManifest } from "./parseManifest"

const parseStory = (text: string, manifest: VnManifest): [VnPlayerState, ParserError[]] => {
  let newState = seedState(manifest)
  let errors: ParserError[] = []

  const [docs, lineCounter] = composeDocuments(text)
  const doc = docs[0]

  errors = errors.concat(yamlProblems(doc, lineCounter))
  const multiDocument = multiDocumentError(docs, lineCounter, "A script")
  if (multiDocument !== undefined) errors.push(multiDocument)

  const storyNode = doc.get("story", true)
  if (storyNode === undefined) {
    errors.push(new ParserError("story missing.", FIRST_LINE, ErrorLevel.ERROR))
  } else if (!isSeq(storyNode) && isNode(storyNode)) {
    errors.push(new ParserError("story must be a sequence", getLines(storyNode, lineCounter), ErrorLevel.ERROR))
  } else if (isSeq(storyNode)) {
    const [commands, storyErrors] = storyToCommands(storyNode, doc, lineCounter)
    // Checked over the finished list, which keeps its length: saves are recorded against command indices.
    const [checked, referenceErrors] = checkReferences(commands, manifest)
    errors = errors.concat(storyErrors, referenceErrors)
    newState = { ...newState, commands: checked }
  }

  const [labeled, labelErrors] = updateLabels(newState)
  newState = labeled
  errors = errors.concat(labelErrors, checkJumpTargets(newState))

  return [newState, errors]
}

const storyToCommands = (story: YAMLSeq<unknown>, doc: Document, lc: LineCounter): [Command[], ParserError[]] => {
  const commands: Command[] = []
  const errors: ParserError[] = []

  const nodeEvaluators: NodeToCommand[] = [singleString, registeredCommand, mapWithOneCapitalizedStringValue]

  for (let item of story.items) {
    if (isAlias(item)) {
      const source = item.resolve(doc)
      if (source === undefined) {
        errors.push(new ParserError(`Unknown anchor *${item.source}.`, getLines(item, lc), ErrorLevel.ERROR))
        continue
      }
      // Object.create keeps the node's non-enumerable type symbol, which a spread would drop. The range of
      // its own points errors at where the anchor is used.
      item = Object.assign(Object.create(source), { range: item.range })
    }

    let recognized = false
    for (const evaluator of nodeEvaluators) {
      const result = evaluator(item, lc)
      if (result instanceof Command) {
        commands.push(result)
        recognized = true
        break
      } else if (result instanceof ParserError) {
        errors.push(result)
        recognized = true
        break
      }
    }
    if (!recognized && isNode(item)) {
      const noMatchError = new ParserError(
        `Unrecognized item. A command should be a string or a single-keyed map.`,
        getLines(item, lc),
        ErrorLevel.WARNING
      )
      errors.push(noMatchError)
    }
  }
  return [commands, errors]
}

type NodeToCommand = (item: unknown, lc: LineCounter) => Command | ParserError | undefined

const singleString: NodeToCommand = (item, lc) => {
  if (isScalar(item) && typeof item.value === "string") {
    return new Say(getLines(item, lc), NARRATOR_ACTOR_ID, item.value)
  }
}

const registeredCommand: NodeToCommand = (item, lc) => {
  if (isMap(item) && item.items.length === 1 && isPair(item.items[0])) {
    const pair = item.items[0]
    if (isScalar(pair.key) && typeof pair.key.value === "string" && isNode(pair.value)) {
      const key = pair.key.value
      const handler = getCommandHandler(key)
      if (handler !== undefined) {
        const location = getLines(item, lc)
        const obj = pair.value.toJSON()
        return handler(obj, location)
      } else if (key[0] === key[0].toLowerCase()) {
        return new ParserError(`${key} is not a recognized command.`, getLines(item, lc), ErrorLevel.WARNING)
      }
    }
  }
}

const mapWithOneCapitalizedStringValue: NodeToCommand = (item, lc) => {
  if (isMap(item) && item.items.length === 1 && isPair(item.items[0])) {
    const line = getLines(item, lc)
    const pair = item.items[0]
    if (isScalar(pair.key) && typeof pair.key.value === "string") {
      const key = pair.key.value
      if (key[0] !== key[0].toLowerCase()) {
        if (isScalar(pair.value) && typeof pair.value.value === "string") {
          return new Say(line, key, pair.value.value)
        } else {
          return new ParserError("Value of Say command must be a string.", line, ErrorLevel.WARNING)
        }
      }
    }
  }
}

export const YamlParser: VnParser = {
  parseStory,
  parseManifest,
}
