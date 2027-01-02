import { Reference, undeclaredMessage, VnManifest } from "../manifest"
import { Command } from "./Command"
import { NoOp } from "./NoOp"
import { ErrorLevel, ParserError } from "./Parser"

// Checks a story's references against the manifest. An undeclared one is a warning on its line, and its
// command is replaced by a no-op (ADR 0004).

const isDeclared = (manifest: VnManifest, reference: Reference): boolean => {
  switch (reference.kind) {
    case "background":
      return manifest.backgrounds[reference.id] !== undefined
    case "audio":
      return manifest.audioAssets[reference.id] !== undefined
    case "actor":
      return manifest.actors[reference.id] !== undefined
    case "sprite":
      return manifest.actors[reference.actor]?.sprites?.[reference.id] !== undefined
  }
}

// An undeclared actor swallows the sprite references to it: the actor's own warning says enough.
const undeclaredReferences = (command: Command, manifest: VnManifest): Reference[] => {
  const undeclared = command.references().filter((reference) => !isDeclared(manifest, reference))
  const undeclaredActors = undeclared.filter((r) => r.kind === "actor").map((r) => r.id)

  return undeclared.filter((r) => !(r.kind === "sprite" && undeclaredActors.includes(r.actor)))
}

// How many script lines name this reference. Counts distinct lines, and looks inside NoOps at what they replaced.
export const referenceCount = (commands: Command[], reference: Reference): number => {
  const lines = new Set<number>()
  for (const command of commands) {
    const named = (command instanceof NoOp ? command.replaced : command).references()
    if (named.some((candidate) => sameReference(candidate, reference))) {
      lines.add(command.getSourceLocation().startLine)
    }
  }
  return lines.size
}

const sameReference = (a: Reference, b: Reference): boolean =>
  a.kind === b.kind && a.id === b.id && (a.kind === "sprite" && b.kind === "sprite" ? a.actor === b.actor : true)

export const checkReferences = (commands: Command[], manifest: VnManifest): [Command[], ParserError[]] => {
  const errors: ParserError[] = []

  // Mapped, never filtered: saves are paths of indices into this list.
  const checked = commands.map((command) => {
    const undeclared = undeclaredReferences(command, manifest)
    for (const reference of undeclared) {
      errors.push(new ParserError(undeclaredMessage(reference), command.getSourceLocation(), ErrorLevel.WARNING))
    }
    if (undeclared.length === 0 || command.survivesUndeclaredReference()) return command
    return new NoOp(command)
  })

  return [checked, errors]
}
