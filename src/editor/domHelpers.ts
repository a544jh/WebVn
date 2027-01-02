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
