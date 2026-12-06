/**
 * `/favicon.ico` and `/icon.svg` are rewritten to these icons once My
 * documents is on, so they revalidate like the root icons Next serves,
 * never with a static route's year-long `s-maxage` (#460).
 */
import { describe, expect, test } from "bun:test";

import { GET } from "@/app/tab-icons/[id]/route.web";

const request = new Request("http://localhost/tab-icons/sandbox.svg");
const get = (id: string) => GET(request, { params: Promise.resolve({ id }) });

describe("tab icons", () => {
  for (const [id, type] of [
    ["sandbox.svg", "image/svg+xml"],
    ["sandbox.ico", "image/x-icon"],
    ["amber.svg", "image/svg+xml"],
  ] as const) {
    test(`${id} revalidates on every use`, async () => {
      const response = await get(id);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe(type);
      expect(response.headers.get("Cache-Control")).toBe(
        "public, max-age=0, must-revalidate",
      );
    });
  }

  test("an unknown id is not found", async () => {
    expect((await get("nope.svg")).status).toBe(404);
  });
});
