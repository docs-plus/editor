import { type ShowcaseDoc, showcaseHref } from "@/lib/showcase/types";

import {
  bold,
  color,
  diagram,
  doc,
  embed,
  h,
  li,
  link,
  p,
  strike,
  t,
  table,
  td,
  th,
  tr,
  ul,
} from "../blocks";
import { IDS, SLUGS } from "../ids";
import { EMBEDS } from "../media";

const ID = IDS.roadmap;
const TITLE = "Roadmap 2027";

const THEMES = `mindmap
  root((Thimbleleaf 2027))
    Walks
      Seasonal walks
      Shared walks
    Guides
      Persian
      Spanish
      Arabic
    Schools
      Lesson plans
      Class walks
    Quality
      Access audit
      Offline first`;

const MILESTONES = `timeline
  title 2027 milestones
  Q1 : 1.0 launch walks : Persian guide
  Q2 : Seasonal walks : Spanish guide
  Q3 : Shared walks : Arabic guide : Class walks
  Q4 : Volunteer guides : Access audit`;

const GROWTH = `xychart-beta
  title "Weekly walkers, target (thousands)"
  x-axis [Mar, Apr, May, Jun, Jul, Aug, Sep, Oct, Nov, Dec]
  y-axis "Walkers (k)" 0 --> 20
  bar [2, 5, 7, 9, 11, 12, 13, 14, 15, 16]
  line [2, 5, 7, 9, 11, 12, 13, 14, 15, 16]`;

const DISCOVERY = `sankey-beta
Home screen card,Planned walk,48
Home screen card,Browsed trees,22
Shared link,Planned walk,18
Shared link,Browsed trees,12
Planned walk,Finished walk,52
Planned walk,Left early,14
Browsed trees,Planned walk,9`;

const QUALITY = `radar-beta
  title Quality bar for 1.0
  axis Offline, Speed, Accuracy, Access, Battery
  curve Beta{3, 3, 4, 2, 3}
  curve Launch{5, 4, 4, 4, 4}`;

export function roadmap(): ShowcaseDoc {
  return {
    slug: SLUGS.roadmap,
    title: TITLE,
    content: doc(
      h(1, ID.title, TITLE),
      p(
        "What comes after the ",
        t("1.0 launch", link(showcaseHref(SLUGS.launchPlan))),
        ". The roadmap is a promise about direction, not dates: we review it at the start of each quarter.",
      ),

      h(2, ID.themes, "Themes"),
      diagram(THEMES),

      h(2, ID.quarters, "Quarter by quarter"),
      table(
        tr(
          th("Theme"),
          th("Q1", { align: "center" }),
          th("Q2", { align: "center" }),
          th("Q3", { align: "center" }),
          th("Q4", { align: "center" }),
        ),
        tr(
          td(t("Walks", bold)),
          td(t("1.0 launch", color("teal"))),
          td("Seasonal walks"),
          td("Shared walks with friends", { colspan: 2, align: "center" }),
        ),
        tr(
          td(t("Guides", bold)),
          td("English, Persian"),
          td("Spanish"),
          td("Arabic"),
          td("Volunteer guides"),
        ),
        tr(
          td(t("Schools", bold)),
          td("Teacher interviews"),
          td("Lesson plans"),
          td("Class walks"),
          td("Access audit", { rowspan: 2, align: "center" }),
        ),
        tr(
          td(t("Quality", bold)),
          td("Offline sync v2"),
          td("Faster photo matching"),
          td("Battery budget"),
        ),
      ),

      h(2, ID.milestones, "Milestones"),
      diagram(MILESTONES),

      h(2, ID.growth, "Growth targets"),
      p(
        "The launch goal is 5,000 weekly walkers by the end of April. After that we aim for steady growth, not spikes:",
      ),
      diagram(GROWTH),

      h(2, ID.discovery, "How people find a walk"),
      p("From the last four weeks of the beta, per hundred visits:"),
      diagram(DISCOVERY),
      p(
        "Shared links are the growth bet for 2027. The post we want walkers to share is one photo and one line, like the example X uses in its own docs:",
      ),
      embed("x", EMBEDS.sunsetPost.src, { caption: EMBEDS.sunsetPost.credit }),

      h(2, ID.quality, "Quality bar"),
      diagram(QUALITY),

      h(2, ID.notPlanned, "Not on the roadmap"),
      ul(
        li(p(t("Leaderboards and streaks", strike), " — see the research.")),
        li(p(t("A web version of walks", strike), " — walks happen outside.")),
        li(
          p(
            t("Paid walks", strike),
            " — Thimbleleaf stays free for walkers and schools.",
          ),
        ),
      ),
    ),
  };
}
