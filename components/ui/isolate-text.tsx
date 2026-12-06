import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";

/** Inline elements that read as part of the text around them. */
const INLINE_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "br",
  "code",
  "em",
  "i",
  "kbd",
  "mark",
  "q",
  "s",
  "small",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
]);

const isText = (node: ReactNode): boolean =>
  typeof node === "string" ||
  typeof node === "number" ||
  (isValidElement(node) &&
    typeof node.type === "string" &&
    INLINE_TAGS.has(node.type));

/**
 * Interface text in its own bidi isolate (#468, languages design §4.6):
 * each run of text children becomes one `<bdi>`, whose direction comes
 * from its first strong letter. An English label in a right-to-left menu
 * keeps its "…" and "." at its end, a translated label still reads right
 * to left, and the run stays at the interface's start, because an isolate
 * leaves its box's alignment alone. Icons, shortcuts and other components
 * are left as they are, so each run is the label's whole sentence.
 */
/**
 * Children, with fragments opened so a fragment's text joins the run. An
 * element from inside a fragment takes the fragment's key as a prefix, so
 * keys stay unique among the flattened siblings.
 */
function flatten(children: ReactNode, prefix = ""): ReactNode[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement(child)) return [child];
    if (child.type === Fragment) {
      const { children: inner } = (
        child as ReactElement<{ children?: ReactNode }>
      ).props;
      return flatten(inner, `${prefix}${child.key}/`);
    }
    return prefix
      ? [cloneElement(child, { key: prefix + child.key })]
      : [child];
  });
}

export function isolateText(children: ReactNode): ReactNode {
  const out: ReactNode[] = [];
  let run: ReactNode[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const [only] = run;
    // A caller's own `<bdi>` is already the isolate: none around it.
    const isolated =
      run.length === 1 && isValidElement(only) && only.type === "bdi";
    out.push(isolated ? only : <bdi key={`bdi-${out.length}`}>{run}</bdi>);
    run = [];
  };
  for (const child of flatten(children)) {
    if (isText(child)) {
      run.push(child);
    } else {
      flush();
      out.push(child);
    }
  }
  flush();
  return out;
}
