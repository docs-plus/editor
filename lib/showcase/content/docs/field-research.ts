import { type ShowcaseDoc, showcaseHref } from "@/lib/showcase/types";

import {
  bold,
  codeBlock,
  diagram,
  doc,
  h,
  highlight,
  italic,
  li,
  link,
  p,
  quote,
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

const ID = IDS.fieldResearch;
const TITLE = "Field research: how people walk with trees";

const REASONS = `pie title Why walkers opened Thimbleleaf (n = 318)
  "A walk I was already taking" : 46
  "Curious about one tree" : 27
  "Out with children" : 17
  "School or club" : 10`;

const FOCUS = `quadrantChart
  title What to build first
  x-axis Little effort --> Lots of effort
  y-axis Rarely asked for --> Often asked for
  quadrant-1 Plan it
  quadrant-2 Build now
  quadrant-3 Maybe later
  quadrant-4 Skip
  Offline walks: [0.35, 0.9]
  Weekly tree card: [0.2, 0.75]
  Step-free routes: [0.45, 0.62]
  Shared walks: [0.8, 0.55]
  Leaderboards: [0.55, 0.12]`;

const ANALYSIS = `from collections import Counter

reasons = Counter(row["reason"] for row in survey)
for reason, count in reasons.most_common():
    print(f"{reason:<32} {count / len(survey):.0%}")`;

export function fieldResearch(): ShowcaseDoc {
  return {
    slug: SLUGS.fieldResearch,
    title: TITLE,
    content: doc(
      h(1, ID.title, TITLE),
      p(
        "Leila Ahmadi, with Priya Raman. Fieldwork from 14 September to 22 November 2026, during the beta. Three findings shaped the ",
        t(
          "1.0 plan",
          link(showcaseHref(SLUGS.launchPlan, IDS.launchPlan.goals)),
        ),
        "; the rest is here for later.",
      ),

      h(2, ID.method, "Method"),
      ul(
        li(
          p(t("24 interviews", bold), " of 45 minutes, half of them on video."),
        ),
        li(
          p(
            t("6 accompanied walks", bold),
            " in Riverside and Old Town, one hour each.",
          ),
        ),
        li(p(t("A survey", bold), " answered by 318 of the 412 beta walkers.")),
      ),

      h(2, ID.findings, "Findings"),
      h(3, ID.walking, "People walk first and identify second"),
      p(
        "Almost half of the walkers opened the app on a walk they were already taking. Identification was a reason to stop, not the reason to go out.",
      ),
      diagram(REASONS),
      p(t("From interview 14, a commuter in Riverside:", bold)),
      p("Leila: When do you open Thimbleleaf?"),
      // A reply indented as the editor's Tab does it (two spaces).
      p(
        "  Walker: On the walk home, mostly. In the morning I’m late, so I just look.",
      ),
      quote(
        p(
          "“I started taking the long way to the bus stop. There’s a lime tree there I say hello to now.”",
        ),
      ),
      quote(
        p(
          "“My daughter keeps the leaves. We’ve got a whole shoebox… I didn’t know there were that many kinds of maple.”",
        ),
      ),

      h(3, ID.notifications, "Reminders wear out fast"),
      p(
        t(
          "71% of interviewees turned notifications off within the first week.",
          highlight("yellow"),
        ),
        " The ones who kept them on had chosen the time themselves. A card waiting on the home screen did better than any reminder.",
      ),

      h(3, ID.offline, "Offline matters more than we thought"),
      p(
        "Parks have the worst signal in the city, and that’s where most trees are. Twelve of the 24 interviewees mentioned losing a sighting, unprompted. ",
        t(
          "See how the sync design answers this",
          link(showcaseHref(SLUGS.syncDesign, IDS.syncDesign.context)),
        ),
        ".",
      ),

      h(2, ID.survey, "Survey results"),
      table(
        tr(
          th("Statement"),
          th("Agree", { align: "right" }),
          th("Neutral", { align: "right" }),
          th("Disagree", { align: "right" }),
        ),
        tr(
          td("Walks were the right length"),
          td("74%", { align: "right" }),
          td("18%", { align: "right" }),
          td("8%", { align: "right" }),
        ),
        tr(
          td("I could identify trees without help"),
          td("61%", { align: "right" }),
          td("22%", { align: "right" }),
          td("17%", { align: "right" }),
        ),
        tr(
          td("I’d recommend Thimbleleaf to a friend"),
          td(t("83%", bold), { align: "right" }),
          td("12%", { align: "right" }),
          td("5%", { align: "right" }),
        ),
      ),

      h(2, ID.focus, "Where to focus"),
      p(
        "We plotted every request by how often it came up and how much work it is. ",
        t("Offline walks", highlight("green")),
        " and the ",
        t("weekly tree card", highlight("blue")),
        " are wanted and within reach; ",
        t("leaderboards", highlight("gray")),
        " are neither.",
      ),
      diagram(FOCUS),

      h(2, ID.analysis, "How we counted"),
      p(
        "The survey export has one row per walker who answered. This is the whole analysis behind the “why walkers opened Thimbleleaf” chart, so anyone can re-run it:",
      ),
      codeBlock("python", ANALYSIS),

      h(2, ID.next, "Next steps"),
      tasks(
        task(true, "Share the findings at the weekly sync"),
        task(true, "Hand the offline quotes to Tomás"),
        task(
          false,
          p("Interview five teachers about ", t("school walks", italic)),
        ),
        task(false, "Ask the next group about night walks"),
      ),
    ),
    comments: [
      {
        quote: "Parks have the worst signal in the city",
        author: "tomas",
        body: "This is the most useful sentence I’ve read all quarter. It’s going straight into the sync design.",
        replies: [
          {
            author: "leila",
            body: "Twelve of the 24 said it without being asked. I’ve added the count.",
          },
        ],
      },
      {
        quote:
          "A card waiting on the home screen did better than any reminder.",
        author: "priya",
        body: "Can I quote this in the design review?",
        replies: [{ author: "leila", body: "Please do." }],
        resolved: true,
      },
    ],
  };
}
