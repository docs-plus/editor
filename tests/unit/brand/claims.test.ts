/**
 * The claims table (brand design §3.5 rule 1, B9): every product feature
 * in `lib/site-config.ts` has a row in `brand/press/claims.md`, every test
 * file the table names exists, and the "No account" claim stays true (no
 * sign-in or log-in route under `app/`).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PRODUCT_FEATURES, splitFeature } from "@/lib/site-config";

const ROOT = resolve(import.meta.dir, "../../..");
const CLAIMS = readFileSync(join(ROOT, "brand/press/claims.md"), "utf8");

describe("brand/press/claims.md", () => {
  test.each(PRODUCT_FEATURES.map((feature) => splitFeature(feature)[0]))(
    "has a row for the feature %s",
    (name) => {
      expect(CLAIMS).toContain(`${name} (\`PRODUCT_FEATURES\`)`);
    },
  );

  test("every test file it names exists", () => {
    const named = [
      ...CLAIMS.matchAll(/`((?:tests|\.github)\/[^`\s]+\.(?:ts|yml))`/g),
    ].map((match) => match[1] ?? "");
    expect(named.length).toBeGreaterThan(5);
    for (const file of named)
      expect({ file, exists: existsSync(join(ROOT, file)) }).toEqual({
        file,
        exists: true,
      });
  });

  test("every row has a status", () => {
    const rows = CLAIMS.split("\n").filter(
      (line) =>
        line.startsWith("| ") &&
        !line.startsWith("| Claim") &&
        !line.startsWith("|---"),
    );
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows)
      expect(row).toMatch(/\*\*(backed|not yet)\*\*|n\/a \(process\)/);
  });
});

describe("No account", () => {
  test("no sign-in, log-in or account route exists under app/", () => {
    const segments = readdirSync(join(ROOT, "app"), { recursive: true })
      .map(String)
      .flatMap((path) => path.split(/[\\/]/));
    for (const segment of segments)
      expect(segment).not.toMatch(
        /^(sign-?in|log-?in|sign-?up|account|auth)$/i,
      );
  });
});
