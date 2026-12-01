import { describe, expect, it } from "bun:test";

import {
  DERIVED_FIELDS,
  PLATFORM_ONLY_FIELDS,
  WEB_INDEX_SENTINELS,
} from "@/lib/library-format/fields";

/**
 * `link_key` rides in `library.json` (search-linking §4.1, LK5): Export all
 * and a restore keep links resolving desktop → web only if no list of
 * fields the file leaves out ever names it.
 */
describe("library.json carries link_key", () => {
  it("is never platform-only, an index sentinel or derived", () => {
    const left = [
      ...PLATFORM_ONLY_FIELDS.web.docs,
      ...PLATFORM_ONLY_FIELDS.desktop.docs,
      ...WEB_INDEX_SENTINELS.docs,
      ...DERIVED_FIELDS.docs,
    ] as readonly string[];
    expect(left).not.toContain("link_key");
  });
});
