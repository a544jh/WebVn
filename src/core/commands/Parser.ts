import { ZodTypeAny, ZodError } from "zod"
import { VnManifest } from "../manifest"
import { VnPlayerState } from "../state"
import { Command } from "./Command"

export type SimpleCommandParser = (s: string) => Command[]

export enum ErrorLevel {
  WARNING,
  ERROR,
}

export interface SourceLocation {
  startLine: number
  endLine: number
}

export class ParserError {
  constructor(message: string, location: SourceLocation, level: ErrorLevel) {
    this.message = message
    this.location = location
    this.level = level
  }

  message: string
  location: SourceLocation
  level: ErrorLevel
}

export type ObjectToCommand = (obj: unknown, location: SourceLocation) => Command | ParserError

interface CommandHandlers {
  [index: string]: ObjectToCommand
}

const registeredCommands: CommandHandlers = {}

export const registerCommandHandler = (command: string, handler: ObjectToCommand): void => {
  if (command[0] !== command[0].toLowerCase()) {
    throw new Error(`Command ${command} must be non-capitalized. Capitalized keys are reserved for actors.`)
  }
  if (registeredCommands[command] !== undefined) {
    throw new Error(`Command ${command} already registered`)
  }
  registeredCommands[command] = handler
}

export const getCommandHandler = (command: string): ObjectToCommand | undefined => {
  return registeredCommands[command]
}

export interface VnParser {
  parseStory(text: string, manifest: VnManifest): [VnPlayerState, ParserError[]]
  // Null when validation fails, unlike parseStory, which always returns a playable state (ADR 0002).
  parseManifest(text: string): [VnManifest | null, ParserError[]]
}

export function tsHasOwnProperty<X extends unknown, Y extends PropertyKey>(
  obj: X,
  prop: Y
): obj is X & Record<Y, unknown> {
  return Object.prototype.hasOwnProperty.call(obj, prop)
}

export interface ZodCommandCtor {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new (location: SourceLocation, cmd: any): Command
}

export function makeZodCmdHandler(schema: ZodTypeAny, cmdConstuctor: ZodCommandCtor): ObjectToCommand {
  return (obj: unknown, location: SourceLocation) => {
    try {
      const cmd = schema.parse(obj)
      return new cmdConstuctor(location, cmd)
    } catch (e) {
      const zodError = e as ZodError
      return new ParserError(zodError.message, location, ErrorLevel.WARNING)
    }
  }
}
