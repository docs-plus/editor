/**
 * Fails unless a packaged app carries every third-party licence notice
 * outside `app.asar` (`licenses.ts`, #100).
 *
 *   bun desktop/build/check-licenses.ts <TinyDocy.app | TinyDocy.exe | tinydocy>
 */
import { LICENSE_NOTICES, licenseProblems, resourcesDirOf } from "./licenses";

const target = process.argv[2];
if (!target) {
  console.error("[licenses] usage: check-licenses.ts <app or executable>");
  process.exit(2);
}
const resources = resourcesDirOf(target);
const problems = licenseProblems(resources);
for (const problem of problems) console.error(`[licenses] ${problem}`);
if (problems.length > 0) process.exit(1);
console.log(
  `[licenses] ${LICENSE_NOTICES.length} notices in ${resources}/licenses`,
);
