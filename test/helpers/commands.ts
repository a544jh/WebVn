// Registers every command handler. Without it getCommandHandler finds nothing.
import "../../src/core/player"
import { Command } from "../../src/core/commands/Command"
import { getCommandHandler, ParserError, SourceLocation } from "../../src/core/commands/Parser"

export const loc: SourceLocation = { startLine: 1, endLine: 1 }

export const parseCommand = (name: string, obj: unknown): Command | ParserError => {
  const handler = getCommandHandler(name)
  if (handler === undefined) throw new Error(`${name} command not registered`)
  return handler(obj, loc)
}

export const makeCommand = (name: string, obj: unknown): Command => {
  const result = parseCommand(name, obj)
  if (result instanceof ParserError) throw new Error(`failed to parse ${name} command: ${result.message}`)
  return result
}
