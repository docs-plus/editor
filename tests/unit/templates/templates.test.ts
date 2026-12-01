/**
 * TM1: templates (onboarding design §3, §5.4 "Unit: templates"):
 * variables in title and body but not in code, unknown `{{x}}` kept,
 * locale formats, heading ids stripped, the four starters, the recent list.
 */
import { beforeEach, describe, expect, test } from "bun:test";

import type { JSONContent } from "@tiptap/core";

import { withTitle } from "@/components/desktop/templates";
import { proseMirrorFromJSON } from "@/lib/headless/headless-schema";
import {
  MAX_RECENT_TEMPLATES,
  pickSelected,
  readRecentTemplates,
  rememberTemplateUse,
  starterKey,
} from "@/lib/templates/recent";
import { STARTERS, starterById } from "@/lib/templates/starters";
import {
  fillText,
  instantiateTemplate,
  titleOf,
  variableValues,
} from "@/lib/templates/variables";

const NOW = new Date(2026, 10, 16, 14, 5);

function texts(node: JSONContent): string[] {
  const out: string[] = [];
  const walk = (n: JSONContent) => {
    if (n.type === "text" && n.text) out.push(n.text);
    for (const child of n.content ?? []) walk(child);
  };
  walk(node);
  return out;
}

describe("variables (§3.7)", () => {
  test("exactly three, filled for now in the given locale", () => {
    const values = variableValues(NOW, "en-GB");
    expect(values).toEqual({
      date: "16 November 2026",
      "date:iso": "2026-11-16",
      time: "14:05",
    });
    expect(fillText("{{date}} · {{date:iso}} · {{time}}", values)).toBe(
      "16 November 2026 · 2026-11-16 · 14:05",
    );
    // Any other {{…}} stays as typed; no format strings.
    expect(fillText("{{title}} {{date:YYYY}} {{ date }}", values)).toBe(
      "{{title}} {{date:YYYY}} {{ date }}",
    );
  });

  test("title and body are filled; code blocks and inline code are not", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1, id: "a", "data-toc-id": "a" },
          content: [{ type: "text", text: "Notes, {{date:iso}}" }],
        },
        {
          type: "heading",
          attrs: { level: 2, id: "b", "data-toc-id": "b" },
          content: [{ type: "text", text: "At {{time}}" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Today is {{date:iso}} and " },
            {
              type: "text",
              text: "{{date}}",
              marks: [{ type: "inlineCode" }],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "plaintext" },
          content: [{ type: "text", text: "{{date}}" }],
        },
      ],
    };
    const made = instantiateTemplate(doc, NOW, "en-GB");
    expect(texts(made)).toEqual([
      "Notes, 2026-11-16",
      "At 14:05",
      "Today is 2026-11-16 and ",
      "{{date}}",
      "{{date}}",
    ]);
    expect(titleOf(made)).toBe("Notes, 2026-11-16");
  });

  test("heading ids are stripped so the new document gets its own", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1, id: "x", "data-toc-id": "x" },
          content: [{ type: "text", text: "T" }],
        },
      ],
    };
    const attrs = instantiateTemplate(doc, NOW).content?.[0].attrs;
    expect(attrs).toEqual({ level: 1 });
    // The template itself is untouched.
    expect(doc.content?.[0].attrs?.id).toBe("x");
  });
});

describe("starters (§3.3)", () => {
  test("four, each schema-valid, with the titles of §3.3", () => {
    expect(STARTERS.map((s) => s.name)).toEqual([
      "Meeting notes",
      "Project plan",
      "Journal entry",
      "Weekly plan",
    ]);
    expect(STARTERS.map((s) => titleOf(s.build()))).toEqual([
      "Meeting notes, {{date}}",
      "Project plan",
      "{{date:iso}}",
      "Week of {{date}}",
    ]);
    for (const starter of STARTERS) {
      expect(() => proseMirrorFromJSON(starter.build())).not.toThrow();
      expect(() =>
        proseMirrorFromJSON(instantiateTemplate(starter.build(), NOW)),
      ).not.toThrow();
    }
    expect(starterById("journal")?.name).toBe("Journal entry");
  });

  test("a journal entry's title sorts by date", () => {
    const journal = starterById("journal")?.build() as JSONContent;
    expect(titleOf(instantiateTemplate(journal, NOW))).toBe("2026-11-16");
  });

  test("Save as Template names the template by its title", () => {
    const meeting = starterById("meeting-notes")?.build() as JSONContent;
    const named = withTitle(meeting, "Client call");
    expect(titleOf(named)).toBe("Client call");
    expect(named.content?.length).toBe(meeting.content?.length);
    expect(() => proseMirrorFromJSON(named)).not.toThrow();
  });
});

describe("recently used templates (§3.5 step 7)", () => {
  beforeEach(() => localStorage.clear());

  test("newest first, deduplicated, at most five, in tinydocy-ui", () => {
    const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
    for (const id of ids) rememberTemplateUse(id);
    rememberTemplateUse(starterKey("journal"));
    rememberTemplateUse(ids[5]);
    const recent = readRecentTemplates();
    expect(recent).toHaveLength(MAX_RECENT_TEMPLATES);
    expect(recent[0]).toBe(ids[5]);
    expect(recent[1]).toBe("starter:journal");
    expect(localStorage.getItem("tinydocy-ui")).toContain("recentTemplates");
    // Junk keys are never stored.
    rememberTemplateUse("../etc");
    expect(readRecentTemplates()).toEqual(recent);
  });
});

describe("the picker's selection (TM1 review)", () => {
  const rows = ["a", "b", "c", "starter:journal"].map((key) => ({ key }));

  test("the newest recent template that is shown, not the first in the list", () => {
    expect(pickSelected(rows, ["c", "a"], null)?.key).toBe("c");
    expect(pickSelected(rows, ["gone", "starter:journal"], null)?.key).toBe(
      "starter:journal",
    );
  });

  test("the row moved to wins; with no recent, the first row", () => {
    expect(pickSelected(rows, ["c"], "b")?.key).toBe("b");
    expect(pickSelected(rows, [], null)?.key).toBe("a");
    expect(pickSelected([], ["c"], null)).toBeNull();
  });
});
