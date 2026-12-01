import { describe, expect, it } from "bun:test";

import sandbox from "../../fixtures/schema-snapshot.json";
import snapshot from "../../fixtures/schema-snapshot-host.json";
import { describeSchema } from "../../helpers/describe-schema";
import { getHostEditorSchema } from "../../helpers/host-editor-schema";

/**
 * The library host editor's schema (search-linking §4.2a: "commit a second
 * schema snapshot for the host editor"): the sandbox's plus `docChip`, and
 * nothing else.
 */
describe("host schema snapshot", () => {
  it("matches the committed host snapshot", async () => {
    const current = describeSchema(getHostEditorSchema());
    if (process.env.UPDATE_SCHEMA_SNAPSHOT === "1") {
      await Bun.write(
        "tests/fixtures/schema-snapshot-host.json",
        `${JSON.stringify(current, null, 2)}\n`,
      );
      throw new Error("Host snapshot rewritten: check the diff");
    }
    expect(current).toEqual(snapshot);
  });

  it("is the sandbox schema plus docChip", () => {
    const host = snapshot as { nodes: Record<string, unknown> };
    const plain = sandbox as { nodes: Record<string, unknown> };
    expect(
      Object.keys(host.nodes).filter((name) => !(name in plain.nodes)),
    ).toEqual(["docChip"]);
    const { docChip: _chip, ...rest } = host.nodes;
    expect({ ...snapshot, nodes: rest }).toEqual(sandbox);
  });
});
