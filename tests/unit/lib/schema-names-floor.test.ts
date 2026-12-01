/**
 * P4.6: which client schema first knows each name. A live share keeps to
 * the names its floor knows, so this registry is what keeps an older
 * collaborator from freezing.
 */
import { describe, expect, it } from "bun:test";

import {
  isAllowedMarkKey,
  isAllowedNodeName,
  isKnownAt,
  SCHEMA_MARK_NAMES,
  SCHEMA_NAME_SINCE,
  SCHEMA_NODE_NAMES,
} from "@/lib/schema-names";
import { CLIENT_SCHEMA } from "@/lib/schema-version";
import { SHARE_SCHEMA_FLOOR } from "@/lib/sharing/share-schema";

describe("SCHEMA_NAME_SINCE", () => {
  it("lists only names the schema knows, each from a schema that shipped", () => {
    for (const [name, since] of Object.entries(SCHEMA_NAME_SINCE)) {
      expect(SCHEMA_MARK_NAMES.has(name) || SCHEMA_NODE_NAMES.has(name)).toBe(
        true,
      );
      expect(since).toBeGreaterThan(1);
      // A new name ships with the CLIENT_SCHEMA bump that knows it.
      expect(since).toBeLessThanOrEqual(CLIENT_SCHEMA);
    }
  });

  it("knows the smart toolbar marks from schema 2, everything else from 1", () => {
    expect(isKnownAt("textColor", 1)).toBe(false);
    expect(isKnownAt("textColor", 2)).toBe(true);
    expect(isKnownAt("fontSize", 1)).toBe(false);
    expect(isKnownAt("bold", 1)).toBe(true);
    expect(isKnownAt("paragraph", 1)).toBe(true);
  });

  it("today's share floor knows every name, so shares lose nothing yet", () => {
    for (const name of [...SCHEMA_MARK_NAMES, ...SCHEMA_NODE_NAMES])
      expect(isKnownAt(name, SHARE_SCHEMA_FLOOR)).toBe(true);
  });
});

describe("allowlist with a floor", () => {
  it("narrows to the floor, and never widens past the schema", () => {
    expect(isAllowedMarkKey("textColor--abcd1234")).toBe(true);
    expect(isAllowedMarkKey("textColor--abcd1234", 1)).toBe(false);
    expect(isAllowedMarkKey("zzz", 99)).toBe(false);
    expect(isAllowedNodeName("paragraph", 1)).toBe(true);
    expect(isAllowedNodeName("zzz", 99)).toBe(false);
  });
});
