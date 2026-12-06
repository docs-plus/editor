/**
 * A small showcase for the writer's tests (and, until the real content
 * lands, the seed command's stub): three documents with cross-document
 * links, a heading link, a smart chip, a table, a Mermaid block, a task
 * list, an image and comment threads with replies.
 */
import type { JSONContent } from "@tiptap/core";

import { type Showcase, showcaseHref } from "@/lib/showcase/types";

/** Heading ids are UUID-shaped and stable, as the content's are. */
export const HEADING = {
  planTitle: "0b6f0a52-1d1e-4c3a-9a40-6a1f6f1e0001",
  planScope: "0b6f0a52-1d1e-4c3a-9a40-6a1f6f1e0002",
  notesTitle: "0b6f0a52-1d1e-4c3a-9a40-6a1f6f1e0003",
  notesDecisions: "0b6f0a52-1d1e-4c3a-9a40-6a1f6f1e0004",
  budgetTitle: "0b6f0a52-1d1e-4c3a-9a40-6a1f6f1e0005",
} as const;

const heading = (level: number, id: string, text: string): JSONContent => ({
  type: "heading",
  attrs: { level, id, "data-toc-id": id },
  content: [{ type: "text", text }],
});

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});

const text = (value: string, marks?: JSONContent["marks"]): JSONContent =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };

const link = (value: string, href: string): JSONContent =>
  text(value, [{ type: "hyperlink", attrs: { href } }]);

const cell = (
  type: "tableHeader" | "tableCell",
  value: string,
): JSONContent => ({
  type,
  content: [paragraph(text(value))],
});

const row = (type: "tableHeader" | "tableCell", ...values: string[]) => ({
  type: "tableRow",
  content: values.map((value) => cell(type, value)),
});

export function fixtureShowcase(): Showcase {
  return {
    premise: "A three-person team plans the launch of a small reading app.",
    people: [
      { id: "maya", name: "Maya Okafor", color: "#64B5F6" },
      { id: "tomas", name: "Tomás Reyes", color: "#81c784" },
      { id: "lin", name: "Lin Wei", color: "#FFB74D" },
    ],
    docs: [
      {
        slug: "launch-plan",
        title: "Launch plan",
        content: {
          type: "doc",
          content: [
            heading(1, HEADING.planTitle, "Launch plan"),
            paragraph(
              text("We ship the reading app on "),
              text("March 3", [{ type: "bold" }]),
              text(". Decisions live in the "),
              link(
                "kickoff notes",
                showcaseHref("meeting-notes", HEADING.notesDecisions),
              ),
              text("."),
            ),
            paragraph(
              text("Related documents: "),
              {
                type: "docChip",
                attrs: { href: showcaseHref("budget"), label: "Budget" },
              },
              text(" and "),
              {
                type: "docChip",
                attrs: { href: showcaseHref("meeting-notes"), label: "" },
              },
              text("."),
            ),
            heading(2, HEADING.planScope, "Scope"),
            {
              type: "table",
              content: [
                row("tableHeader", "Milestone", "Owner", "Date"),
                row("tableCell", "Beta invite", "Maya", "Feb 10"),
                row("tableCell", "Store listing", "Lin", "Feb 24"),
              ],
            },
            {
              type: "codeBlock",
              attrs: { language: "mermaid" },
              content: [text("flowchart LR\n  Beta --> Listing --> Launch")],
            },
            paragraph(
              text("Questions go to "),
              link("the team inbox", "https://example.com/inbox"),
              text("."),
            ),
          ],
        },
        comments: [
          {
            quote: "March 3",
            author: "tomas",
            body: "Can we hold the date until the beta numbers are in?",
            replies: [
              { author: "maya", body: "Yes. We decide on Feb 24." },
              { author: "lin", body: "Works for the store listing too." },
            ],
          },
          {
            quote: "Store listing",
            author: "lin",
            body: "Screenshots are ready.",
            resolved: true,
          },
        ],
      },
      {
        slug: "meeting-notes",
        title: "Kickoff notes",
        content: {
          type: "doc",
          content: [
            heading(1, HEADING.notesTitle, "Kickoff notes"),
            paragraph(
              text("Back to the "),
              link("launch plan", showcaseHref("launch-plan")),
              text("."),
            ),
            heading(2, HEADING.notesDecisions, "Decisions"),
            {
              type: "taskList",
              content: [
                {
                  type: "taskItem",
                  attrs: { checked: true },
                  content: [paragraph(text("Pick the launch date"))],
                },
                {
                  type: "taskItem",
                  attrs: { checked: false },
                  content: [paragraph(text("Book the press call"))],
                },
              ],
            },
            {
              type: "image",
              attrs: { src: "/playground/welcome.png", alt: "Welcome" },
            },
          ],
        },
        comments: [
          {
            quote: "press call",
            author: "maya",
            body: "Lin, can you own this?",
            replies: [{ author: "lin", body: "On it." }],
          },
        ],
      },
      {
        slug: "budget",
        title: "Budget",
        content: {
          type: "doc",
          content: [
            heading(1, HEADING.budgetTitle, "Budget"),
            paragraph(
              text("The total is "),
              text("$12,400", [{ type: "highlight", attrs: { color: null } }]),
              text(", set in the "),
              link(
                "plan's scope",
                showcaseHref("launch-plan", HEADING.planScope),
              ),
              text("."),
            ),
          ],
        },
      },
    ],
  };
}
