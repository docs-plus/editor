import { libraryManifest } from "@/lib/pwa/library-manifest";

/**
 * My documents' manifest (M23, `lib/pwa/library-manifest.ts`). The host
 * decides where the library lives, so it is read per request; only with
 * the library on, else a 404 like the page's other surfaces.
 */
export function GET(request: Request): Response {
  if (process.env.NEXT_PUBLIC_LIBRARY !== "1") {
    return new Response("Not found", { status: 404 });
  }
  const libraryHost = process.env.LIBRARY_HOST?.trim().toLowerCase() ?? "";
  const host = (request.headers.get("host") ?? "").toLowerCase();
  const manifest = libraryManifest({
    ownOrigin: libraryHost !== "" && host === libraryHost,
  });
  return new Response(JSON.stringify(manifest), {
    headers: {
      "Content-Type": "application/manifest+json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
