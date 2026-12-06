/**
 * Every piece of media the showcase shows, with where it comes from and
 * its licence. Embeds are openly licensed works (or, for X, the platform's
 * own documentation example), each checked against the platform's public
 * oEmbed endpoint; the bundled files are generated for the showcase and
 * dedicated to the public domain (CC0). The content test refuses an embed
 * or media src that isn't listed here.
 */

export type EmbedKind = "youtube" | "vimeo" | "soundcloud" | "spotify" | "x";

export interface ShowcaseMedia {
  src: string;
  /** Title, author and licence, as the caption under the player shows. */
  credit: string;
  /** The licence, for the inventory and the runbook. */
  licence: string;
}

export const EMBEDS = {
  sintel: {
    kind: "youtube",
    src: "https://www.youtube.com/watch?v=eRsGyueVLvQ",
    credit:
      "Sintel (2010), © Blender Foundation, durian.blender.org. CC BY 3.0.",
    licence: "CC BY 3.0",
  },
  bigBuckBunny: {
    kind: "vimeo",
    src: "https://vimeo.com/1084537",
    credit:
      "Big Buck Bunny (2008), © Blender Foundation, bigbuckbunny.org. CC BY 3.0.",
    licence: "CC BY 3.0",
  },
  somewhereSunny: {
    kind: "spotify",
    src: "https://open.spotify.com/track/0LrHzQHk5gYGbMsoVbKDuS",
    credit: "“Somewhere Sunny” by Kevin MacLeod, incompetech.com. CC BY 4.0.",
    licence: "CC BY 4.0",
  },
  oceanWaves: {
    kind: "soundcloud",
    src: "https://soundcloud.com/luftrum-1/ocean-waves-crashing",
    credit: "“Ocean Waves Crashing”, a field recording by Luftrum. CC BY 3.0.",
    licence: "CC BY 3.0",
  },
  sunsetPost: {
    kind: "x",
    src: "https://x.com/Interior/status/463440424141459456",
    credit:
      "The post X’s developer docs use as their embed example, by the U.S. Department of the Interior (a U.S. government work).",
    licence: "U.S. government work; X’s documentation example",
  },
} as const satisfies Record<string, ShowcaseMedia & { kind: EmbedKind }>;

/** Generated for the showcase (`scripts/showcase-media.ts`), CC0. */
export const BUNDLED_MEDIA = {
  dawnToDusk: {
    src: "/showcase/dawn-to-dusk.mp4",
    credit: "Walk card colours from dawn to dusk: a motion study (Priya)",
    licence: "CC0",
  },
  arrivalChime: {
    src: "/showcase/arrival-chime.mp3",
    credit: "Arrival chime, draft two (Priya)",
    licence: "CC0",
  },
} as const satisfies Record<string, ShowcaseMedia>;

/** Every src the showcase may embed or play. */
export const SHOWCASE_MEDIA_SRCS: ReadonlySet<string> = new Set(
  [...Object.values(EMBEDS), ...Object.values(BUNDLED_MEDIA)].map(
    (media) => media.src,
  ),
);
