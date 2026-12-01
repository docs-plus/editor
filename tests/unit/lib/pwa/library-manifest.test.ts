import { describe, expect, it } from "bun:test";

import manifest from "@/app/manifest";
import {
  LIBRARY_MANIFEST_ID,
  libraryManifest,
} from "@/lib/pwa/library-manifest";

describe("My documents' manifest (M23)", () => {
  it("installs as its own app, never with the sandbox's frozen id", () => {
    const library = libraryManifest({ ownOrigin: false });
    expect(library.name).toBe("My documents");
    expect(library.id).toBe(LIBRARY_MANIFEST_ID);
    expect(library.id).not.toBe(manifest().id);
    expect(manifest().id).toBe("/");
    expect(library.start_url).toBe("/library");
    expect(library.scope).toBe("/library");
    expect(library.display).toBe("standalone");
  });

  it("starts at / on the library's own origin, with the same id", () => {
    const own = libraryManifest({ ownOrigin: true });
    expect(own.start_url).toBe("/");
    expect(own.scope).toBe("/");
    expect(own.id).toBe(LIBRARY_MANIFEST_ID);
  });
});
