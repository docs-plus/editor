import { type ShowcaseDoc, showcaseHref } from "@/lib/showcase/types";

import {
  bold,
  br,
  code,
  codeBlock,
  color,
  diagram,
  doc,
  h,
  italic,
  li,
  link,
  ol,
  p,
  t,
  ul,
} from "../blocks";
import { IDS, SLUGS } from "../ids";

const ID = IDS.syncDesign;
const TITLE = "Design note: offline sightings sync";

const FLOW = `sequenceDiagram
  participant W as Walker's phone
  participant Q as Local queue
  participant S as Sightings API
  W->>Q: Save sighting (offline)
  Note over Q: Kept until the server accepts it
  Q->>S: Upload batch of 50
  S-->>Q: Accepted ids
  Q->>Q: Mark accepted as synced
  S-->>W: Walk summary updated`;

const MODEL = `erDiagram
  WALK ||--o{ SIGHTING : records
  SPECIES ||--o{ SIGHTING : "seen as"
  SIGHTING ||--o| CORRECTION : "superseded by"`;

const SCHEMA = `CREATE TABLE sightings (
  id          TEXT PRIMARY KEY,  -- made on the phone
  walk_id     TEXT NOT NULL,
  species_id  TEXT NOT NULL,
  seen_at     TEXT NOT NULL,     -- ISO 8601
  lat         REAL NOT NULL,
  lng         REAL NOT NULL,
  synced_at   TEXT               -- NULL until accepted
);

CREATE INDEX sightings_unsynced
  ON sightings (seen_at) WHERE synced_at IS NULL;`;

const LOOP = `export async function flushSightings(
  store: SightingStore,
  api: SightingsApi,
): Promise<number> {
  const pending = await store.unsynced({ limit: 50 });
  if (pending.length === 0) return 0;

  const { accepted } = await api.upload(pending);
  await store.markSynced(accepted, new Date().toISOString());
  return accepted.length;
}`;

const PAYLOAD = `{
  "walkId": "walk_7f3k2",
  "sightings": [
    {
      "id": "s_01hz8q4m",
      "speciesId": "platanus-orientalis",
      "seenAt": "2026-11-21T09:42:10Z",
      "lat": 51.5072,
      "lng": -0.1276
    }
  ]
}`;

const SIGHTING_STATES = `stateDiagram-v2
  [*] --> Saved
  Saved --> Uploading: online
  Uploading --> Synced: accepted
  Uploading --> Saved: failed, retry later
  Synced --> Superseded: correction saved
  Synced --> [*]`;

const ROLLOUT = `# Turn sync v2 on for 10% of devices, then watch uploads for a week.
thimble flags set sync.v2 --rollout 10
thimble metrics watch sync.upload.errors --window 15m`;

const CONFIG = `- SYNC_BATCH_SIZE=200
+ SYNC_BATCH_SIZE=50
+ SYNC_RETRY_MAX_MS=300000`;

export function syncDesign(): ShowcaseDoc {
  return {
    slug: SLUGS.syncDesign,
    title: TITLE,
    content: doc(
      h(1, ID.title, TITLE),
      p(
        t("Author: ", bold),
        "Tomás Herrera",
        br,
        t("Reviewers: ", bold),
        "Maya Okafor, Priya Raman",
        br,
        t("Status: ", bold),
        t("In review", color("orange")),
      ),

      h(2, ID.context, "Context"),
      p(
        "Walkers lose sightings in parks, where the signal is worst (",
        t(
          "field research",
          link(showcaseHref(SLUGS.fieldResearch, IDS.fieldResearch.offline)),
        ),
        "). v1 uploads each sighting as it’s saved and drops it after three failed tries. That was fine on streets and is not fine under trees.",
      ),

      h(2, ID.decision, "Decision"),
      p(
        "Sightings become ",
        t("append-only events", bold),
        " in a local queue. The phone never edits or deletes one; a correction is a new event that supersedes the old. Uploads are idempotent, so retrying is always safe.",
      ),

      h(2, ID.flow, "How a sighting travels"),
      diagram(FLOW),

      h(2, ID.model, "Data model"),
      diagram(MODEL),
      p(
        "The local table is plain SQLite. ",
        t("synced_at", code),
        " stays empty until the server accepts the sighting, and a partial index keeps the queue cheap to read:",
      ),
      codeBlock("sql", SCHEMA),

      h(2, ID.loop, "The sync loop"),
      p(
        "One function, called when the phone comes back online and every five minutes while a walk is open:",
      ),
      codeBlock("typescript", LOOP),
      h(3, ID.payload, "Upload payload"),
      codeBlock("json", PAYLOAD),
      h(3, ID.conflicts, "Conflict rules"),
      ol(
        li(
          p(
            "The server keeps the first copy of an id and ignores repeats, so a retried batch never duplicates a sighting.",
          ),
        ),
        li(
          p(
            "A correction wins over the sighting it supersedes, whatever the clocks say.",
          ),
        ),
        li(
          p(
            "Two corrections of one sighting: the later ",
            t("seenAt", code),
            " wins, and both stay in the history.",
          ),
        ),
      ),
      diagram(SIGHTING_STATES),

      h(2, ID.rollout, "Rollout"),
      codeBlock("bash", ROLLOUT),
      p(
        "Smaller batches upload faster on a weak signal, and retries back off to five minutes at most:",
      ),
      codeBlock("diff", CONFIG),

      h(2, ID.questions, "Open questions"),
      ul(
        li(
          p(
            "How long do we keep synced sightings on the phone? ",
            t("Proposal: 30 days.", italic),
          ),
        ),
        li(
          p(
            "Does the battery test pass on the oldest phone we support? (",
            t(
              "launch checklist",
              link(showcaseHref(SLUGS.launchPlan, IDS.launchPlan.checklist)),
            ),
            ")",
          ),
        ),
      ),
    ),
    comments: [
      {
        quote: "a correction is a new event that supersedes the old",
        author: "maya",
        body: "So a walker can still fix a wrong species after the walk? That was the top request in the beta.",
        replies: [
          {
            author: "tomas",
            body: "Yes, any time. The fix is its own event; see the conflict rules.",
          },
        ],
        resolved: true,
      },
      {
        quote: "Proposal: 30 days.",
        author: "priya",
        body: "Walk summaries link back to sightings. Could we keep sightings for a year and clear only the leaf photos after 30 days?",
      },
    ],
  };
}
