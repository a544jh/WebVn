import { describe, expect, it } from "vitest"
import demoManifestYaml from "../../test-assets/manifest.yaml?raw"
import { ErrorLevel } from "../../src/core/commands/Parser"
import { declarationLocations } from "../../src/yamlParser/parseManifest"
import { YamlParser } from "../../src/yamlParser/YamlParser"

const parse = (yaml: string) => YamlParser.parseManifest(yaml)

const V1 = "formatVersion: 1\n"

const withId = (id: string) => V1 + `id: ${id}\ntitle: Some Title\n`

const messages = (yaml: string) => parse(yaml)[1].map((e) => e.message)

describe("parseManifest", () => {
  it("parses a manifest declaring everything", () => {
    const [manifest, errors] = parse(`
formatVersion: 1
id: my-story
title: My Story
actors:
  A1:
    name: Actor
    nameTagColor: purple
    sprites:
      idle: idle.png
      shocked: "2.png"
backgrounds:
  classroom: a.png
  hallway: b.png
audioAssets:
  daylight:
    file: bgm/map01.ogg
    title: Daylight
    artist: a544jh
  bigthump: sfx/bigthump.ogg
`)
    expect(errors).toEqual([])
    expect(manifest).toEqual({
      id: "my-story",
      title: "My Story",
      actors: {
        A1: { name: "Actor", nameTagColor: "purple", sprites: { idle: "idle.png", shocked: "2.png" } },
      },
      backgrounds: { classroom: "a.png", hallway: "b.png" },
      audioAssets: {
        daylight: { file: "bgm/map01.ogg", title: "Daylight", artist: "a544jh" },
        bigthump: { file: "sfx/bigthump.ogg" },
      },
    })
  })

  it("defaults the three declaration lists, so a project with no assets declares none", () => {
    const [manifest, errors] = parse(withId("bare"))

    expect(errors).toEqual([])
    expect(manifest).toEqual({ id: "bare", title: "Some Title", actors: {}, backgrounds: {}, audioAssets: {} })
  })

  it("reads a declaration key with nothing after it as declaring nothing", () => {
    const [manifest, errors] = parse(withId("empty") + "actors:\nbackgrounds:\naudioAssets:\n")

    expect(errors).toEqual([])
    expect(manifest).toEqual({ id: "empty", title: "Some Title", actors: {}, backgrounds: {}, audioAssets: {} })
  })

  it("ignores keys it does not know, so a manifest from a later format still loads", () => {
    const [manifest, errors] = parse(withId("forward") + "credits: someone\n")

    expect(errors).toEqual([])
    expect(manifest).not.toBeNull()
    expect(manifest).not.toHaveProperty("credits")
  })

  describe("id", () => {
    it("is required", () => {
      const [manifest, errors] = parse(V1 + "title: No Id\n")

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("id")
      expect(errors[0].level).toBe(ErrorLevel.ERROR)
    })

    it.each(["my-story", "a", "story_2", "a".repeat(64)])("accepts %s", (id) => {
      expect(parse(withId(id))[0]?.id).toBe(id)
    })

    it("accepts an all-digit id when it is quoted", () => {
      expect(parse(withId('"2024"'))[0]?.id).toBe("2024")
    })

    it("rejects an unquoted all-digit id, which YAML has already made a number", () => {
      const [manifest, errors] = parse(withId("2024"))

      expect(manifest).toBeNull()
      expect(errors[0].message).toContain("string")
    })

    it.each([
      ["My-Story", "an uppercase letter"],
      ["-leading-dash", "a leading dash"],
      ["_leading_underscore", "a leading underscore"],
      ["has spaces", "a space"],
      ["has.dots", "a dot"],
      ["..", "dot-dot"],
      ["has/slash", "a slash"],
      ["", "the empty string"],
      ["a".repeat(65), "65 characters"],
    ])("rejects %s (%s)", (id) => {
      const [manifest, errors] = parse(withId(`"${id}"`))

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
    })

    it.each(["con", "prn", "aux", "nul", "com1", "com9", "lpt1", "lpt9"])(
      "rejects the Windows reserved name %s",
      (id) => {
        const [manifest, errors] = parse(withId(id))

        expect(manifest).toBeNull()
        expect(errors[0].message).toContain("reserved")
      }
    )

    it("does not reject a name that merely starts with a reserved one", () => {
      expect(parse(withId("console"))[0]?.id).toBe("console")
    })
  })

  describe("title", () => {
    it("is required", () => {
      const [manifest, errors] = parse(V1 + "id: untitled\n")

      expect(manifest).toBeNull()
      expect(errors[0].message).toContain("title")
    })

    it("is rejected when empty, which is the same as absent to a reader", () => {
      expect(parse(V1 + 'id: untitled\ntitle: ""\n')[0]).toBeNull()
    })
  })

  describe("actor ids", () => {
    it("accepts a capitalized id", () => {
      expect(parse(withId("cast") + "actors:\n  A1: {}\n")[1]).toEqual([])
    })

    it.each(["default", "narrator"])("accepts the engine's own lowercase id %s", (key) => {
      expect(parse(withId("cast") + `actors:\n  ${key}:\n    textColor: red\n`)[1]).toEqual([])
    })

    it("rejects any other lowercase id", () => {
      const [manifest, errors] = parse(withId("cast") + "actors:\n  a1:\n    name: Actor\n")

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("capitalized")
    })
  })

  describe("failure reporting", () => {
    it("returns errors rather than throwing when an actor id is empty", () => {
      const [manifest, errors] = parse(withId("cast") + 'actors:\n  "":\n    name: Nobody\n')

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
    })

    it("refuses a stream of more than one document rather than taking the first", () => {
      const [manifest, errors] = parse(withId("first") + "---\n" + withId("second"))

      expect(manifest).toBeNull()
      expect(errors.map((e) => e.message)).toEqual(["A manifest is a single YAML document."])
    })

    it("returns no manifest and an error when the YAML itself does not parse", () => {
      const [manifest, errors] = parse(V1 + "id: broken\ntitle: [unclosed\n")

      expect(manifest).toBeNull()
      expect(errors.length).toBeGreaterThan(0)
      expect(errors[0].level).toBe(ErrorLevel.ERROR)
    })

    it("returns no manifest when the document is not a mapping", () => {
      const [manifest, errors] = parse("- not\n- a\n- manifest\n")

      expect(manifest).toBeNull()
      expect(errors.length).toBeGreaterThan(0)
    })

    it("points an error at the line the offending value is on", () => {
      const [, errors] = parse(V1 + "\nid: fine\ntitle: 1\n")

      expect(errors).toHaveLength(1)
      expect(errors[0].location.startLine).toBe(4)
    })

    it("points an actor-id error at the actor's own line, not at the field below it", () => {
      const [, errors] = parse(withId("cast") + "actors:\n  b2:\n    name: Bee\n")

      expect(errors).toHaveLength(1)
      expect(errors[0].location.startLine).toBe(5)
    })

    it("reports every problem in one pass rather than stopping at the first", () => {
      expect(messages(V1 + "id: Bad Id\ntitle: 3\n")).toHaveLength(2)
    })
  })

  describe("formatVersion", () => {
    it("is required, and says what changed rather than what is missing", () => {
      const [manifest, errors] = parse("id: v0\ntitle: Old Manifest\nbackgrounds: [a.png]\n")

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("formatVersion")
      expect(errors[0].message).toContain("lists")
      expect(errors[0].level).toBe(ErrorLevel.ERROR)
    })

    it("rejects a version this engine does not read", () => {
      const [manifest, errors] = parse("formatVersion: 2\nid: future\ntitle: Later\n")

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("formatVersion")
    })

    it("is reported alone, ahead of the errors an old manifest would otherwise pile up", () => {
      const [, errors] = parse("id: Bad Id\ntitle: 3\naudioAssets: [a.ogg]\n")

      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("formatVersion")
    })

    it("points at the version's own line when there is one", () => {
      const [, errors] = parse("id: future\ntitle: Later\nformatVersion: 2\n")

      expect(errors[0].location.startLine).toBe(3)
    })
  })

  describe("audio assets", () => {
    it("reads a bare string as the file, so an unattributed sound effect declares one line", () => {
      const [manifest, errors] = parse(withId("sfx") + "audioAssets:\n  bigthump: sfx/bigthump.ogg\n")

      expect(errors).toEqual([])
      expect(manifest?.audioAssets).toEqual({ bigthump: { file: "sfx/bigthump.ogg" } })
    })

    it("carries the metadata the pause menu shows", () => {
      const [manifest] = parse(
        withId("bgm") + "audioAssets:\n  daylight:\n    file: bgm/d.ogg\n    title: Daylight\n    artist: a544jh\n"
      )

      expect(manifest?.audioAssets.daylight).toEqual({ file: "bgm/d.ogg", title: "Daylight", artist: "a544jh" })
    })

    it("requires a file", () => {
      const [manifest, errors] = parse(withId("bgm") + "audioAssets:\n  daylight:\n    title: Daylight\n")

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("audioAssets.daylight.file")
    })

    it("rejects an unknown key inside an entry", () => {
      const [manifest, errors] = parse(
        withId("bgm") + "audioAssets:\n  daylight:\n    file: bgm/d.ogg\n    artistt: a544jh\n"
      )

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("artistt")
    })

    it("rejects the reserved id stop, which is how a script stops the music", () => {
      const [manifest, errors] = parse(withId("bgm") + "audioAssets:\n  stop: bgm/d.ogg\n")

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("stop")
    })

    it.each(["Daylight", "day light", "day.light", "曲", "a-b_c"])("accepts the id %s", (id) => {
      expect(parse(withId("bgm") + `audioAssets:\n  "${id}": bgm/d.ogg\n`)[1]).toEqual([])
    })
  })

  describe("backgrounds", () => {
    it("keys a file under an id, the way audio assets are keyed", () => {
      const [manifest, errors] = parse(withId("bgs") + "backgrounds:\n  classroom: a.png\n  hallway: b.png\n")

      expect(errors).toEqual([])
      expect(manifest?.backgrounds).toEqual({ classroom: "a.png", hallway: "b.png" })
    })

    it("rejects an id starting with #, which the renderer reads as a colour", () => {
      const [manifest, errors] = parse(withId("bgs") + 'backgrounds:\n  "#000000": a.png\n')

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("#")
    })
  })

  describe("an actor's sprites", () => {
    it("declares a name for each image, so the script never names a file", () => {
      const [manifest, errors] = parse(
        withId("cast") + "actors:\n  A1:\n    sprites:\n      happy: a1_happy.png\n      sad: a1_sad.png\n"
      )

      expect(errors).toEqual([])
      expect(manifest?.actors.A1.sprites).toEqual({ happy: "a1_happy.png", sad: "a1_sad.png" })
    })

    it("rejects the v0 list of filenames", () => {
      const [manifest, errors] = parse(withId("cast") + "actors:\n  A1:\n    sprites: [idle.png]\n")

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
    })

    it("reads an actor whose sprites map is empty as one that declares none", () => {
      const [manifest, errors] = parse(withId("cast") + "actors:\n  A1:\n    sprites:\n")

      expect(errors).toEqual([])
      expect(manifest?.actors.A1.sprites).toBeUndefined()
    })

    it("rejects an unknown key inside an actor, rather than stripping it", () => {
      const [manifest, errors] = parse(withId("cast") + "actors:\n  A1:\n    sprits:\n      happy: a.png\n")

      expect(manifest).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toContain("sprits")
    })
  })

  describe("the demo manifest", () => {
    it("parses with no errors", () => {
      const [manifest, errors] = parse(demoManifestYaml)

      expect(errors).toEqual([])
      expect(manifest).not.toBeNull()
    })

    it("declares the demo's identity, cast and assets", () => {
      const [manifest] = parse(demoManifestYaml)

      expect(manifest?.id).toBe("webvn-demo")
      expect(manifest?.title).toBe("WebVn Demo")
      expect(Object.keys(manifest?.actors ?? {}).sort()).toEqual(["A1", "A2", "Rando", "narrator"])
      expect(manifest?.backgrounds).toEqual({ a: "a.png", b: "b.png" })
      expect(manifest?.audioAssets).toEqual({
        map01: { file: "bgm/map01.ogg" },
        daylight: { file: "bgm/dayl_preview.ogg", title: "Daylight - 8bit remix", artist: "a544jh" },
        bigthump: { file: "sfx/bigthump.ogg" },
      })
      expect(manifest?.actors.A1.sprites).toEqual({ idle: "idle.png", "2": "2.png" })
    })
  })

  describe("an id YAML reads as something other than a string", () => {
    const TEXT = withId("scalars") + "backgrounds:\n  true: true.png\nactors:\n  A1:\n    sprites:\n      3: 3.png\n"

    it("is declared under the key JavaScript made of it", () => {
      const [manifest, errors] = parse(TEXT)

      expect(errors).toEqual([])
      expect(manifest?.backgrounds).toEqual({ true: "true.png" })
      expect(manifest?.actors.A1.sprites).toEqual({ "3": "3.png" })
    })

    it("is located on its own line", () => {
      const lines = declarationLocations(TEXT, [
        ["backgrounds", "true"],
        ["actors", "A1", "sprites", "3"],
      ]).map((location) => location.startLine)

      expect(lines).toEqual([5, 9])
    })

    it("has a schema error pointed at its own line", () => {
      const [, errors] = parse(TEXT.replace("3: 3.png", "3: [3.png]"))

      expect(errors).toHaveLength(1)
      expect(errors[0].location.startLine).toBe(9)
    })
  })
})
