import { type ShowcaseDoc, showcaseHref } from "@/lib/showcase/types";

import {
  bold,
  chip,
  diagram,
  doc,
  embed,
  h,
  highlight,
  hr,
  italic,
  li,
  link,
  ol,
  p,
  size,
  strike,
  t,
  table,
  task,
  tasks,
  td,
  th,
  tr,
  ul,
} from "../blocks";
import { IDS, SLUGS } from "../ids";
import { EMBEDS } from "../media";

const ID = IDS.launchPlan;
const TITLE = "Thimbleleaf 1.0 launch plan";

const docLink = (text: string, href: string) => t(text, link(href));

const TIMELINE = `gantt
  title Road to 1.0
  dateFormat YYYY-MM-DD
  axisFormat %d %b
  section Product
  Beta                   :done, beta, 2026-09-14, 2026-11-22
  Walks polish           :active, polish, 2026-11-23, 2027-01-15
  Offline sync v2        :sync, 2026-12-01, 2027-01-29
  section Content
  Species entries        :active, species, 2026-11-02, 2027-02-05
  Persian guide review   :fa, 2027-01-11, 2027-02-19
  section Launch
  Store review           :store, 2027-02-22, 10d
  Launch walks           :milestone, launch, 2027-03-21, 0d`;

export function launchPlan(): ShowcaseDoc {
  return {
    slug: SLUGS.launchPlan,
    title: TITLE,
    content: doc(
      h(1, ID.title, TITLE),
      p(
        "Thimbleleaf 1.0 ships on ",
        t("Sunday 21 March 2027", bold),
        ", the first weekend of spring. This page is the hub: every plan, note and decision for the launch links from here, and each owner keeps their own section current.",
      ),
      p(
        t("Status: ", bold),
        t("on track", highlight("green")),
        ". The beta closed on 22 November with ",
        t("412 walkers", size("lg")),
        " and 9,860 sightings.",
      ),

      h(2, ID.why, "Why we’re launching"),
      p(
        "In the beta, people didn’t open Thimbleleaf to look trees up. They opened it to ",
        t("go for a walk", italic),
        ", and learned a tree or two on the way. 1.0 leans into that: walks first, identification second. The ",
        docLink(
          "field research",
          showcaseHref(SLUGS.fieldResearch, IDS.fieldResearch.walking),
        ),
        " has the details.",
      ),

      h(2, ID.goals, "Goals"),
      ol(
        li(
          p(
            "Reach ",
            t("5,000 weekly walkers", bold),
            " (people, not walks) by the end of April 2027.",
          ),
        ),
        li(
          p(
            "Keep identification accuracy above ",
            t("92%", bold),
            " on the launch species list.",
          ),
        ),
        li(
          p(
            "Ship the ",
            docLink("Persian field guide", showcaseHref(SLUGS.fieldGuideFa)),
            " alongside the English one.",
          ),
        ),
      ),
      h(3, ID.nonGoals, "Not in 1.0"),
      ul(
        li(
          p(
            t("Accounts and profiles", strike),
            " — walks stay anonymous; nothing to sign up for.",
          ),
        ),
        li(
          p(
            t("Leaderboards", strike),
            " — the beta showed they turn walks into errands.",
          ),
        ),
      ),

      h(2, ID.owners, "Owners"),
      table(
        tr(th("Area"), th("Owner"), th("Where it lives")),
        tr(
          td("Product and scope"),
          td("Maya Okafor"),
          td(docLink("Product spec: Walks", showcaseHref(SLUGS.productSpec))),
        ),
        tr(
          td("Walk card design"),
          td("Priya Raman"),
          td(docLink("Product spec: Walks", showcaseHref(SLUGS.productSpec))),
        ),
        tr(
          td("Offline sync"),
          td("Tomás Herrera"),
          td(
            docLink(
              "Design note: offline sightings sync",
              showcaseHref(SLUGS.syncDesign),
            ),
          ),
        ),
        tr(
          td("Research and translation"),
          td("Leila Ahmadi"),
          td(docLink("Field research", showcaseHref(SLUGS.fieldResearch))),
        ),
        tr(
          td("Species entries"),
          td("Jonah Becker"),
          td(docLink("Weekly sync", showcaseHref(SLUGS.weeklySync))),
        ),
        tr(
          td("Launch walks and press"),
          td("Ama Mensah"),
          td(
            docLink(
              "Key dates",
              showcaseHref(SLUGS.launchPlan, IDS.launchPlan.keyDates),
            ),
          ),
        ),
      ),

      h(2, ID.timeline, "Timeline"),
      diagram(TIMELINE),
      h(3, ID.keyDates, "Key dates"),
      ul(
        li(
          p(t("15 January", bold), " — walks polish complete; design freeze."),
        ),
        li(
          p(
            t("5 February", bold),
            " — all 180 species entries written and photographed.",
          ),
        ),
        li(p(t("22 February", bold), " — builds go to store review.")),
        li(
          p(
            t("21 March", bold),
            " — launch walks in Riverside, Harbourview and Old Town.",
          ),
        ),
      ),

      h(2, ID.checklist, "Launch checklist"),
      tasks(
        task(true, "Close the beta and export the feedback"),
        task(
          true,
          "Agree the launch species list: 180 species across three neighbourhoods",
        ),
        task(
          false,
          p("Offline sync ready for review"),
          tasks(
            task(
              true,
              p(
                "Conflict rules agreed (",
                docLink(
                  "see the design note",
                  showcaseHref(SLUGS.syncDesign, IDS.syncDesign.conflicts),
                ),
                ")",
              ),
            ),
            task(false, "Battery test on three older phones"),
          ),
        ),
        task(false, "Persian guide proofread by two native speakers"),
        task(false, "Press kit and store screenshots"),
      ),

      h(2, ID.film, "Launch film"),
      p(
        "Ama’s launch film is a ninety-second walk down one street, told through its trees. Until the storyboard is done, these are the references: open movies a small team made and shared, which is the spirit we want.",
      ),
      embed("youtube", EMBEDS.sintel.src, {
        caption: `Light and weather. ${EMBEDS.sintel.credit}`,
      }),
      embed("vimeo", EMBEDS.bigBuckBunny.src, {
        caption: `The meadow and its trees. ${EMBEDS.bigBuckBunny.credit}`,
      }),
      p(
        "Temp music until the score arrives. It’s openly licensed, so the credit goes in the end titles:",
      ),
      embed("spotify", EMBEDS.somewhereSunny.src, {
        caption: EMBEDS.somewhereSunny.credit,
        // Spotify's compact player for a single track.
        height: 152,
      }),

      h(2, ID.risks, "Risks"),
      p(
        "Each risk has an owner and a plan. Likelihood is marked ",
        t("high", highlight("red")),
        ", ",
        t("medium", highlight("orange")),
        " or ",
        t("low", highlight("green")),
        ".",
      ),
      h(3, ID.riskSync, "Offline sync slips"),
      p(
        t("medium", highlight("orange")),
        " Sync v2 touches every sighting. If it isn’t stable by 29 January, we launch on v1, which works, just with slower uploads.",
      ),
      h(4, ID.riskSyncPlan, "Plan"),
      p(
        "Roll out to 10% of beta devices first and watch the upload error rate for a week. Tomás owns the go/no-go on 1 February.",
      ),
      h(3, ID.riskSpecies, "Species photos arrive late"),
      p(
        t("low", highlight("green")),
        " Winter makes leaves scarce, but most launch species already have late-summer and autumn photos from the beta.",
      ),
      h(4, ID.riskSpeciesPlan, "Plan"),
      p(
        "Jonah keeps a short list of entries that can launch with bark and silhouette photos only.",
      ),

      hr,
      h(2, ID.related, "Related documents"),
      p(
        "New to the project? Start with ",
        chip(showcaseHref(SLUGS.productSpec), "Product spec: Walks"),
        ", then read ",
        chip(
          showcaseHref(SLUGS.syncDesign),
          "Design note: offline sightings sync",
        ),
        " for how sightings travel, and ",
        chip(showcaseHref(SLUGS.retrospective), "Beta retrospective"),
        " for what the beta taught us.",
      ),
    ),
    comments: [
      {
        quote: "5,000 weekly walkers",
        author: "tomas",
        body: "Unique walkers or walks? The beta dashboard counts walks.",
        replies: [
          {
            author: "maya",
            body: "Unique walkers. I’ve made that explicit in the goals.",
          },
        ],
        resolved: true,
      },
      {
        quote: "Persian guide proofread by two native speakers",
        author: "leila",
        body: "Two volunteers from the beta community said yes for January.",
        replies: [
          {
            author: "ama",
            body: "Lovely. I’ll send them the thank-you pack too.",
          },
        ],
      },
    ],
  };
}
