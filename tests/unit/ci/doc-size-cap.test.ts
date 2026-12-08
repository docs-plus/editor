/**
 * Production's per-document cap (owner, 2026-12-08, #511: 8 MiB instead of
 * a near-cap warning). `ecosystem.config.cjs` sets it; the Makefile (every
 * local, CI and nightly Hocus), the nightly colour soak and the fixtures'
 * `PRODUCTION_DOC_CAP_BYTES` mirror it. The frame and outbound buffer caps
 * default from it: a client sends a whole document as one frame (Copy to
 * a new document, a share's first upload, a large paste) and receives one
 * on its first sync, so a smaller frame cap refuses a document the server
 * would store, and the socket reconnects into the same close.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { parse } from "yaml";

import { PRODUCTION_DOC_CAP_BYTES } from "@/scripts/fixtures/documents";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

const ROOT = process.cwd();
const require = createRequire(import.meta.url);
const { apps } = require(path.join(ROOT, "ecosystem.config.cjs")) as {
  apps: { name: string; env?: Record<string, string | number> }[];
};
const hocusEnv = apps.find((app) => app.name === "editor-hocus")?.env ?? {};
const PRODUCTION_CAP = Number(hocusEnv.MAX_DOC_SIZE_BYTES);

const FRAME_KEYS = [
  "MAX_DOC_SIZE_BYTES",
  "MAX_PLAYGROUND_DOC_SIZE_BYTES",
  "MAX_TABS_DOC_SIZE_BYTES",
  "HOCUS_MAX_PAYLOAD_BYTES",
  "HOCUS_BACKPRESSURE_LIMIT_BYTES",
] as const;

type GuardrailConfig = typeof import("@/lib/security/guardrail-config");

/** `guardrail-config` as Hocus reads it under `env`. */
async function configUnder(
  env: Partial<Record<(typeof FRAME_KEYS)[number], string>>,
): Promise<GuardrailConfig> {
  for (const key of FRAME_KEYS) delete process.env[key];
  Object.assign(process.env, env);
  return importFresh("@/lib/security/guardrail-config");
}

describe("production document size cap", () => {
  afterEach(() => {
    for (const key of FRAME_KEYS) delete process.env[key];
    resetModules();
  });

  it("is 8 MiB in ecosystem.config.cjs", () => {
    expect(hocusEnv.MAX_DOC_SIZE_BYTES).toBe("8388608");
  });

  it("is mirrored by the Makefile, the nightly colour soak and the fixtures", () => {
    const makefile = readFileSync(path.join(ROOT, "Makefile"), "utf8");
    expect(makefile).toMatch(
      new RegExp(`^MAX_DOC_SIZE_BYTES \\?= ${PRODUCTION_CAP}$`, "m"),
    );
    const nightly = parse(
      readFileSync(path.join(ROOT, ".github/workflows/nightly.yml"), "utf8"),
    ) as { jobs: Record<string, { env?: Record<string, string> }> };
    expect(Number(nightly.jobs["color-soak"]?.env?.MAX_DOC_SIZE_BYTES)).toBe(
      PRODUCTION_CAP,
    );
    expect(PRODUCTION_DOC_CAP_BYTES).toBe(PRODUCTION_CAP);
  });

  it("leaves the frame and outbound buffer caps to their defaults", () => {
    expect(hocusEnv).not.toHaveProperty("HOCUS_MAX_PAYLOAD_BYTES");
    expect(hocusEnv).not.toHaveProperty("HOCUS_BACKPRESSURE_LIMIT_BYTES");
  });

  it("lets a whole document at the cap through in one frame, and buffers two", async () => {
    const config = await configUnder({
      MAX_DOC_SIZE_BYTES: String(PRODUCTION_CAP),
    });
    expect(config.MAX_DOC_SIZE_BYTES).toBe(PRODUCTION_CAP);
    expect(config.HOCUS_MAX_PAYLOAD_BYTES).toBe(
      PRODUCTION_CAP + config.FRAME_HEADER_ROOM_BYTES,
    );
    expect(config.HOCUS_BACKPRESSURE_LIMIT_BYTES).toBe(
      2 * config.HOCUS_MAX_PAYLOAD_BYTES,
    );
  });
});

describe("frame and outbound buffer cap defaults", () => {
  afterEach(() => {
    for (const key of FRAME_KEYS) delete process.env[key];
    resetModules();
  });

  it("fit the largest document cap (Playground's 4 MiB by default)", async () => {
    const config = await configUnder({});
    expect(config.MAX_DOC_SIZE_BYTES).toBe(1_048_576);
    expect(config.MAX_PLAYGROUND_DOC_SIZE_BYTES).toBe(4_194_304);
    expect(config.HOCUS_MAX_PAYLOAD_BYTES).toBe(
      4_194_304 + config.FRAME_HEADER_ROOM_BYTES,
    );
    expect(config.HOCUS_BACKPRESSURE_LIMIT_BYTES).toBe(
      2 * config.HOCUS_MAX_PAYLOAD_BYTES,
    );
  });

  it("stay at least 2 MiB and 8 MiB under small caps", async () => {
    const config = await configUnder({
      MAX_DOC_SIZE_BYTES: "40000",
      MAX_PLAYGROUND_DOC_SIZE_BYTES: "40000",
    });
    expect(config.HOCUS_MAX_PAYLOAD_BYTES).toBe(2_097_152);
    expect(config.HOCUS_BACKPRESSURE_LIMIT_BYTES).toBe(8_388_608);
  });

  it("give way to explicit values, the buffer following the frame cap", async () => {
    const framed = await configUnder({ HOCUS_MAX_PAYLOAD_BYTES: "5000000" });
    expect(framed.HOCUS_MAX_PAYLOAD_BYTES).toBe(5_000_000);
    expect(framed.HOCUS_BACKPRESSURE_LIMIT_BYTES).toBe(10_000_000);
    const buffered = await configUnder({
      HOCUS_BACKPRESSURE_LIMIT_BYTES: "1000000",
    });
    expect(buffered.HOCUS_BACKPRESSURE_LIMIT_BYTES).toBe(1_000_000);
  });
});
