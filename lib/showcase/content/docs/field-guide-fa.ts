import { type ShowcaseDoc, showcaseHref } from "@/lib/showcase/types";

import {
  bold,
  color,
  doc,
  h,
  highlight,
  li,
  link,
  listWith,
  p,
  pWith,
  quoteWith,
  t,
  table,
  task,
  td,
  th,
  tr,
} from "../blocks";
import { IDS, SLUGS } from "../ids";

const ID = IDS.fieldGuideFa;
/** "City trees: a field guide". */
const TITLE = "راهنمای میدانی درختان شهر";

const RTL = { dir: "rtl" } as const;
const cell = { dir: "rtl" } as const;

export function fieldGuideFa(): ShowcaseDoc {
  return {
    slug: SLUGS.fieldGuideFa,
    title: TITLE,
    content: doc(
      h(1, ID.title, TITLE),
      // Starts with a Latin word, so `dir="auto"` would lay it out left to
      // right: the stored direction keeps it right to left.
      pWith(
        { dir: "rtl", textAlign: "justify" },
        "Thimbleleaf این راهنما را به فارسی و انگلیسی منتشر می‌کند. هر درخت بخش خودش را دارد: چطور آن را بشناسید، کجا پیدایش کنید و در هر فصل چه شکلی است.",
      ),

      h(2, ID.before, "پیش از راه افتادن"),
      p(
        "این راهنما برای پیاده‌روی نوشته شده است، نه برای کلاس درس. لازم نیست همهٔ درختان را بشناسید؛ کافی است هر هفته با یک درخت تازه آشنا شوید.",
      ),
      listWith(
        "orderedList",
        RTL,
        li("به برگ نگاه کنید: شکل، لبه و رگبرگ‌ها."),
        li("پوست تنه را لمس کنید: صاف است یا شیاردار؟"),
        li("اگر میوه یا گل دارد، از آن عکس بگیرید."),
      ),

      h(2, ID.plane, "چنار"),
      p(
        t("چنار", bold),
        " از آشناترین درختان خیابان‌های شهر است. برگ‌هایش پهن و پنجه‌مانند است و پوست تنه‌اش تکه‌تکه می‌ریزد و لکه‌های کرم و سبز به جا می‌گذارد.",
      ),
      h(3, ID.planeSigns, "نشانه‌ها"),
      listWith(
        "bulletList",
        RTL,
        li(p(t("برگ: ", bold), "پهن و پنج‌بخشی، مثل کف دست")),
        li(p(t("پوست: ", bold), "لکه‌لکه، مثل نقشه")),
        li(
          p(
            t("میوه: ", bold),
            "گوی‌های کوچکی که تا زمستان از شاخه آویزان می‌مانند",
          ),
        ),
      ),
      quoteWith(
        RTL,
        p("«زیر سایهٔ چنار، تابستان آهسته‌تر می‌گذرد.»"),
        p("— یکی از شرکت‌کنندگان نسخهٔ آزمایشی"),
      ),

      h(2, ID.mulberry, "توت"),
      p(
        t("توت", bold),
        " را در بسیاری از کوچه‌ها و حیاط‌ها می‌بینید. برگ‌هایش گاهی ساده و گاهی بریده‌بریده است، حتی روی یک شاخه. اوایل تابستان میوه‌های سفید یا سیاهش زیر درخت می‌ریزد؛ مراقب کفش‌هایتان باشید!",
      ),

      h(2, ID.pomegranate, "انار"),
      p(
        t("انار", bold),
        " درختچه‌ای کوچک با برگ‌های باریک و براق است. ",
        t("گل‌های سرخ‌نارنجی‌اش", color("orange")),
        " اواخر بهار باز می‌شوند و میوه در ",
        t("پاییز", highlight("orange")),
        " می‌رسد.",
      ),

      h(2, ID.seasons, "تقویم فصل‌ها"),
      table(
        tr(
          th("درخت", cell),
          th("بهار", cell),
          th("تابستان", cell),
          th("پاییز", cell),
          th("زمستان", cell),
        ),
        tr(
          td("چنار", cell),
          td("برگ تازه", cell),
          td("سایهٔ پهن", cell),
          td("برگ زرد", cell),
          td("گوی‌های آویزان", cell),
        ),
        tr(
          td("توت", cell),
          td("جوانه", cell),
          td("میوه", cell),
          td("برگ زرد", cell),
          td("شاخهٔ لخت", cell),
        ),
        tr(
          td("انار", cell),
          td("گل", cell),
          td("میوهٔ کال", cell),
          td("میوهٔ رسیده", cell),
          td("شاخهٔ لخت", cell),
        ),
      ),

      h(2, ID.remaining, "کارهای باقی‌مانده"),
      listWith(
        "taskList",
        RTL,
        task(true, "ترجمهٔ نام ۱۸۰ گونه درخت"),
        task(true, "بازبینی نخست، لیلا"),
        task(false, "بازخوانی با دو داوطلب از جمع کاربران"),
        task(false, "عکس تازه از گل انار در بهار"),
      ),

      p(
        t("Translator’s note: ", bold),
        "tree names follow everyday Persian usage; scientific names are in the English guide. This edition is part of the ",
        t(
          "1.0 launch goals",
          link(showcaseHref(SLUGS.launchPlan, IDS.launchPlan.goals)),
        ),
        ".",
      ),
    ),
    comments: [
      {
        quote: "مراقب کفش‌هایتان باشید!",
        author: "jonah",
        body: "Is this the shoe warning? Keep it in the English edition too.",
        replies: [{ author: "leila", body: "It’s staying in both." }],
      },
    ],
  };
}
