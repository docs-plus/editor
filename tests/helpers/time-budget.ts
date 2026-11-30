/**
 * Time budgets for unit and e2e tests that guard against quadratic
 * slowdowns.
 *
 * The budgets are set on a developer machine; shared CI runners are about
 * three times slower, so on CI a budget is scaled by that factor (Playwright
 * runs with `CI=` blanked to reuse the dev servers, so GitHub Actions is
 * also detected through `GITHUB_ACTIONS`). A quadratic shape takes seconds at the sizes these tests use, so the scaled
 * budget still catches it. {@link fastestOf} re-times a slow run (best of
 * three) so a JIT warm-up or a scheduler pause can't fail a test.
 */
const ON_CI = Boolean(process.env.CI) || process.env.GITHUB_ACTIONS === "true";

export const CI_SLOWDOWN = ON_CI ? 3 : 1;

/** `ms` on a developer machine, scaled for a CI runner. */
export function budget(ms: number): number {
  return ms * CI_SLOWDOWN;
}

/** The fastest of up to `tries` timings of `run`, stopping once one fits `limit`. */
export function fastestOf(run: () => number, limit: number, tries = 3): number {
  let best = run();
  for (let attempt = 1; attempt < tries && best >= limit; attempt++) {
    best = Math.min(best, run());
  }
  return best;
}
