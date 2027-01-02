import { Navigation } from "../../src/projectUrl"

// A stand-in address bar: the browser suites run in a page whose real URL belongs to vitest.
export interface FakeNavigation extends Navigation {
  readonly pushed: (string | null)[]
  // Back or forward: sets the URL before telling the shell, as a real popstate does.
  readonly go: (directory: string | null) => void
}

export const fakeNavigation = (initial: string | null = null): FakeNavigation => {
  let current = initial
  let handler: (() => void) | null = null
  const pushed: (string | null)[] = []

  return {
    current: () => current,
    push: (directory) => {
      current = directory
      pushed.push(directory)
    },
    replace: (directory) => {
      current = directory
    },
    onNavigate: (h) => {
      handler = h
    },
    pushed,
    go: (directory) => {
      current = directory
      handler?.()
    },
  }
}
