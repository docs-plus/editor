/**
 * `isolateText` (#468): each run of interface text becomes one `<bdi>`,
 * so an English label keeps its trailing "…" in a right-to-left menu;
 * icons, shortcuts and other components stay outside it.
 */
import { describe, expect, it } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { isolateText } from "@/components/ui/isolate-text";

const render = (children: React.ReactNode) =>
  renderToStaticMarkup(<div>{isolateText(children)}</div>);

function Shortcut() {
  return <kbd data-slot="shortcut">⌘P</kbd>;
}

describe("isolateText", () => {
  it("isolates a plain label", () => {
    expect(render("Page…")).toBe("<div><bdi>Page…</bdi></div>");
  });

  it("keeps a run of text and inline elements in one isolate, through fragments", () => {
    expect(
      render(
        <>
          {"Move “"}
          <bdi dir="auto">Notes</bdi>
          {"” to "}
          <strong>Archive</strong>
          {3}
        </>,
      ),
    ).toBe(
      '<div><bdi>Move “<bdi dir="auto">Notes</bdi>” to <strong>Archive</strong>3</bdi></div>',
    );
  });

  it("leaves icons, components and layout spans outside the isolate", () => {
    expect(
      render([
        <svg key="icon" />,
        "Print…",
        <Shortcut key="keys" />,
        <span key="reason">Not available.</span>,
      ]),
    ).toBe(
      '<div><svg></svg><bdi>Print…</bdi><kbd data-slot="shortcut">⌘P</kbd><span>Not available.</span></div>',
    );
  });

  it("adds no second isolate around a caller's own", () => {
    expect(render([<svg key="icon" />, <bdi key="label">Page…</bdi>])).toBe(
      "<div><svg></svg><bdi>Page…</bdi></div>",
    );
  });

  it("adds nothing when there is no text", () => {
    expect(render(<svg />)).toBe("<div><svg></svg></div>");
    expect(render(null)).toBe("<div></div>");
  });
});
