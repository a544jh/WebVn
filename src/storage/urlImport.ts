import { isServedFile, MANIFEST_FILE, publishedFiles, publishedFolderAt, SCRIPT_FILE } from "../publishedFolder"
import { parseManifest } from "../yamlParser/parseManifest"
import {
  ArchiveEntry,
  ArchiveRefusal,
  importProject,
  ImportResult,
  isPlainRelativePath,
  MAX_ENTRIES,
  MAX_UNPACKED_BYTES,
  parserClause,
  refuse,
} from "./archive"
import { availableBytes, sizeLabel } from "./persistence"

// Import from URL: turns a published folder's address into the listing `importProject` takes, so the lock,
// the saves and the manifest-last commit stay written once.

const STALL_MS = 30_000

const WHAT_IT_HOLDS = "A published story holds a manifest, a script and the assets they name."

// A host without CORS headers and a host that is not there both fail as the same `TypeError`; `answers` tells
// them apart afterwards.
const UNREACHABLE = refuse("it could not be reached", "Check the address, and that the site is up.")

// A response without CORS headers hides even a 404, so this can only say that the address may be wrong.
const WITHOUT_CORS = refuse(
  "it does not allow its files to be used by other sites",
  "It answered without CORS headers, so there is no telling whether a manifest.yaml is at that address either - check it. If it is right, the site has to send an Access-Control-Allow-Origin header before a story on it can be imported."
)

const NO_MANIFEST = refuse(
  "there is no manifest.yaml at that address",
  "Import from URL takes the address of a published WebVn story - the page that plays it."
)

const missing = (path: string, answeredWithPage: boolean): ArchiveRefusal =>
  refuse(
    `${path} is missing there`,
    answeredWithPage
      ? "The site answered with a web page instead of that file."
      : "The story declares that file, but the site does not have it."
  )

const stalled = (path: string): ArchiveRefusal =>
  refuse(`${path} stopped arriving`, "The site may be busy - try again later.")

// Thrown from a file's `writeTo`, so the back half aborts its stream and releases the lock on the way out.
class Refused extends Error {
  constructor(readonly refusal: ArchiveRefusal) {
    super(refusal.problem)
  }
}

export interface Allowance {
  used: number
  readonly limit: number
}

export class PassedAllowance extends Error {}

export const metered = (allowance: Allowance, arrived: () => void): TransformStream<Uint8Array, Uint8Array> =>
  new TransformStream({
    transform(chunk, controller) {
      arrived()
      allowance.used += chunk.byteLength
      if (allowance.used > allowance.limit) throw new PassedAllowance()
      controller.enqueue(chunk)
    },
  })

// Aborts a request that has delivered nothing for a whole interval. `AbortSignal.timeout` would also kill a
// large file that is merely slow.
export class Watchdog {
  private readonly controller = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined
  public stalled = false

  constructor(private readonly ms: number) {
    this.fed()
  }

  public get signal(): AbortSignal {
    return this.controller.signal
  }

  public fed(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.stalled = true
      this.controller.abort()
    }, this.ms)
  }

  public stop(): void {
    clearTimeout(this.timer)
  }
}

const addressOf = (path: string, folder: string): string =>
  new URL(path.split("/").map(encodeURIComponent).join("/"), folder).href

type Fetched =
  | { readonly kind: "text"; readonly text: string; readonly url: string }
  | { readonly kind: "unreachable" }
  | { readonly kind: "missing" }
  | { readonly kind: "stalled" }
  | { readonly kind: "over" }

const fetchText = async (address: string, allowance: Allowance): Promise<Fetched> => {
  const watchdog = new Watchdog(STALL_MS)
  try {
    const response = await fetch(address, { signal: watchdog.signal }).catch(() => null)
    if (response === null) return { kind: watchdog.stalled ? "stalled" : "unreachable" }
    if (!isServedFile(response)) return { kind: "missing" }
    watchdog.fed()
    const body = response.body ?? new Blob([]).stream()
    const text = await new Response(body.pipeThrough(metered(allowance, () => watchdog.fed()))).text().catch(() => null)
    if (text === null) return { kind: allowance.used > allowance.limit ? "over" : "stalled" }
    return { kind: "text", text, url: response.url === "" ? address : response.url }
  } finally {
    watchdog.stop()
  }
}

// A `no-cors` request resolves, opaque, whenever the host answered at all.
const answers = async (address: string): Promise<boolean> => {
  const watchdog = new Watchdog(STALL_MS)
  try {
    return await fetch(address, { mode: "no-cors", signal: watchdog.signal }).then(
      () => true,
      () => false
    )
  } finally {
    watchdog.stop()
  }
}

const textEntry = (path: string, text: string): ArchiveEntry => {
  const blob = new Blob([text])
  return { path, size: 0, writeTo: (destination) => blob.stream().pipeTo(destination) }
}

const fileEntry = (path: string, folder: string, allowance: Allowance, over: () => ArchiveRefusal): ArchiveEntry => ({
  path,
  size: 0,
  writeTo: async (destination) => {
    const watchdog = new Watchdog(STALL_MS)
    try {
      const response = await fetch(addressOf(path, folder), { signal: watchdog.signal }).catch(() => null)
      if (response === null) throw new Refused(stalled(path))
      if (!isServedFile(response)) throw new Refused(missing(path, response.ok))
      watchdog.fed()
      const body = response.body ?? new Blob([]).stream()
      await body.pipeThrough(metered(allowance, () => watchdog.fed())).pipeTo(destination)
    } catch (e) {
      if (e instanceof Refused) throw e
      if (e instanceof PassedAllowance) throw new Refused(over())
      // Anything else is this browser's failure, such as a full quota, and not the site's.
      if (watchdog.stalled || e instanceof TypeError) throw new Refused(stalled(path))
      throw e
    } finally {
      watchdog.stop()
    }
  },
})

export const importFromUrl = async (typed: string): Promise<ImportResult> => {
  const address = publishedFolderAt(typed)
  if (address.kind === "refused") {
    return refuse("that is not the address of a published folder", address.problem)
  }

  const available = await availableBytes()
  const byRoom = available !== null && available < MAX_UNPACKED_BYTES
  const allowance: Allowance = { used: 0, limit: byRoom ? (available as number) : MAX_UNPACKED_BYTES }
  const over = (): ArchiveRefusal =>
    byRoom
      ? refuse(
          `it passed ${sizeLabel(allowance.limit)}, which is all the room there is`,
          "Free some space, or delete a project you have finished with, and try again."
        )
      : refuse(`it passed ${sizeLabel(allowance.limit)}, which is the limit`, WHAT_IT_HOLDS)

  const manifestAddress = new URL(MANIFEST_FILE, address.url).href
  const manifestFile = await fetchText(manifestAddress, allowance)
  if (manifestFile.kind === "unreachable") return (await answers(manifestAddress)) ? WITHOUT_CORS : UNREACHABLE
  if (manifestFile.kind === "stalled") return stalled(MANIFEST_FILE)
  if (manifestFile.kind === "over") return over()
  if (manifestFile.kind === "missing") return NO_MANIFEST
  const folder = manifestFile.url

  const [manifest, errors] = parseManifest(manifestFile.text)
  if (manifest === null) return refuse("its manifest.yaml does not parse", parserClause(errors))

  const scriptFile = await fetchText(addressOf(SCRIPT_FILE, folder), allowance)
  if (scriptFile.kind === "missing") {
    return refuse("it has no script.yaml", "A published story holds its script beside its manifest.")
  }
  if (scriptFile.kind === "over") return over()
  if (scriptFile.kind !== "text") return stalled(SCRIPT_FILE)

  const files = publishedFiles(manifest)
  if (files.length > MAX_ENTRIES) {
    return refuse(
      `it declares ${files.length.toLocaleString("en")} files, and the limit is ${MAX_ENTRIES.toLocaleString("en")}`,
      WHAT_IT_HOLDS
    )
  }
  const escaping = files.find((path) => !isPlainRelativePath(path))
  if (escaping !== undefined) {
    return refuse(
      `it declares a file outside its folder: "${escaping}"`,
      "Every file a published story declares has to sit inside its folder."
    )
  }

  const entries = files.map((path) =>
    path === MANIFEST_FILE
      ? textEntry(path, manifestFile.text)
      : path === SCRIPT_FILE
      ? textEntry(path, scriptFile.text)
      : fileEntry(path, folder, allowance, over)
  )

  try {
    return await importProject(entries, { refuseTaken: true })
  } catch (e) {
    if (e instanceof Refused) return e.refusal
    throw e
  }
}
