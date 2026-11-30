/**
 * Serializes the node types `generateLargeDocument` emits to the HTML the
 * editor parses on paste. Test-only: the desktop export exposes no editor
 * handle, so the `electron` specs load large documents by pasting them.
 */
import type { JSONContent } from "@tiptap/core";

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inline(node: JSONContent): string {
  return (node.content ?? [])
    .map((child) => (child.type === "text" ? escapeHtml(child.text ?? "") : ""))
    .join("");
}

function block(node: JSONContent): string {
  const children = () => (node.content ?? []).map(block).join("");
  switch (node.type) {
    case "heading":
      return `<h${node.attrs?.level ?? 1}>${inline(node)}</h${node.attrs?.level ?? 1}>`;
    case "paragraph":
      return `<p>${inline(node)}</p>`;
    case "blockquote":
      return `<blockquote>${children()}</blockquote>`;
    case "bulletList":
      return `<ul>${children()}</ul>`;
    case "orderedList":
      return `<ol>${children()}</ol>`;
    case "listItem":
      return `<li>${children()}</li>`;
    case "taskList":
      return `<ul data-type="taskList">${children()}</ul>`;
    case "taskItem":
      return `<li data-type="taskItem" data-checked="${node.attrs?.checked === true}">${children()}</li>`;
    case "codeBlock":
      return `<pre><code>${inline(node)}</code></pre>`;
    default:
      throw new Error(`doc-html: unsupported node ${node.type}`);
  }
}

export function docToHtml(nodes: readonly JSONContent[]): string {
  return nodes.map(block).join("");
}
