/**
 * Server comment switches (comments design §7.4, §7.7). Server only, like
 * `HOCUS_ROOT_ALLOWLIST` in `doc-roots.ts`: `guardrail-config` reaches the
 * client through `lib/constants.ts`.
 */
import { parseCommentsMode } from "@/lib/comments/validate";
import { parseEnvInt } from "@/lib/security/guardrail-config";
import type { CommentRates } from "@/lib/security/hocus-document-guard";

/**
 * `HOCUS_COMMENTS=on|readonly|off` (default `off`), reported in
 * `/api/info.features.comments`. `readonly` refuses new threads, messages
 * and edits; `off` refuses every comment write except deletes.
 */
export const HOCUS_COMMENTS = parseCommentsMode(process.env.HOCUS_COMMENTS);

/**
 * Per-connection comment writes per minute on live updates (the first
 * sync step 2 is exempt): `HOCUS_COMMENT_THREADS_PER_MINUTE` (default 10)
 * and `HOCUS_COMMENT_MESSAGES_PER_MINUTE` (default 40).
 */
export const HOCUS_COMMENT_RATES: CommentRates = {
  threadsPerMinute: parseEnvInt(
    process.env.HOCUS_COMMENT_THREADS_PER_MINUTE,
    10,
    1,
  ),
  messagesPerMinute: parseEnvInt(
    process.env.HOCUS_COMMENT_MESSAGES_PER_MINUTE,
    40,
    1,
  ),
};
