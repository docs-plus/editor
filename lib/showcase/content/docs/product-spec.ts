import { type ShowcaseDoc, showcaseHref } from "@/lib/showcase/types";

import {
  audio,
  bold,
  br,
  color,
  diagram,
  doc,
  h,
  highlight,
  image,
  italic,
  li,
  link,
  listWith,
  ol,
  p,
  pWith,
  quote,
  size,
  sub,
  sup,
  t,
  table,
  td,
  th,
  tr,
  ul,
  underline,
  video,
  wrap,
} from "../blocks";
import { IDS, SLUGS } from "../ids";
import { BUNDLED_MEDIA } from "../media";

const ID = IDS.productSpec;
const TITLE = "Product spec: Walks";

const IDENTIFY_FLOW = `flowchart LR
  Spot([Spot a tree]) --> Leaf{Leaf in reach?}
  Leaf -->|Yes| Photo[Photograph the leaf]
  Leaf -->|No| Bark[Photograph bark and shape]
  Photo --> Match[Match against the walk's species]
  Bark --> Match
  Match --> Sure{Confident?}
  Sure -->|Yes| Save([Save the sighting])
  Sure -->|No| Ask[Show the two closest trees]
  Ask --> Save`;

const WALK_STATES = `stateDiagram-v2
  [*] --> Planned
  Planned --> Walking: start
  Walking --> Paused: phone locked
  Paused --> Walking: resume
  Walking --> Finished: last stop
  Finished --> Synced: back online
  Synced --> [*]`;

/** The summary's first column, narrowed with the table's resize handle. */
const AREA_COLUMN = { colwidth: [120] };

export function productSpec(): ShowcaseDoc {
  return {
    slug: SLUGS.productSpec,
    title: TITLE,
    content: doc(
      h(1, ID.title, TITLE),
      p(
        t("Owner: ", bold),
        "Maya Okafor",
        br,
        t("Status: ", bold),
        t("Approved for 1.0", color("green")),
        br,
        t("Last updated: ", bold),
        "30 November 2026",
      ),

      h(2, ID.problem, "Problem"),
      p(
        "Most tree apps are built for looking things up. Our beta walkers wanted something gentler: a short walk with a few trees worth meeting, and no homework afterwards. A walk should take ",
        t("twenty to forty minutes", underline),
        " and introduce three to five trees.",
      ),
      quote(
        p(
          "“I don’t need to know every tree. I want to know the three on my way to work.”",
        ),
        pWith({ textAlign: "right" }, "— Beta walker, week 6"),
      ),

      h(2, ID.audience, "Who it’s for"),
      ul(
        li(
          p(t("Commuters", bold), " who pass the same trees twice a day."),
          ul(li("They want one new tree a week, not a course.")),
        ),
        li(
          p(t("Parents", bold), " on weekend walks with children."),
          ul(
            li("Short stops, big leaves, something to collect."),
            li("Every walk works with a buggy."),
          ),
        ),
        li(
          p(
            t("Teachers", bold),
            " planning a lesson in the park across the road.",
          ),
        ),
      ),

      h(2, ID.requirements, "Requirements"),
      p(
        "Requirements are numbered straight through the three stages of a walk, so requirement 4 means the same thing in every review.",
      ),
      h(3, ID.planning, "Planning a walk"),
      ol(
        li("Suggest three walks within fifteen minutes of where you are."),
        li("Show each walk’s length, stops and the trees you’ll meet."),
      ),
      h(4, ID.routes, "Route suggestions"),
      p(
        "Routes come from the city’s open street-tree inventory, filtered to the ",
        t("180 launch species", bold),
        ". We prefer quiet streets and paths through parks over the shortest route.",
      ),
      h(5, ID.routeAccess, "Accessibility"),
      p(
        "Every suggested route lists step-free access, benches and public toilets on the way. Routes with steps say so before you start, never halfway round.",
      ),
      h(6, ID.nightWalks, "Open question: night walks"),
      p(
        t(
          "Lit streets only, or not at all in 1.0? Leila is asking the next interview group.",
          italic,
        ),
      ),

      h(3, ID.during, "During a walk"),
      listWith(
        "orderedList",
        { start: 3 },
        li("Identify a tree offline, from a leaf or from its bark and shape."),
        li("Keep the screen awake only while the walk card is open."),
      ),
      image({
        src: BUNDLED_MEDIA.wireframe.src,
        alt: "Wireframe of the walk card: the route’s stops on the left, the walk title and a three-item checklist on the right.",
        caption: BUNDLED_MEDIA.wireframe.credit,
        // Resized and wrapped left, as the media toolbar does.
        width: 240,
        height: 135,
        ...wrap("left"),
      }),
      p(
        "The walk card is the whole screen: the stops on one side, today’s trees and a short checklist on the other. Round three moves the checklist under the walk title, so a walker can tick a tree off with one thumb without covering the next stop. Stops stay in walking order, never alphabetical, and the next one is always at the top.",
      ),
      p(
        "Reaching a stop plays one soft chime, at most once a minute, and never when the phone is on silent:",
      ),
      audio(BUNDLED_MEDIA.arrivalChime.src, {
        caption: BUNDLED_MEDIA.arrivalChime.credit,
      }),
      p("Identifying a tree on the way follows one path:"),
      diagram(IDENTIFY_FLOW),

      h(3, ID.after, "After a walk"),
      listWith(
        "orderedList",
        { start: 5 },
        li("Show a summary of the trees you met, with one fact each."),
        li("Upload sightings when you’re back online; never lose one."),
      ),

      h(2, ID.summary, "Requirement summary"),
      table(
        tr(
          th("Area", AREA_COLUMN),
          th("Requirement"),
          th("Priority", { align: "center" }),
          th("In 1.0", { align: "center" }),
        ),
        tr(
          td("Planning", { rowspan: 2, ...AREA_COLUMN }),
          td("Three nearby walks"),
          td(t("Must", color("red")), { align: "center" }),
          td("Yes", { align: "center" }),
        ),
        tr(
          td("Step-free route details"),
          td(t("Must", color("red")), { align: "center" }),
          td("Yes", { align: "center" }),
        ),
        tr(
          td("Walking", AREA_COLUMN),
          td("Offline identification"),
          td(t("Must", color("red")), { align: "center" }),
          td("Yes", { align: "center" }),
        ),
        tr(
          td("After", AREA_COLUMN),
          td("Walk summary"),
          td(t("Should", color("orange")), { align: "center" }),
          td("Yes", { align: "center" }),
        ),
        tr(
          td(
            [
              t("Later: ", bold),
              "seasonal walks and shared walks with friends (",
              t("roadmap", link(showcaseHref(SLUGS.roadmap))),
              ").",
            ],
            // Spans the resized column, so its first width is that column's.
            { colspan: 4, colwidth: [120, 0, 0, 0] },
          ),
        ),
      ),

      h(2, ID.states, "Walk states"),
      diagram(WALK_STATES),

      h(2, ID.measures, "What the walk card shows"),
      p(
        "Each tree shows its canopy area in m",
        t("2", sup),
        " and the CO",
        t("2", sub),
        " it absorbs each year, both from the city’s open tree inventory",
        t("1", sup),
        ".",
      ),
      pWith(
        { textAlign: "justify" },
        t("1", sup),
        " Estimates, rounded, and labelled as estimates on the card. See ",
        t(
          "what walkers asked for",
          link(showcaseHref(SLUGS.fieldResearch, IDS.fieldResearch.findings)),
        ),
        " and the open data source at ",
        t("example.com/open-trees", link("https://example.com/open-trees")),
        ".",
      ),
      video(BUNDLED_MEDIA.dawnToDusk.src, {
        caption: BUNDLED_MEDIA.dawnToDusk.credit,
        width: 240,
        height: 135,
        ...wrap("right"),
      }),
      p(
        "The card follows the light. Its colours move from dawn to dusk with the local time, so the screen is bright enough at noon and never glares in the evening. Dark mode still wins when the phone asks for it.",
      ),
      p("Each tree family keeps one colour, on its map pin and in the guide:"),
      ul(
        li(
          p(
            t("Planes and sycamores", bold, color("brown")),
            ": bark that flakes",
          ),
        ),
        li(
          p(t("Limes and lindens", bold, color("yellow")), ": scented in June"),
        ),
        li(p(t("Willows and alders", bold, color("blue")), ": near water")),
        li(
          p(t("Lilacs and redbuds", bold, color("purple")), ": spring flowers"),
        ),
        li(
          p(
            t("Cherries and crab apples", bold, color("pink")),
            ": blossom first",
          ),
        ),
      ),
      p(
        "Walk badges use a highlight instead: ",
        t("step-free", highlight("teal")),
        ", ",
        t("bark and buds only", highlight("brown")),
        " for winter walks, and ",
        t("after dark", highlight("purple")),
        ".",
      ),
      p(
        t(
          "Every colour passes WCAG AA on the card in light and dark, and pins also differ by shape, so the key never relies on colour alone.",
          size("xs"),
          color("gray"),
        ),
      ),
    ),
    comments: [
      {
        quote: "They want one new tree a week, not a course.",
        author: "priya",
        body: "Should the weekly tree be a notification or a card on the home screen? I lean card.",
        replies: [
          {
            author: "maya",
            body: "Card. Notifications stay opt-in for 1.0.",
          },
          {
            author: "leila",
            body: "Agreed. 71% of interviewees turned notifications off in the first week.",
          },
        ],
        resolved: true,
      },
      {
        quote: "Routes with steps say so before you start",
        author: "jonah",
        body: "The inventory doesn’t record steps. Can we take them from the city’s footpath data instead?",
        replies: [
          {
            author: "tomas",
            body: "Yes, it’s in the same open data portal. I’ll add it to the import.",
          },
        ],
      },
    ],
  };
}
