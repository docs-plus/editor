/**
 * Typing attributes for phone keyboards (phones and tablets design §5.7,
 * PR M19, PT-D6), chosen once per build: the editor's attributes are a
 * module constant, so the extensions array keeps its identity and Tiptap
 * never calls `setOptions` (AGENTS typing performance).
 *
 * `NEXT_PUBLIC_PROSE_AUTOCORRECT` (inlined by `next.config.ts`):
 * - unset or `off` (the default): today's `autocorrect="off"` and
 *   `autocapitalize="off"` on the editor root, nothing on code.
 * - `caps`: prose gets `autocapitalize="sentences"`, autocorrect stays off
 *   (the §5.7 fallback if the M18 device checks find a corrupting IME bug).
 * - `on`: prose gets `autocapitalize="sentences"` and the browser's
 *   autocorrect.
 *
 * With `caps` or `on`, code blocks and inline code opt out (`autocorrect`
 * and `autocapitalize` off, `spellcheck="false"`) through their
 * `HTMLAttributes`. The desktop build ignores the flag (desktop unchanged).
 */
const FLAG =
  process.env.NEXT_PUBLIC_APP_TARGET === "desktop"
    ? "off"
    : process.env.NEXT_PUBLIC_PROSE_AUTOCORRECT;

const PROSE_ON = FLAG === "on" || FLAG === "caps";

/** The editor root's typing attributes (merged into `EDITOR_PROPS`). */
export const PROSE_TYPING_ATTRIBUTES: Record<string, string> = PROSE_ON
  ? FLAG === "on"
    ? { autocapitalize: "sentences" }
    : { autocorrect: "off", autocapitalize: "sentences" }
  : { autocorrect: "off", autocapitalize: "off" };

/** Code blocks and inline code: never corrected, capitalised or checked. */
export const CODE_TYPING_ATTRIBUTES: Record<string, string> | null = PROSE_ON
  ? { autocorrect: "off", autocapitalize: "off", spellcheck: "false" }
  : null;
