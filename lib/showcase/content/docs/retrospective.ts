import { type ShowcaseDoc, showcaseHref } from "@/lib/showcase/types";

import {
  bold,
  color,
  diagram,
  doc,
  h,
  highlight,
  italic,
  li,
  link,
  p,
  pWith,
  quote,
  size,
  strike,
  t,
  task,
  tasks,
  ul,
} from "../blocks";
import { IDS, SLUGS } from "../ids";

const ID = IDS.retrospective;
const TITLE = "Beta retrospective";

const FEEDBACK = `pie title Beta feedback by theme (1,146 notes)
  "Walks and routes" : 38
  "Identification" : 27
  "Offline and sync" : 21
  "Everything else" : 14`;

const WEEKLY = `xychart-beta
  title "Sightings per week"
  x-axis [W1, W2, W3, W4, W5, W6, W7, W8, W9, W10]
  y-axis "Sightings" 0 --> 1500
  bar [420, 610, 780, 890, 1010, 1080, 1150, 1240, 1300, 1380]`;

export function retrospective(): ShowcaseDoc {
  return {
    slug: SLUGS.retrospective,
    title: TITLE,
    content: doc(
      h(1, ID.title, TITLE),
      pWith(
        { textAlign: "center" },
        t("412 walkers · 9,860 sightings · 10 weeks", size("xl"), bold),
      ),
      pWith(
        { textAlign: "center" },
        t(
          "14 September to 22 November 2026. Written together on 26 November.",
          size("sm"),
          color("gray"),
        ),
      ),

      h(2, ID.well, "What went well"),
      ul(
        li(
          p(
            t("Walks, not lookups.", highlight("green")),
            " The walk card turned a reference app into something people did on a Sunday.",
          ),
        ),
        li(
          p(
            "Sightings grew every week, even after most walkers turned reminders off.",
          ),
        ),
        li(
          p(
            "Weekly research summaries kept the whole team close to real walkers.",
          ),
        ),
      ),

      h(2, ID.hard, "What was hard"),
      ul(
        li(
          p(
            t("Lost sightings in parks.", color("red")),
            " Roughly one in twenty uploads failed in week 3. Fixed for 1.0 by the ",
            t(
              "new sync design",
              link(showcaseHref(SLUGS.syncDesign, IDS.syncDesign.decision)),
            ),
            ".",
          ),
        ),
        li(
          p(
            t("Look-alike trees.", color("orange")),
            " Willows and cherries made up most of the wrong answers.",
          ),
        ),
      ),

      h(2, ID.change, "What we’d change"),
      ul(
        li(
          p(
            t("Add leaderboards to keep people coming back", strike),
            " — we tried it in week 4 and walks got shorter.",
          ),
        ),
        li(p("Recruit teachers earlier; school walks came up late.")),
        li(p("Write the Persian guide alongside the English, not after it.")),
      ),
      quote(
        p(
          "“People didn’t want reminders. They wanted ",
          t("a reason to go outside", italic),
          ".” — Priya",
        ),
      ),

      h(2, ID.themes, "Feedback by theme"),
      diagram(FEEDBACK),

      h(2, ID.weekly, "Sightings per week"),
      diagram(WEEKLY),

      h(2, ID.actions, "Actions"),
      tasks(
        task(
          true,
          p(
            "Move offline sync up the ",
            t(
              "roadmap",
              link(showcaseHref(SLUGS.roadmap, IDS.roadmap.quarters)),
            ),
          ),
        ),
        task(true, "Drop leaderboards from 1.0"),
        task(false, "Group look-alike trees into one entry with a comparison"),
        task(false, "Start teacher interviews in January"),
      ),

      h(2, ID.thanks, "Thank you"),
      p(
        "To every beta walker, and especially the 24 who sat down with us for an interview: Thimbleleaf 1.0 is your walk as much as ours. See you on ",
        t(
          "21 March",
          link(showcaseHref(SLUGS.launchPlan, IDS.launchPlan.keyDates)),
        ),
        ".",
      ),
      pWith({ textAlign: "right" }, t("— The Thimbleleaf team", italic)),
      p(
        "Questions about the beta data: ",
        t("research@example.com", link("mailto:research@example.com")),
      ),
    ),
    comments: [
      {
        quote: "we tried it in week 4 and walks got shorter",
        author: "ama",
        body: "Worth a sentence in the press kit? People ask about leaderboards a lot.",
        replies: [
          {
            author: "maya",
            body: "Yes, framed as what we learned, not as a dig at anyone.",
          },
        ],
        resolved: true,
      },
      {
        quote: "Recruit teachers earlier",
        author: "leila",
        body: "I have four teachers from the survey who said they’d talk to us.",
      },
    ],
  };
}
