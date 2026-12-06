/**
 * A production build never ships My documents, or sharing from it, on the
 * sandbox's origin unless asked to (web library W-D8; W10 review).
 */
import { describe, expect, it } from "bun:test";

import { libraryOriginProblem } from "@/lib/library/origin-guards";

describe("libraryOriginProblem", () => {
  it("passes a build with both flags off", () => {
    expect(libraryOriginProblem({})).toBeNull();
    expect(
      libraryOriginProblem({
        NEXT_PUBLIC_LIBRARY: "0",
        NEXT_PUBLIC_LIBRARY_SHARING: "0",
      }),
    ).toBeNull();
  });

  it("passes either flag on its own host", () => {
    expect(
      libraryOriginProblem({
        NEXT_PUBLIC_LIBRARY: "1",
        NEXT_PUBLIC_LIBRARY_SHARING: "1",
        LIBRARY_HOST: "my.tiny.docs.plus",
      }),
    ).toBeNull();
  });

  it("refuses sharing on the shared origin, even with the library allowed there", () => {
    const problem = libraryOriginProblem({
      NEXT_PUBLIC_LIBRARY: "1",
      LIBRARY_ALLOW_SHARED_ORIGIN: "1",
      NEXT_PUBLIC_LIBRARY_SHARING: "1",
    });
    expect(problem).toContain("LIBRARY_SHARING_ALLOW_SHARED_ORIGIN=1");
    expect(
      libraryOriginProblem({
        NEXT_PUBLIC_LIBRARY: "1",
        LIBRARY_ALLOW_SHARED_ORIGIN: "1",
        NEXT_PUBLIC_LIBRARY_SHARING: "1",
        LIBRARY_SHARING_ALLOW_SHARED_ORIGIN: "1",
      }),
    ).toBeNull();
  });

  it("refuses the library on the shared origin without its own override", () => {
    expect(
      libraryOriginProblem({
        NEXT_PUBLIC_LIBRARY: "1",
        LIBRARY_SHARING_ALLOW_SHARED_ORIGIN: "1",
      }),
    ).toContain("LIBRARY_ALLOW_SHARED_ORIGIN=1");
    // Only the exact value overrides.
    expect(
      libraryOriginProblem({
        NEXT_PUBLIC_LIBRARY_SHARING: "1",
        LIBRARY_SHARING_ALLOW_SHARED_ORIGIN: "true",
      }),
    ).not.toBeNull();
  });
});
