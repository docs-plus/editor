import { describe, expect, it } from "bun:test";

import {
  isHeadingFilterKey,
  isHeadingFilterTarget,
} from "@/components/tiptap-ui/heading-filter/heading-filter-key";

const key = (init: Partial<KeyboardEventInit>) => ({
  key: "",
  code: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...init,
});

describe("isHeadingFilterKey (UX spec §4.6)", () => {
  it("matches the F key by layout letter or, off Latin layouts, by code", () => {
    const mod = { shiftKey: true };
    expect(
      isHeadingFilterKey(
        key({ key: "F", code: "KeyF", metaKey: true, ...mod }),
      ),
    ).toBe(true);
    expect(
      isHeadingFilterKey(
        key({ key: "F", code: "KeyF", ctrlKey: true, ...mod }),
      ),
    ).toBe(true);
    // Persian and Arabic put "ب" on the F key; Russian "А".
    for (const letter of ["ب", "А"]) {
      expect(
        isHeadingFilterKey(
          key({ key: letter, code: "KeyF", ctrlKey: true, ...mod }),
        ),
      ).toBe(true);
    }
    // Dvorak: F sits on the physical Y key, and KeyF types U.
    expect(
      isHeadingFilterKey(
        key({ key: "F", code: "KeyY", metaKey: true, ...mod }),
      ),
    ).toBe(true);
    expect(
      isHeadingFilterKey(
        key({ key: "U", code: "KeyF", metaKey: true, ...mod }),
      ),
    ).toBe(false);
  });

  it("needs Mod and Shift, and no Alt", () => {
    expect(
      isHeadingFilterKey(key({ key: "f", code: "KeyF", metaKey: true })),
    ).toBe(false);
    expect(
      isHeadingFilterKey(key({ key: "F", code: "KeyF", shiftKey: true })),
    ).toBe(false);
    expect(
      isHeadingFilterKey(
        key({
          key: "Ï",
          code: "KeyF",
          metaKey: true,
          shiftKey: true,
          altKey: true,
        }),
      ),
    ).toBe(false);
  });
});

describe("isHeadingFilterTarget", () => {
  const html = (markup: string, selector: string) => {
    document.body.innerHTML = markup;
    return document.querySelector(selector);
  };

  it("is the filter's in the editor and on the page, read-only included", () => {
    expect(isHeadingFilterTarget(null)).toBe(true);
    expect(isHeadingFilterTarget(document.body)).toBe(true);
    expect(
      isHeadingFilterTarget(
        html(
          '<div class="ProseMirror" contenteditable="true"><p>x</p></div>',
          "p",
        ),
      ),
    ).toBe(true);
    expect(
      isHeadingFilterTarget(
        html(
          '<div class="ProseMirror" contenteditable="false"><p>x</p></div>',
          "p",
        ),
      ),
    ).toBe(true);
  });

  it("leaves fields, other editable areas and dialogs their keys", () => {
    expect(
      isHeadingFilterTarget(html('<input aria-label="Filter term">', "input")),
    ).toBe(false);
    expect(
      isHeadingFilterTarget(
        html(
          '<div class="ProseMirror"><textarea></textarea></div>',
          "textarea",
        ),
      ),
    ).toBe(false);
    expect(
      isHeadingFilterTarget(
        html('<div role="dialog"><button>x</button></div>', "button"),
      ),
    ).toBe(false);
    expect(
      isHeadingFilterTarget(
        html('<div contenteditable="true"><span>x</span></div>', "span"),
      ),
    ).toBe(false);
  });
});
