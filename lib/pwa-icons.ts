/**
 * Install and tab icons served by app/pwa-icons/[id] and app/tab-icons/[id].
 * Imports nothing from components so the manifests, the icon routes and the
 * pages' metadata share one table.
 *
 * Amber means a private place (desktop, My documents); grey means the public
 * sandbox (brand design §2.3). The sandbox switches to grey with the library
 * launch flag `NEXT_PUBLIC_LIBRARY` (v8), when the first private surface is
 * public; My documents keeps amber through its own `library-*` ids.
 */
import type {
  FaviconPaletteName,
  PlatedPaletteName,
  PlatedShape,
} from "@/lib/brand/mark";
import { SANDBOX_SET_APART } from "@/lib/site-config";

export type BrandMarkVariant = PlatedShape;

/** The sandbox's icon palette: grey once it is set apart (v8). */
export const SANDBOX_PALETTE: PlatedPaletteName & FaviconPaletteName =
  SANDBOX_SET_APART ? "sandbox" : "amber";

export const PWA_ICONS = {
  // The sandbox's (`app/manifest.ts`).
  "any-192": {
    size: 192,
    variant: "rounded",
    purpose: "any",
    palette: SANDBOX_PALETTE,
  },
  "any-512": {
    size: 512,
    variant: "rounded",
    purpose: "any",
    palette: SANDBOX_PALETTE,
  },
  "maskable-512": {
    size: 512,
    variant: "maskable",
    purpose: "maskable",
    palette: SANDBOX_PALETTE,
  },
  // My documents' (its manifest and Apple touch icon), always amber.
  "library-any-192": {
    size: 192,
    variant: "rounded",
    purpose: "any",
    palette: "amber",
  },
  "library-any-512": {
    size: 512,
    variant: "rounded",
    purpose: "any",
    palette: "amber",
  },
  "library-maskable-512": {
    size: 512,
    variant: "maskable",
    purpose: "maskable",
    palette: "amber",
  },
  /** Opaque square: iOS applies its own mask (like `app/apple-icon.tsx`). */
  "library-apple-180": {
    size: 180,
    variant: "square",
    purpose: "any",
    palette: "amber",
  },
} as const satisfies Record<
  string,
  {
    size: number;
    variant: BrandMarkVariant;
    purpose: "any" | "maskable";
    palette: PlatedPaletteName;
  }
>;

export type PwaIconId = keyof typeof PWA_ICONS;

export function isPwaIconId(id: string): id is PwaIconId {
  return Object.hasOwn(PWA_ICONS, id);
}

export function pwaManifestIcon(id: PwaIconId) {
  const { size, purpose } = PWA_ICONS[id];
  return {
    src: `/pwa-icons/${id}`,
    sizes: `${size}x${size}`,
    type: "image/png",
    purpose,
  };
}

/**
 * Browser-tab icons by palette, at `/tab-icons/<id>`. The root's
 * `icon.svg` and `favicon.ico` stay amber files (the desktop export serves
 * them too); with the library on, `next.config.ts` rewrites the web's two
 * paths to the grey ones, and My documents links the amber ones.
 */
export const TAB_ICONS = {
  "amber.svg": { palette: "amber", type: "image/svg+xml" },
  "amber.ico": { palette: "amber", type: "image/x-icon" },
  "sandbox.svg": { palette: "sandbox", type: "image/svg+xml" },
  "sandbox.ico": { palette: "sandbox", type: "image/x-icon" },
} as const satisfies Record<
  string,
  { palette: FaviconPaletteName; type: string }
>;

export type TabIconId = keyof typeof TAB_ICONS;

export function isTabIconId(id: string): id is TabIconId {
  return Object.hasOwn(TAB_ICONS, id);
}

/** The web paths the root's icon files answer, rewritten while grey. */
export const SANDBOX_TAB_ICON_REWRITES = [
  { source: "/favicon.ico", destination: "/tab-icons/sandbox.ico" },
  { source: "/icon.svg", destination: "/tab-icons/sandbox.svg" },
] as const;
