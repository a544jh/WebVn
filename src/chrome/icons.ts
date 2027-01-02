import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Globe,
  IconNode,
  Link,
  ListPlus,
  Maximize,
  Plus,
  Replace,
  Trash2,
  Upload,
} from "lucide"

const SVG_NS = "http://www.w3.org/2000/svg"

// Each icon is imported by name so that only these reach the bundle. `download` is for import and
// `upload` for export: the arrow follows the project into or out of the library.
const ICONS = {
  "chevron-left": ChevronLeft,
  "chevron-down": ChevronDown,
  "chevron-right": ChevronRight,
  plus: Plus,
  "trash-2": Trash2,
  download: Download,
  upload: Upload,
  maximize: Maximize,
  link: Link,
  eye: Eye,
  replace: Replace,
  "list-plus": ListPlus,
  globe: Globe,
} satisfies Record<string, IconNode>

export type IconName = keyof typeof ICONS

const built = new Map<IconName, SVGElement>()

export const icon = (name: IconName, size = 16): SVGElement => {
  let template = built.get(name)
  if (template === undefined) {
    template = draw(name)
    built.set(name, template)
  }
  const element = template.cloneNode(true) as SVGElement
  element.setAttribute("width", String(size))
  element.setAttribute("height", String(size))
  return element
}

const draw = (name: IconName): SVGElement => {
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", "1.75")
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("aria-hidden", "true")
  svg.classList.add("vn-icon")
  for (const [tag, attributes] of ICONS[name]) {
    const child = document.createElementNS(SVG_NS, tag)
    for (const [attribute, value] of Object.entries(attributes)) {
      child.setAttribute(attribute, String(value))
    }
    svg.appendChild(child)
  }
  return svg
}
