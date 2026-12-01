/**
 * The teaching Playground (onboarding design §1.3, OB1): a fixed document
 * that teaches by doing. Every section is one sentence of what and one
 * "Try it" line that makes the reader act. The desktop Playground, Reset
 * Playground and (later) the web library's practice copy and Help ›
 * Getting Started all build it here, so it is written once.
 *
 * Pure and deterministic: the same arguments give the same JSON, with the
 * same heading ids, so Reset restores it exactly and the outline and the
 * continue position stay keyed. No network: the one image is bundled
 * (`PLAYGROUND_IMAGE_URL`, or an `asset:` ref once the desktop stored it),
 * and nothing links out. The sandbox keeps `generatePlaygroundContent()`.
 *
 * Never imported by the editor chunk: the desktop shell loads it lazily.
 */
import type { JSONContent } from "@tiptap/core";

/** The OS whose key glyphs the "Try it" lines show. */
export type TeachingPlatform = "darwin" | "win32" | "linux";

export type TeachingOptions = {
  platform: TeachingPlatform;
  /** Desktop app, or the web library's practice copy (web lines, §1.3). */
  target: "desktop" | "web";
  /** v1 ships English only (D26); other locales fall back to it. */
  locale?: string;
  /** The image's `src`: the bundled URL, or its `asset:` ref on desktop. */
  imageSrc?: string;
};

/** The bundled image, same-origin on the web and in the desktop app. */
export const PLAYGROUND_IMAGE_URL = "/playground/welcome.png";
export const PLAYGROUND_IMAGE_ALT =
  "A sketch of a TinyDocy page: a title, an outline beside it, and a few lines of text.";

/** The Playground's title (also the title of the document it builds). */
export const PLAYGROUND_TITLE = "Welcome to TinyDocy";

/**
 * Fixed heading ids (`id` and `data-toc-id`), so a rebuild keeps the
 * outline's fold state and "Continue where you left off" keyed.
 */
const HEADING_IDS = {
  title: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e01",
  write: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e02",
  outline: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e03",
  sections: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e04",
  lists: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e05",
  diagrams: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e06",
  images: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e07",
  page: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e08",
  documents: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e09",
  shortcuts: "5f0c9a52-7e1b-4f43-9a1e-0b7c3d2a6e10",
} as const;

export type TeachingSection = Exclude<keyof typeof HEADING_IDS, "title">;

/** The section headings, in order (§1.3 table). */
export const TEACHING_HEADINGS: Readonly<Record<TeachingSection, string>> = {
  write: "Write",
  outline: "Move around with the outline",
  sections: "Rearrange whole sections",
  lists: "Lists and tables",
  diagrams: "Diagrams",
  images: "Images",
  page: "Make the page yours",
  documents: "Your documents",
  shortcuts: "Keyboard shortcuts",
};

/** The diagram the Diagrams section asks the reader to edit. */
export const TEACHING_DIAGRAM = `flowchart LR
  Idea[Idea] --> Draft[Draft]
  Draft --> Review{Ready?}
  Review -->|yes| Share[Share]
  Review -->|not yet| Draft`;

/**
 * `["Mod", "Shift", "/"]` as the platform writes it: `⌘⇧/` on macOS,
 * `Ctrl+Shift+/` elsewhere (Windows readers see Ctrl).
 */
export function keyGlyphs(
  combo: readonly string[],
  platform: TeachingPlatform,
): string {
  const mac = platform === "darwin";
  const parts = combo.map((part) => {
    switch (part) {
      case "Mod":
        return mac ? "⌘" : "Ctrl";
      case "Shift":
        return mac ? "⇧" : "Shift";
      case "Alt":
        return mac ? "⌥" : "Alt";
      default:
        return part.length === 1 ? part.toUpperCase() : part;
    }
  });
  return mac ? parts.join("") : parts.join("+");
}

const text = (value: string, marks?: JSONContent["marks"]): JSONContent =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});

const heading = (level: number, id: string, title: string): JSONContent => ({
  type: "heading",
  attrs: { level, id, "data-toc-id": id },
  content: [text(title)],
});

/** "Try it: …" as its own paragraph, never colour-only (§5.3). */
const tryIt = (line: string): JSONContent =>
  paragraph(text("Try it: ", [{ type: "bold" }]), text(line));

const listItem = (value: string): JSONContent => ({
  type: "listItem",
  content: [paragraph(text(value))],
});

const taskItem = (value: string, checked = false): JSONContent => ({
  type: "taskItem",
  attrs: { checked },
  content: [paragraph(text(value))],
});

const cell = (type: "tableHeader" | "tableCell", value: string) => ({
  type,
  content: [paragraph(text(value))],
});

const row = (type: "tableHeader" | "tableCell", values: string[]) => ({
  type: "tableRow",
  content: values.map((value) => cell(type, value)),
});

function section(
  key: TeachingSection,
  body: JSONContent[],
  line: string,
): JSONContent[] {
  return [
    heading(2, HEADING_IDS[key], TEACHING_HEADINGS[key]),
    ...body,
    tryIt(line),
  ];
}

/** The lines that differ between the desktop app and the web (§1.3). */
function lines(options: TeachingOptions) {
  const { platform, target } = options;
  const keys = (...combo: string[]) => keyGlyphs(combo, platform);
  if (target === "web") {
    return {
      title:
        "Click the title and rename this document. This is a practice copy: close this tab to start fresh.",
      page: "Open ⋯ › Page… and pick Wide.",
      // §1.3 adds New from Template once the web library has templates.
      documents: "Open ⋯ and look at Import.",
      shortcuts: `Press ${keys("Mod", "/")} to see every shortcut.`,
    };
  }
  return {
    title:
      "Click the title and rename this document. Nothing here can break; Reset Playground in the Document menu puts it back.",
    page: `Press ${keys("Mod", "+")} twice, then ${keys("Mod", "0")}.`,
    documents: "Open the File menu and look at New from Template.",
    shortcuts: `Press ${keys("Mod", "/")} to see every shortcut.`,
  };
}

/**
 * The teaching Playground as ProseMirror JSON: the title, then one short
 * section per feature (§1.3). Section 10 (Sharing) is left out until the
 * Live milestone (P4.4) lands.
 */
export function buildTeachingPlayground(options: TeachingOptions): JSONContent {
  const line = lines(options);
  const keys = (...combo: string[]) => keyGlyphs(combo, options.platform);
  const desktop = options.target === "desktop";
  const imageSrc = options.imageSrc ?? PLAYGROUND_IMAGE_URL;

  const content: JSONContent[] = [
    heading(1, HEADING_IDS.title, PLAYGROUND_TITLE),
    paragraph(
      text(
        desktop
          ? "This is the Playground: a document on this computer for trying things out. Every document starts with its title, the big heading above."
          : "This is the Playground: a document for trying things out. Every document starts with its title, the big heading above.",
      ),
    ),
    tryIt(line.title),

    ...section(
      "write",
      [
        paragraph(
          text(
            "The / menu adds any block: headings, lists, tables, code and diagrams. A little Markdown works too, and Backspace right after a conversion turns it back into the characters you typed.",
          ),
        ),
      ],
      "Type / on an empty line and pick a block. Or type ## and a space for a heading.",
    ),

    ...section(
      "outline",
      [
        paragraph(
          text(
            "The outline beside the page lists every heading. Click one to jump to it, or fold a section to hide it while you work on another.",
          ),
        ),
      ],
      "Click a heading in the outline. Fold this section with the arrow beside its heading.",
    ),

    ...section(
      "sections",
      [
        paragraph(
          text(
            "A heading carries its whole section. Drag it in the outline and everything under it moves with it.",
          ),
        ),
      ],
      "Drag “Lists and tables” above this section in the outline.",
    ),

    ...section(
      "lists",
      [
        paragraph(
          text(
            "Task lists keep track of what is done. Tables keep things side by side.",
          ),
        ),
        {
          type: "taskList",
          content: [
            taskItem("Rename this document", true),
            taskItem("Write a heading"),
            taskItem("Move a section"),
          ],
        },
        {
          type: "table",
          content: [
            row("tableHeader", ["Day", "Plan", "Done"]),
            row("tableCell", ["Monday", "Draft the outline", "Yes"]),
            row("tableCell", ["Tuesday", "Write two sections", "Not yet"]),
          ],
        },
      ],
      "Tick a task. Press Tab in the table to move to the next cell.",
    ),

    ...section(
      "diagrams",
      [
        paragraph(
          text(
            "A Mermaid code block draws a diagram from a few lines of text, and redraws it as you type.",
          ),
        ),
        {
          type: "codeBlock",
          attrs: { language: "mermaid" },
          content: [text(TEACHING_DIAGRAM)],
        },
      ],
      "Change “Draft” to “Plan” in the diagram's source.",
    ),

    ...section(
      "images",
      [
        paragraph(
          text(
            desktop
              ? "Images are kept in your library with the document, so they show without a connection."
              : "Images sit in the document with your text.",
          ),
        ),
        {
          type: "image",
          attrs: { src: imageSrc, alt: PLAYGROUND_IMAGE_ALT, title: null },
        },
      ],
      "Drag an image from your computer onto an empty line.",
    ),

    ...section(
      "page",
      [
        paragraph(
          text(
            desktop
              ? `The View menu sets the page width, the text size and the font for every document. ${keys("Mod", "+")} and ${keys("Mod", "-")} make the text larger and smaller.`
              : "Page… sets the page width, the text size and the spacing for every document.",
          ),
        ),
      ],
      line.page,
    ),

    ...section(
      "documents",
      [
        paragraph(
          text(
            desktop
              ? "Your documents are kept in TinyDocy's library on this computer, and the sidebar lists them. A document saves as you type: there is no Save."
              : "Your documents are kept in this browser, and they save as you type: there is no Save.",
          ),
        ),
        {
          type: "bulletList",
          content: [
            listItem(
              desktop
                ? "New Document starts an empty one, in the folder you are in."
                : "New document starts an empty one.",
            ),
            ...(desktop
              ? [
                  listItem(
                    "New from Template starts one from meeting notes, a journal entry, a weekly plan or a project plan.",
                  ),
                ]
              : []),
            listItem("Import brings in Markdown and text files."),
          ],
        },
      ],
      line.documents,
    ),

    ...section(
      "shortcuts",
      [
        paragraph(
          text(
            "Every shortcut is listed in one place, grouped by what it does.",
          ),
        ),
      ],
      line.shortcuts,
    ),
  ];

  return { type: "doc", content };
}
