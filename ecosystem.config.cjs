/**
 * PM2 ecosystem config for production.
 * Next.js on 3847, Hocuspocus on 3848 (avoids common 3000/1234 conflicts).
 *
 * Both apps run behind a TLS-terminating reverse proxy (production requires
 * wss://), so TRUSTED_PROXY=1 lets them read the client IP from the proxy's
 * X-Forwarded-For / X-Real-IP. Only the proxy may reach 3847/3848; a client
 * hitting them directly could forge those headers.
 *
 * Optional env for editor-hocus (inherit from host or set here):
 * WS_CONNECTION_LIMIT, DOC_CREATION_RATE_LIMIT, HOCUS_THROTTLE*, HOCUS_LOGGER,
 * HOCUS_REDIS*, etc.
 * See docs/operations/abuse-guardrails-runbook.md.
 *
 * NEXT_PUBLIC_* values and SEO_NOINDEX are inlined by `bun run build`;
 * setting them here has no effect. Feature flags live in
 * deploy/production.env (in git; scripts/deploy.sh builds with it). Host
 * values (NEXT_PUBLIC_HOCUS_URL, NEXT_PUBLIC_SITE_URL,
 * NEXT_PUBLIC_GA_MEASUREMENT_ID, NEXT_PUBLIC_PRIVACY_*) live in the host's
 * .env.production. Either takes effect with the next deploy's build.
 *
 * editor-purge is a daily job, not a server: PM2 runs it at `cron_restart`
 * (host-local time), it exits, and it is not restarted until the next run.
 * Only the cron purges: the run PM2 starts when a deploy registers or
 * updates the app finds scripts/deploy.sh's marker and exits.
 */

// Plain "fs", not "node:fs", and nothing newer than ES2019: PM2's CLI runs
// this file on the host's Node 14, which only knows "node:" from 14.18.
const { existsSync } = require("fs");

/**
 * The Hocus operator socket (`share-admin delete-comment`, `ping`): on only
 * when the token file exists. Both live outside the repo, so every deploy
 * keeps them, and the token itself never enters PM2's environment: Hocus
 * reads the file (it must be owned by the PM2 user, mode 0600). Setup:
 * docs/operations/share-takedown-runbook.md §3a.
 */
const ADMIN_TOKEN_FILE =
  process.env.HOCUS_ADMIN_TOKEN_FILE ||
  "/opt/projects/editor.docs.plus/secrets/hocus-admin-token";
const adminEnv = existsSync(ADMIN_TOKEN_FILE)
  ? {
      HOCUS_ADMIN_SOCKET:
        process.env.HOCUS_ADMIN_SOCKET ||
        "/opt/projects/editor.docs.plus/run/hocus-admin.sock",
      HOCUS_ADMIN_TOKEN_FILE: ADMIN_TOKEN_FILE,
    }
  : {};

// The SQLite file and the retention windows. Next.js, Hocus and the purge
// must all see the same values.
const storageEnv = {
  DB_PATH: "db.sqlite",
  // Days a closed tab stays restorable: list and restore refuse older
  // closures, and the purge deletes and tombstones them.
  CLOSED_RETENTION_DAYS: "7",
  // SHARE_EXPIRY_DAYS (default 30), if ever changed, goes here, never on
  // editor-hocus alone: Hocus and the purge's asset sweep must agree on
  // when a share has expired.
};

module.exports = {
  apps: [
    {
      name: "editor-next",
      cwd: __dirname,
      script: "bun",
      args: "run start",
      env: {
        NODE_ENV: "production",
        PORT: 3847,
        TRUSTED_PROXY: "1",
        ...storageEnv,
      },
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "500M",
    },
    {
      name: "editor-redis",
      script: "redis-server",
      args: "--port 6380 --save '' --appendonly no",
      env: {
        NODE_ENV: "production",
      },
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "512M",
    },
    {
      name: "editor-hocus",
      cwd: __dirname,
      script: "bun",
      args: "run hocus",
      env: {
        NODE_ENV: "production",
        HOCUS_PORT: "3848",
        TRUSTED_PROXY: "1",
        ...storageEnv,
        HOCUS_REDIS: "1",
        HOCUS_REDIS_HOST: "127.0.0.1",
        HOCUS_REDIS_PORT: "6380",
        // One Hocus instance: the only writer of each document it loads, so
        // it fills large ragged tables on load (#423; off by default with
        // Redis, which can run more than one).
        HOCUS_TABLE_FILL_ON_LOAD: "1",
        // Browser origins that may open sockets (checked per connection, not
        // per document): the public site and the desktop app's window
        // (`app://tinydocy`), which syncs live shared documents.
        HOCUS_ALLOWED_ORIGINS: "https://tiny.docs.plus,app://tinydocy",
        // 8 MiB per document (owner, 2026-12-08, #511): room for long
        // documents and for the history paste-and-clear cycles leave behind.
        // The frame and outbound buffer caps follow it (HOCUS_MAX_PAYLOAD_BYTES
        // and HOCUS_BACKPRESSURE_LIMIT_BYTES default from it), so a client
        // can send or receive a whole document in one frame.
        MAX_DOC_SIZE_BYTES: "8388608",
        // The memory budget: every loaded document together holds at most
        // 32 MiB encoded (stored plus pending). Past it, loading another
        // document and edits that add content are refused with
        // `server_busy` (deletions pass; the tab list and Playground are
        // outside it). Hocus spends about 60x a document's encoded size on
        // ordinary text and about 130x on a hostile shape, so 32 MiB is
        // about 2-4 GiB of RSS at worst. A tunable: size it to the host's
        // free RAM, and lower it if Hocus grows too large
        // (docs/operations/abuse-guardrails-runbook.md).
        HOCUS_MAX_LOADED_DOC_BYTES: "33554432",
        // Sockets per IP, counted at upgrade before any auth (default 3x
        // WS_CONNECTION_LIMIT, 30). Bun holds a whole frame, up to the
        // frame cap (8.06 MiB), before Hocus sees it, so each socket can
        // pin one. A browser tab multiplexes every document on one socket;
        // each /s/ page and each live document open in the desktop app opens
        // one more. 12 covers a person with many tabs, while the connection
        // limits (10 sandbox and 10 share documents per IP) bound what they
        // can open anyway.
        WS_SOCKETS_PER_IP: "12",
        // Rewrites stored legacy highlight colours to tokens on load. Safe
        // since release N tabs are gone (on in production from 2026-11-15).
        HOCUS_REWRITE_LEGACY_HIGHLIGHTS: "1",
        // Live shares (P4.2), their images (P4.4d; the purge's asset sweep
        // cleans up after them) and comments in them (P4.9-P4.11). The web
        // side is NEXT_PUBLIC_SHARES and NEXT_PUBLIC_COMMENTS in
        // deploy/production.env. `readonly` keeps what exists and refuses
        // new writes; `off` turns each off again. Images stay readonly (no
        // uploads; owner, 2026-12-03): no shipped web client uploads them,
        // so `on` would only serve scripted clients as image hosting.
        HOCUS_SHARES: "on",
        HOCUS_ASSETS: "readonly",
        HOCUS_COMMENTS: "on",
        // Origins allowed to call the share endpoints from a browser (CORS):
        // the /s/ page and the web library, both on this site's origin until
        // LIBRARY_HOST is set (then add https://<LIBRARY_HOST>). The desktop
        // app calls them from its main process, which sends no Origin.
        HOCUS_SHARE_ORIGINS: "https://tiny.docs.plus",
        ...adminEnv,
      },
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "256M",
    },
    {
      // Deletes documents idle for RETENTION_DAYS and expired tombstones,
      // then share asset files no share references any more (after
      // ASSET_UNREFERENCED_GRACE_HOURS).
      name: "editor-purge",
      cwd: __dirname,
      script: "bun",
      args: "scripts/purge-retention.ts",
      env: {
        NODE_ENV: "production",
        ...storageEnv,
        // dry-run logs what it would delete and changes nothing; on backs
        // the database up to backups/ (dated copies kept 14 days, the first
        // one forever), then deletes; off skips.
        // On since 2026-11-22, after four daily dry runs (2026-11-19..22)
        // each listed the same 2 idle documents. Set dry-run or off here to
        // stop purging.
        PURGE_MODE: "on",
        // Exact document names the purge never deletes or tombstones: the
        // showcase (docs/operations/showcase-seed.md "Retention"), which
        // nobody edits. Print another namespace's line with
        // `bun run seed:showcase --print-ids --namespace <name>`.
        PURGE_KEEP_DOCUMENTS: [
          "505b43f2-9a90-8a55-ba68-7bcb62f78cd0", // launch-plan
          "799a0dc3-6242-8afa-8d5e-e59dcf78325c", // product-spec
          "139833d0-c00c-85c3-89ed-7b09ff8a3d35", // field-research
          "3f913e55-1eab-8995-90c9-42d78800f3dc", // sync-design
          "e7b2db64-adba-8be3-a20c-9645288adb6b", // weekly-sync
          "8c472447-3990-8a7e-a2cb-dc4a87c398b2", // roadmap
          "c1173ee7-e96e-8080-b175-63253df7ed0a", // field-guide-fa
          "9887afc1-2b7f-87af-9879-6db81c651713", // retrospective
        ].join(","),
      },
      cron_restart: "17 3 * * *",
      autorestart: false,
      instances: 1,
      exec_mode: "fork",
      watch: false,
    },
  ],
};
