import { type ShowcaseDoc, showcaseHref } from "@/lib/showcase/types";

import {
  bold,
  br,
  doc,
  embed,
  h,
  highlight,
  italic,
  li,
  link,
  ol,
  p,
  quote,
  t,
  task,
  tasks,
  ul,
} from "../blocks";
import { IDS, SLUGS } from "../ids";
import { EMBEDS } from "../media";

const ID = IDS.weeklySync;
const TITLE = "Weekly sync, 2 December 2026";

export function weeklySync(): ShowcaseDoc {
  return {
    slug: SLUGS.weeklySync,
    title: TITLE,
    content: doc(
      h(1, ID.title, TITLE),
      p(
        t("Attendees: ", bold),
        "Maya, Tomás, Priya, Leila, Jonah, Ama",
        br,
        t("Notes: ", bold),
        "Ama",
        br,
        t("Next sync: ", bold),
        "Wednesday 9 December",
      ),

      h(2, ID.agenda, "Agenda"),
      ol(
        li("Updates, five minutes each"),
        li("Sync v2: rollout plan"),
        li("Launch walks: which three neighbourhoods?"),
      ),

      h(2, ID.updates, "Updates"),
      h(3, ID.product, "Product"),
      ul(
        li(
          p(
            "Walk card round three is in testing. People find the checklist without being told, which is new.",
          ),
        ),
        li(
          p(
            "The ",
            t("Product spec", link(showcaseHref(SLUGS.productSpec))),
            " is approved; changes now go through Maya.",
          ),
        ),
      ),
      h(3, ID.engineering, "Engineering"),
      ul(
        li(
          p(
            "Sync v2 is ",
            t(
              "written up",
              link(showcaseHref(SLUGS.syncDesign, IDS.syncDesign.decision)),
            ),
            " and in review. The prototype hasn’t lost a sighting in 600 test uploads.",
          ),
        ),
        li(
          p("Battery test still to do; Tomás has borrowed three older phones."),
        ),
      ),
      h(3, ID.content, "Content"),
      ul(
        li(
          p(
            "Entries written for 164 of the 180 launch species. The last sixteen are mostly willows and ornamental cherries.",
          ),
          ul(
            li(
              p(
                "Willows are hard to tell apart from photos; Jonah suggests one entry for the group, with the differences in a table.",
              ),
            ),
          ),
        ),
        li(
          p(
            "The ",
            t("Persian guide", link(showcaseHref(SLUGS.fieldGuideFa))),
            " has its first three trees. Leila: “It reads better than the English.”",
          ),
        ),
      ),
      h(3, ID.community, "Community"),
      p(
        "Ama has a shortlist for the launch walks: Riverside, Harbourview and Old Town. All three have step-free routes and somewhere warm to finish.",
      ),
      p(
        "The Harbourview walk ends at the water, so Ama wants a minute of listening there before everyone heads off. This is the sound she means:",
      ),
      embed("soundcloud", EMBEDS.oceanWaves.src, {
        caption: EMBEDS.oceanWaves.credit,
      }),

      h(2, ID.decisions, "Decisions"),
      quote(
        p(
          t("Decided: ", bold),
          "sync v2 rolls out to 10% of beta devices on 11 January.",
        ),
        p(
          t("Decided: ", bold),
          "the launch walks are in Riverside, Harbourview and Old Town.",
        ),
      ),
      p(
        t("Parked: ", bold),
        t("a launch-day livestream", italic),
        ". We’d rather people were outside.",
      ),

      h(2, ID.actions, "Action items"),
      tasks(
        task(true, p(t("Tomás", bold), " — share the sync v2 rollout plan")),
        task(
          true,
          p(t("Priya", bold), " — test the walk card with five walkers"),
        ),
        task(
          false,
          p(t("Jonah", bold), " — draft the willow comparison table"),
          tasks(
            task(true, "Pick the four willows we’ll cover"),
            task(false, "Photograph catkins in early February"),
          ),
        ),
        task(
          false,
          p(
            t("Ama", bold),
            " — book cafés for the launch walks ",
            t("by 18 December", highlight("pink")),
          ),
        ),
        task(
          false,
          p(
            t("Leila", bold),
            " — send the Persian guide to the two proofreaders",
          ),
        ),
      ),
    ),
    comments: [
      {
        quote: "Entries written for 164 of the 180 launch species.",
        author: "maya",
        body: "Brilliant pace. Do we need help with the last sixteen?",
        replies: [
          {
            author: "jonah",
            body: "Only with the willows. I’ll bring the comparison table next week.",
          },
        ],
      },
    ],
  };
}
