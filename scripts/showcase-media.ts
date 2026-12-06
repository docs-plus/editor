/**
 * Regenerates the showcase's bundled media (`public/showcase/`) with ffmpeg:
 * an 8-second sky that moves from dawn to dusk over a green ridge, and a
 * soft two-note chime. Both are made from formulas, not recordings, and
 * are dedicated to the public domain (CC0).
 *
 *   bun scripts/showcase-media.ts
 *
 * Output is deterministic for one ffmpeg build; a different build may
 * differ by a few bytes, so commit the files rather than rebuilding them.
 */
import { BUNDLED_MEDIA } from "@/lib/showcase/content/media";

const SECONDS = 8;
type Rgb = readonly [number, number, number];
/** Dawn, noon and dusk. */
const SKY_TOP: readonly Rgb[] = [
  [120, 150, 200],
  [90, 160, 220],
  [43, 58, 85],
];
const HORIZON: readonly Rgb[] = [
  [246, 200, 159],
  [210, 235, 245],
  [240, 138, 93],
];
const GROUND: readonly Rgb[] = [
  [70, 110, 70],
  [80, 130, 70],
  [35, 50, 40],
];

/** One channel of `stops` over the clip: dawn to noon, then noon to dusk. */
function overTime(stops: readonly Rgb[], channel: number): string {
  const [dawn, noon, dusk] = stops.map((rgb) => rgb[channel]);
  const progress = `(T/${SECONDS})`;
  return `(${dawn}+(${noon - dawn})*min(1,${progress}*2)+(${dusk - noon})*max(0,${progress}*2-1))`;
}

function skyFilter(): string {
  const height = "min(1,Y/(0.72*H))";
  const ridge = "(0.72*H+18*sin(X/53)+9*sin(X/17+1))";
  const channel = (index: number) =>
    `if(gt(Y,${ridge}),${overTime(GROUND, index)},${overTime(SKY_TOP, index)}*(1-${height})+${overTime(HORIZON, index)}*${height})`;
  return `geq=r='${channel(0)}':g='${channel(1)}':b='${channel(2)}'`;
}

/** E5 then B5, each with a quieter octave, decaying like a struck bell. */
const CHIME =
  "0.35*sin(2*PI*659.25*t)*exp(-2.5*t)+0.12*sin(2*PI*1318.5*t)*exp(-4*t)" +
  "+gte(t,0.3)*(0.3*sin(2*PI*987.77*(t-0.3))*exp(-2.2*(t-0.3))+0.1*sin(2*PI*1975.5*(t-0.3))*exp(-4*(t-0.3)))";

async function ffmpeg(args: string[]): Promise<void> {
  const process = Bun.spawn(
    ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args],
    { stdout: "inherit", stderr: "inherit" },
  );
  if ((await process.exited) !== 0) throw new Error("ffmpeg failed");
}

await ffmpeg([
  "-f",
  "lavfi",
  "-i",
  `color=c=black:s=640x360:r=24:d=${SECONDS},format=rgb24,${skyFilter()},format=yuv420p`,
  "-c:v",
  "libx264",
  "-preset",
  "veryslow",
  "-crf",
  "28",
  "-profile:v",
  "main",
  "-pix_fmt",
  "yuv420p",
  "-movflags",
  "+faststart",
  "-map_metadata",
  "-1",
  "-metadata",
  "title=Dawn to dusk colour study (CC0)",
  `public${BUNDLED_MEDIA.dawnToDusk.src}`,
]);

await ffmpeg([
  "-f",
  "lavfi",
  "-i",
  `aevalsrc='${CHIME}':s=44100:d=2.8,afade=t=in:d=0.01,afade=t=out:st=2.4:d=0.4`,
  "-ac",
  "1",
  "-c:a",
  "libmp3lame",
  "-b:a",
  "96k",
  "-map_metadata",
  "-1",
  "-metadata",
  "title=Arrival chime (CC0)",
  `public${BUNDLED_MEDIA.arrivalChime.src}`,
]);

console.log(
  "Wrote",
  Object.values(BUNDLED_MEDIA).map((media) => media.src),
);
