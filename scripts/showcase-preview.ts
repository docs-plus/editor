import { jsonToYDoc } from "../lib/headless/headless-schema";
import { exportMarkdownBody } from "../lib/headless/markdown-export";
import { buildShowcase } from "../lib/showcase/content";

/**
 * Prints the showcase seed (`lib/showcase/content/`) as Markdown through the
 * app's headless export, one document after another, with each document's
 * comment threads, so the story can be read without seeding a server.
 *
 *   bun scripts/showcase-preview.ts [slug…]
 *
 * With slugs, prints only those documents. Writes nothing.
 */
const showcase = buildShowcase();
const wanted = new Set(process.argv.slice(2));
const names = new Map(showcase.people.map((p) => [p.id, p.name]));
const unknown = [...wanted].filter(
  (slug) => !showcase.docs.some((doc) => doc.slug === slug),
);
if (unknown.length) {
  console.error(`Unknown slug: ${unknown.join(", ")}`);
  process.exit(1);
}

console.log(`<!-- ${showcase.premise} -->\n`);
for (const doc of showcase.docs) {
  if (wanted.size && !wanted.has(doc.slug)) continue;
  const { body } = exportMarkdownBody(jsonToYDoc(doc.content));
  console.log(`<!-- ${doc.slug} -->\n\n${body.trim()}\n`);
  for (const comment of doc.comments ?? []) {
    const status = comment.resolved ? " (resolved)" : "";
    console.log(`> 💬 on “${comment.quote}”${status}`);
    console.log(`> **${names.get(comment.author)}:** ${comment.body}`);
    for (const reply of comment.replies ?? []) {
      console.log(`> **${names.get(reply.author)}:** ${reply.body}`);
    }
    console.log("");
  }
  console.log("---\n");
}
