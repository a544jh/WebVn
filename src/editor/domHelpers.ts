// The two panels' element builders, identical in signature and shape, shared rather than copied:
// the asset panel and the label panel both draw their rows from a tag and a class name. A third
// copy would want a home here too; `StageDialog`'s own `element` is a differently-shaped helper
// (class name only, no tag) and stays its own.

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const elem = document.createElement(tag)
  if (className !== "") elem.classList.add(className)
  return elem
}

export function text<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  content: string
): HTMLElementTagNameMap[K] {
  const elem = element(tag, className)
  elem.textContent = content
  return elem
}
