/**
 * Format steps for soak T5 (migration interrupted). Each step builds a
 * table of {@link STEP_ROWS} rows, slow enough that a kill lands inside one.
 * The Electron run and the Bun verifier use the same list.
 *
 * The steps are synthetic and come after the real format: a library is
 * created at {@link FORMAT_VERSION}, so they start one above it and move
 * with it when a real format step lands.
 */
import type { FormatStep } from "../storage/engine/migrations";
import { FORMAT_VERSION } from "../storage/engine/schema";

export const STEP_ROWS = 150_000;
/** The first synthetic step's format: one above the real one. */
export const T5_FIRST = FORMAT_VERSION + 1;
/** Three synthetic steps past the real format. */
export const T5_TARGET = FORMAT_VERSION + 3;

export const T5_STEPS: FormatStep[] = [1, 2, 3].map((k) => {
  const to = FORMAT_VERSION + k;
  return {
    to,
    up(db) {
      db.exec(`CREATE TABLE soak_step_${to} (n INTEGER NOT NULL) STRICT`);
      const insert = db.prepare(`INSERT INTO soak_step_${to} (n) VALUES (?)`);
      for (let n = 0; n < STEP_ROWS; n += 1) insert.run(n);
    },
  };
});
