/**
 * The four bundled starter templates (onboarding design §3.3, TM1): built
 * here as ProseMirror JSON, never written to the library, so an update can
 * improve them and they never fill a backup. "Edit a Copy" makes a user
 * template from one. Pure.
 */
import type { JSONContent } from "@tiptap/core";

export type StarterId =
  | "meeting-notes"
  | "project-plan"
  | "journal"
  | "weekly-plan";

export interface Starter {
  id: StarterId;
  /** The picker's name. */
  name: string;
  build(): JSONContent;
}

const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (value?: string): JSONContent =>
  value ? { type: "paragraph", content: [text(value)] } : { type: "paragraph" };
const heading = (level: number, value: string): JSONContent => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});
const doc = (title: string, ...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [heading(1, title), ...content],
});
const listItem = (value?: string): JSONContent => ({
  type: "listItem",
  content: [paragraph(value)],
});
const bullets = (...items: (string | undefined)[]): JSONContent => ({
  type: "bulletList",
  content: items.map(listItem),
});
const numbered = (...items: (string | undefined)[]): JSONContent => ({
  type: "orderedList",
  content: items.map(listItem),
});
const tasks = (...items: (string | undefined)[]): JSONContent => ({
  type: "taskList",
  content: items.map((value) => ({
    type: "taskItem",
    attrs: { checked: false },
    content: [paragraph(value)],
  })),
});
const table = (headers: string[], rows: string[][]): JSONContent => ({
  type: "table",
  content: [
    {
      type: "tableRow",
      content: headers.map((value) => ({
        type: "tableHeader",
        content: [paragraph(value)],
      })),
    },
    ...rows.map((row) => ({
      type: "tableRow",
      content: row.map((value) => ({
        type: "tableCell",
        content: [paragraph(value)],
      })),
    })),
  ],
});

export const STARTERS: readonly Starter[] = [
  {
    id: "meeting-notes",
    name: "Meeting notes",
    build: () =>
      doc(
        "Meeting notes, {{date}}",
        heading(2, "Attendees"),
        bullets(undefined),
        heading(2, "Agenda"),
        numbered(undefined),
        heading(2, "Notes"),
        paragraph(),
        heading(2, "Decisions"),
        paragraph(),
        heading(2, "Action items"),
        tasks("Owner: task"),
      ),
  },
  {
    id: "project-plan",
    name: "Project plan",
    build: () =>
      doc(
        "Project plan",
        heading(2, "Goal"),
        paragraph(),
        heading(2, "Scope"),
        paragraph("In"),
        bullets(undefined),
        paragraph("Out"),
        bullets(undefined),
        heading(2, "Milestones"),
        table(
          ["Milestone", "Date", "Status"],
          [
            ["", "", ""],
            ["", "", ""],
          ],
        ),
        heading(2, "Risks"),
        paragraph(),
        heading(2, "Open questions"),
        paragraph(),
      ),
  },
  {
    id: "journal",
    name: "Journal entry",
    build: () =>
      doc(
        "{{date:iso}}",
        heading(2, "Today"),
        paragraph(),
        heading(2, "Grateful for"),
        paragraph(),
        heading(2, "Tomorrow"),
        tasks(undefined),
      ),
  },
  {
    id: "weekly-plan",
    name: "Weekly plan",
    build: () =>
      doc(
        "Week of {{date}}",
        heading(2, "Top three"),
        tasks(undefined, undefined, undefined),
        heading(2, "Schedule"),
        table(
          ["Day", "Plan"],
          ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].map(
            (day) => [day, ""],
          ),
        ),
        heading(2, "Notes"),
        paragraph(),
        heading(2, "Review"),
        paragraph("Filled at the end of the week."),
      ),
  },
];

export function starterById(id: string): Starter | undefined {
  return STARTERS.find((starter) => starter.id === id);
}
