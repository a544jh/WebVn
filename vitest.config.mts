import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { AddressInfo } from "node:net"
import { extname, join, normalize, sep } from "node:path"
import { playwright } from "@vitest/browser-playwright"
import { defineConfig } from "vitest/config"
import type { BrowserCommand } from "vitest/node"

// Chrome for Testing defaults to X11, so a headful launch on Wayland needs its backend named.
const chromiumArgs = process.env.WAYLAND_DISPLAY ? ["--ozone-platform=wayland"] : []

// A factory, not a constant: vitest writes a name back onto the instance object, so two projects sharing one
// collide when both run at once.
const browserConfig = () => ({
  enabled: true,
  provider: playwright({ launchOptions: { args: chromiumArgs } }),
  headless: true,
  viewport: { width: 1920, height: 1080 },
  instances: [{ browser: "chromium" as const }],
})

// Serves test/fixtures/published/ without CORS headers, which vite's own server always sends. Bound to and
// addressed as 127.0.0.1, because `localhost` resolves to ::1 on some machines.
const CONTENT_TYPES: Record<string, string> = {
  ".yaml": "text/yaml",
  ".png": "image/png",
  ".ogg": "audio/ogg",
  ".html": "text/html",
}

let withoutCors: Promise<string> | null = null

const serveWithoutCors: BrowserCommand<[]> = ({ project }) => {
  withoutCors ??= new Promise((resolveAddress, reject) => {
    const root = join(project.config.root, "test/fixtures/published")
    const server = createServer((request, response) => {
      const file = join(root, normalize(decodeURIComponent(new URL(request.url ?? "/", "http://any").pathname)))
      if (!file.startsWith(root + sep)) {
        response.writeHead(404).end()
        return
      }
      readFile(file).then(
        (body) =>
          response
            .writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" })
            .end(body),
        () => response.writeHead(404).end()
      )
    })
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.unref()
      resolveAddress(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
    })
  })
  return withoutCors
}

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          environment: "node",
          include: ["test/unit/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "browser",
          include: ["test/browser/**/*.test.ts"],
          browser: { ...browserConfig(), commands: { serveWithoutCors } },
        },
      },
      {
        test: {
          name: "demo",
          include: ["test/demo/**/*.test.ts"],
          browser: browserConfig(),
        },
      },
    ],
  },
})
