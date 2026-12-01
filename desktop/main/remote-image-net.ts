/**
 * Where main may fetch a remote image from (OF2 follow-up), and the fetch
 * itself. Electron-free (Node's `http`/`https`, `dns`, `net`), so the unit
 * tests drive it with a fake resolver and local servers.
 *
 * Only global addresses are ever connected to:
 * - **Before resolving:** `http(s)` only, no user name or password; the
 *   host's trailing dots are dropped, then single-label names (`router`) and
 *   local suffixes (`.local`, `.internal`, `.lan`, `.home.arpa`,
 *   `.localhost`, `localhost`) are refused.
 * - **Every address** a name resolves to (all of them, `dns.lookup` with
 *   `all: true`), and an address written in the URL, must be global: not in
 *   the non-global lists. IPv4-mapped, NAT64 (`64:ff9b::/96`) and 6to4
 *   (`2002::/16`) addresses are checked as the IPv4 address they carry.
 * - **The socket connects to the address that was checked**: the resolver
 *   is the request's `lookup`, so there is no second lookup to rebind.
 * - **Redirects** are followed by hand, at most {@link MAX_REDIRECTS}, each
 *   through the same checks, never from `https` to `http`; an unwanted
 *   body is destroyed, never drained.
 * - At most `maxBytes` within `timeoutMs` (the whole chain), else null.
 *
 * It ignores the system proxy (the owner accepted that): a proxy would
 * resolve names itself, out of reach of these checks.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { IncomingMessage } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, isIPv4 } from "node:net";

export const MAX_REDIRECTS = 3;
/** The whole fetch, redirects and body included. */
export const REMOTE_IMAGE_TIMEOUT_MS = 20_000;

/**
 * Every non-global range (IANA special-purpose registries), plus multicast.
 * Two lists: a `BlockList` checks an IPv4 address against its IPv6 rules
 * too (as IPv4-mapped), and `::/8` would then refuse every IPv4 address.
 */
const NON_GLOBAL_V4 = new BlockList();
const NON_GLOBAL_V6 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  NON_GLOBAL_V4.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  // Unspecified, loopback, IPv4-compatible and every other `::/8` form
  // (IPv4-mapped addresses are unwrapped before this list is asked).
  ["::", 8],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  // IETF protocol assignments: Teredo, ORCHID, benchmarking…
  ["2001::", 23],
  ["2001:db8::", 32],
  ["3fff::", 20],
  ["5f00::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  NON_GLOBAL_V6.addSubnet(net, prefix, "ipv6");

/** An IPv6 address as eight 16-bit words, or null. */
function ipv6Words(address: string): number[] | null {
  let text = address.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const octets = tail[1].split(".").map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    text = `${text.slice(0, -tail[1].length)}${hi}:${lo}`;
  }
  const [head, rest] = text.split("::");
  const part = (chunk: string | undefined) =>
    chunk ? chunk.split(":").map((word) => Number.parseInt(word, 16)) : [];
  const front = part(head);
  const back = part(rest);
  const fill = text.includes("::") ? 8 - front.length - back.length : 0;
  const words = [...front, ...new Array(fill).fill(0), ...back];
  return words.length === 8 && words.every((w) => w >= 0 && w <= 0xffff)
    ? words
    : null;
}

const v4 = (hi: number, lo: number) =>
  `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/** The IPv4 address an IPv6 one carries (mapped, NAT64, 6to4), if any. */
function embeddedIpv4(words: number[]): string | null {
  const zeros = (from: number, to: number) =>
    words.slice(from, to).every((w) => w === 0);
  if (zeros(0, 5) && words[5] === 0xffff) return v4(words[6], words[7]);
  if (words[0] === 0x64 && words[1] === 0xff9b && zeros(2, 6))
    return v4(words[6], words[7]);
  if (words[0] === 0x2002) return v4(words[1], words[2]);
  return null;
}

/** Whether `address` (an IP literal, brackets allowed) is a global address. */
export function isGlobalAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, "");
  if (isIPv4(bare)) return !NON_GLOBAL_V4.check(bare, "ipv4");
  if (isIP(bare) !== 6) return false;
  const words = ipv6Words(bare);
  if (!words) return false;
  const inner = embeddedIpv4(words);
  if (inner) return !NON_GLOBAL_V4.check(inner, "ipv4");
  return !NON_GLOBAL_V6.check(bare, "ipv6");
}

const LOCAL_SUFFIXES = [
  ".local",
  ".internal",
  ".lan",
  ".home.arpa",
  ".localhost",
];

/** The host to resolve, without trailing dots; null when refused by name. */
export function hostToResolve(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return null;
  if (host.startsWith("[") || isIP(host)) return host;
  if (!host.includes(".") || host === "localhost") return null;
  return LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix)) ? null : host;
}

export type FetchRules = {
  /**
   * One `host:port` the checks let through (the `electron` specs' image
   * server, test builds only). Exact: another port or a redirect elsewhere
   * is checked as usual.
   */
  exemptAuthority?: string;
};

/**
 * Whether main may request `src` at all, before any lookup: the scheme,
 * credentials, the name rules, and an address literal's range.
 */
export function isFetchableUrl(src: string, rules: FetchRules = {}): boolean {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  if (rules.exemptAuthority && url.host === rules.exemptAuthority) return true;
  const host = hostToResolve(url.hostname);
  if (!host) return false;
  return isIP(host.replace(/^\[|\]$/g, "")) === 0 || isGlobalAddress(host);
}

type Resolve = (
  host: string,
  callback: (error: Error | null, addresses: LookupAddress[]) => void,
) => void;

const systemResolve: Resolve = (host, callback) =>
  dnsLookup(host, { all: true, verbatim: true }, callback);

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * A `lookup` for `http.request`: resolves every address, refuses the name
 * unless all are global, then answers with the checked addresses only, so
 * the socket connects to one of them.
 */
export function guardedLookup(resolve: Resolve = systemResolve) {
  return (
    hostname: string,
    options: { all?: boolean },
    callback: LookupCallback,
  ): void => {
    resolve(hostname, (error, addresses) => {
      if (error) return callback(error, []);
      if (
        addresses.length === 0 ||
        !addresses.every((entry) => isGlobalAddress(entry.address))
      ) {
        const refused = Object.assign(
          new Error(`refused address for ${hostname}`),
          { code: "ENOTGLOBAL" },
        );
        return callback(refused, []);
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

/**
 * Where a redirect from `from` to `location` goes, or null: an unparsable
 * location, or a downgrade from `https` (the rules then check the target).
 */
export function redirectTarget(from: URL, location: string): URL | null {
  let next: URL;
  try {
    next = new URL(location, from);
  } catch {
    return null;
  }
  return from.protocol === "https:" && next.protocol !== "https:" ? null : next;
}

export type FetchImageOptions = FetchRules & {
  maxBytes: number;
  timeoutMs: number;
  /** The resolver (tests pass a fake). */
  resolve?: Resolve;
};

const ACCEPT = "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1";

function get(
  url: URL,
  signal: AbortSignal,
  lookup: ReturnType<typeof guardedLookup>,
): Promise<IncomingMessage> {
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, {
      method: "GET",
      agent: false,
      lookup: lookup as never,
      signal,
      headers: { accept: ACCEPT, "user-agent": "TinyDocy" },
    });
    req.once("response", resolve);
    req.once("error", reject);
    req.end();
  });
}

async function readCapped(
  response: IncomingMessage,
  cap: number,
): Promise<Uint8Array | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += (chunk as Buffer).byteLength;
    if (size > cap) {
      response.destroy();
      return null;
    }
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * The bytes at `src`, or null: refused by the rules (at any hop), a status
 * other than 200, more than `maxBytes`, or slower than `timeoutMs`.
 */
export async function fetchImageBytes(
  src: string,
  options: FetchImageOptions,
): Promise<Uint8Array | null> {
  const signal = AbortSignal.timeout(options.timeoutMs);
  const lookup = guardedLookup(options.resolve);
  let url = new URL(src);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isFetchableUrl(url.href, options)) return null;
    // Trailing dots resolve the same name outside the suffix rules' view.
    url.hostname = url.hostname.replace(/\.+$/, "");
    let response: IncomingMessage;
    try {
      response = await get(url, signal, lookup);
    } catch {
      return null;
    }
    const status = response.statusCode ?? 0;
    const location = response.headers.location;
    // Never drain a body we don't want: an endless one would hold the
    // fetch (and a slot) until the timeout.
    if (status >= 300 && status < 400 && location) {
      response.destroy();
      const next = redirectTarget(url, location);
      if (!next) return null;
      url = next;
      continue;
    }
    if (status !== 200) {
      response.destroy();
      return null;
    }
    if (Number(response.headers["content-length"]) > options.maxBytes) {
      response.destroy();
      return null;
    }
    try {
      return await readCapped(response, options.maxBytes);
    } catch {
      return null;
    }
  }
  return null;
}
