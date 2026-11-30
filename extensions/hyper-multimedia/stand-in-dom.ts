/**
 * DOM helpers for the desktop stand-in views that replace a media node's
 * own view: the X link card (`x-link-card.ts`) and the remote media
 * placeholder (`remote-media-gate.ts`). Plain DOM, so they cost the web
 * build nothing: only desktop branches reach them.
 */
import type { Node as PMNode } from "@tiptap/pm/model";

/** The kit's float and alignment attributes, as its own views apply them. */
const LAYOUT_ATTRS = [
  "display",
  "float",
  "clear",
  "margin",
  "justifyContent",
] as const;

/**
 * Applies the kit's layout attributes, so the stand-in sits where the kit's
 * own view would. `widthAttr` names the attribute that holds the width in
 * pixels.
 */
export function applyMediaLayout(
  dom: HTMLElement,
  attrs: PMNode["attrs"],
  widthAttr: "width" | "maxwidth",
): void {
  for (const name of LAYOUT_ATTRS) {
    const value = attrs[name];
    dom.style.setProperty(
      name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
      value == null ? null : String(value),
    );
  }
  const width = Number(attrs[widthAttr]);
  dom.style.width = Number.isFinite(width) && width > 0 ? `${width}px` : "";
}

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** A lucide icon from its path data, sized like the text beside it. */
export function lucideIcon(paths: readonly string[], size = 14): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [name, value] of Object.entries({
    viewBox: "0 0 24 24",
    width: String(size),
    height: String(size),
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  })) {
    svg.setAttribute(name, value);
  }
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}
