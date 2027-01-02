import { Base64 } from "js-base64"
import { splitDocuments } from "./yamlParser/yamlDocument"

// The `?vn=` payload of player.html: a gzipped two-document YAML stream, manifest first and then script.

export async function encodeText(text: string): Promise<string> {
  const stringStream = new Response(new TextEncoder().encode(text)).body
  if (stringStream === null) {
    throw new Error("Could not read the text to encode.")
  }
  const compressedStream = stringStream.pipeThrough(new CompressionStream("gzip"))
  const ab = await new Response(compressedStream).arrayBuffer()
  return Base64.fromUint8Array(new Uint8Array(ab), true)
}

export async function decodeText(encoded: string): Promise<string> {
  // js-base64 allocates a plain ArrayBuffer; only its declared type is too wide for BodyInit.
  const bytes = Base64.toUint8Array(encoded) as Uint8Array<ArrayBuffer>
  const bufferStream = new Response(bytes).body
  if (bufferStream === null) {
    throw new Error("Could not read the encoded text.")
  }
  const decompressedStream = bufferStream.pipeThrough(new DecompressionStream("gzip"))
  return new Response(decompressedStream).text()
}

// The raw manifest text, because a round trip through the parser would drop the author's comments.
export function joinPayload(manifestText: string, script: string): string {
  const separator = manifestText.endsWith("\n") ? "" : "\n"
  return `${manifestText}${separator}---\n${script}`
}

export async function encodePayload(manifestText: string, script: string): Promise<string> {
  return encodeText(joinPayload(manifestText, script))
}

// A lone script is refused rather than given a default manifest, because every such story would then share
// one save key (ADR 0003).
export async function decodePayload(encoded: string): Promise<[string, string]> {
  const documents = splitDocuments(await decodeText(encoded))
  if (documents.length !== 2) {
    throw new Error(
      `A shared link carries a manifest and a script, in that order. This one carries ${documents.length}.`
    )
  }
  return [documents[0], documents[1]]
}

export function playerUrl(encoded: string, base: string): string {
  const url = new URL("player.html", base)
  url.searchParams.set("vn", encoded)
  return url.href
}
