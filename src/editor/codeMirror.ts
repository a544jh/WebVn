import * as CodeMirrorNamespace from "codemirror"

// Import this rather than the package. `codemirror` is a CommonJS module whose export is the callable
// itself: webpack's `import * as` returns that callable, while vite and esbuild put it on `default`.
type CodeMirrorModule = typeof CodeMirrorNamespace

export const codeMirror: CodeMirrorModule =
  (CodeMirrorNamespace as CodeMirrorModule & { default?: CodeMirrorModule }).default ?? CodeMirrorNamespace
