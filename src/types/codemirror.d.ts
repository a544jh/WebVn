import "codemirror"

// codemirror.js defines these on `Doc.prototype`, but @types/codemirror declares them on `Editor` only. The
// script buffer's gutter is marked while its Doc is detached, so they are needed on Doc.
declare module "codemirror" {
  interface Doc {
    setGutterMarker(line: any, gutterID: string, value: HTMLElement | null): CodeMirror.LineHandle // eslint-disable-line @typescript-eslint/no-explicit-any
    clearGutter(gutterID: string): void
  }
}
