/**
 * The web share view's build-time switch, `NEXT_PUBLIC_SHARES` (P4.3). Off
 * unless set to `1`, so `/s/[id]` lands dark: with it off the route is a
 * 404 and nothing on the page imports the share view. The server has its
 * own runtime switch (`HOCUS_SHARES`, default `off`), which both must allow.
 */
export const SHARES_ENABLED = process.env.NEXT_PUBLIC_SHARES?.trim() === "1";
