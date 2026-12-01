import { Logger } from "@hocuspocus/extension-logger";
import { Redis } from "@hocuspocus/extension-redis";
import { Throttle } from "@hocuspocus/extension-throttle";
import type { Extension, onConnectPayload } from "@hocuspocus/server";

import { logAbuseEvent } from "@/lib/security/abuse-log";
import {
  HOCUS_LOGGER_ENABLED,
  HOCUS_REDIS_ENABLED,
  HOCUS_REDIS_HOST,
  HOCUS_REDIS_PORT,
  HOCUS_THROTTLE_BAN_MINUTES,
  HOCUS_THROTTLE_ENABLED,
  HOCUS_THROTTLE_MAX_ATTEMPTS,
  HOCUS_THROTTLE_WINDOW_SECONDS,
} from "@/lib/security/guardrail-config";

/**
 * Throttle that reports each new ban, so the runbook's alerts can fire,
 * and counts only the documents `appliesTo` picks: sandbox documents and
 * share documents each get their own allowance (Gate 4 "Throttle restart
 * criterion"), so twenty readers of a share behind one address
 * reconnecting after a restart don't get that address banned.
 */
class LoggingThrottle extends Throttle {
  constructor(
    configuration: ConstructorParameters<typeof Throttle>[0],
    private readonly scope: {
      name: "sandbox" | "shares";
      appliesTo: (documentName: string) => boolean;
      onBan?: () => void;
    },
  ) {
    super(configuration);
  }

  override async onConnect(data: onConnectPayload): Promise<unknown> {
    if (!this.scope.appliesTo(data.documentName)) return;
    const ip = data.request.headers.get("x-real-ip") ?? "";
    const wasBanned = this.isBanned(ip);
    try {
      return await super.onConnect(data);
    } catch (error) {
      if (!wasBanned) {
        logAbuseEvent("ws_throttle_ban", { ip, scope: this.scope.name });
        this.scope.onBan?.();
      }
      throw error;
    }
  }
}

/**
 * One JSON line per Logger message. Document names are client-chosen, so
 * raw output would let a name forge log lines or inject terminal escapes.
 */
function logHocusMessage(...args: unknown[]): void {
  console.log(
    JSON.stringify({ type: "hocus", msg: args.map(String).join(" ") }),
  );
}

/**
 * Hocuspocus extension stack. Order matters: Throttle must be first per upstream docs.
 */
export function buildHocusServerExtensions(
  persistence: Extension,
  documentGuard: Extension,
  {
    onBan,
    shares,
  }: {
    onBan?: () => void;
    /**
     * With sharing on: share documents leave the sandbox Throttle and get
     * their own (`SHARE_THROTTLE_*`).
     */
    shares?: {
      isShareDocument: (documentName: string) => boolean;
      maxAttempts: number;
      windowSeconds: number;
      banMinutes: number;
    };
  } = {},
): Extension[] {
  const extensions: Extension[] = [];

  if (HOCUS_THROTTLE_ENABLED) {
    extensions.push(
      new LoggingThrottle(
        {
          throttle: HOCUS_THROTTLE_MAX_ATTEMPTS,
          banTime: HOCUS_THROTTLE_BAN_MINUTES,
          consideredSeconds: HOCUS_THROTTLE_WINDOW_SECONDS,
        },
        {
          name: "sandbox",
          appliesTo: (name) => !shares?.isShareDocument(name),
          onBan,
        },
      ),
    );
    if (shares) {
      extensions.push(
        new LoggingThrottle(
          {
            throttle: shares.maxAttempts,
            banTime: shares.banMinutes,
            consideredSeconds: shares.windowSeconds,
          },
          { name: "shares", appliesTo: shares.isShareDocument, onBan },
        ),
      );
    }
  }

  if (HOCUS_LOGGER_ENABLED) {
    extensions.push(
      new Logger({
        onChange: false,
        log: logHocusMessage,
      }),
    );
  }

  if (HOCUS_REDIS_ENABLED) {
    extensions.push(
      new Redis({
        host: HOCUS_REDIS_HOST,
        port: HOCUS_REDIS_PORT,
      }),
    );
  }

  extensions.push(documentGuard, persistence);

  return extensions;
}
