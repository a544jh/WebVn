import { z } from "zod"
import { Reference } from "../../manifest"
import { VnPlayerState } from "../../state"
import { Command } from "../Command"
import { makeZodCmdHandler, registerCommandHandler, SourceLocation } from "../Parser"

const sfxCmdSchema = z.string()

type SfxCmd = z.infer<typeof sfxCmdSchema>

class Sfx extends Command {
  constructor(location: SourceLocation, private cmd: SfxCmd) {
    super(location)
  }

  apply(state: VnPlayerState): VnPlayerState {
    return {
      ...state,
      animatableState: { ...state.animatableState, audio: { ...state.animatableState.audio, sfx: this.cmd } },
    }
  }

  // `stop` is deliberately not exempt: only `bgm` handles it, so `sfx: stop` has to warn.
  public references(): Reference[] {
    return [{ kind: "audio", id: this.cmd }]
  }
}

registerCommandHandler("sfx", makeZodCmdHandler(sfxCmdSchema, Sfx))
