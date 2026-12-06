import { ImageResponse } from "next/og";

import { BrandMark } from "@/components/brand";
import { SANDBOX_PALETTE } from "@/lib/pwa-icons";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/**
 * Opaque square: iOS applies its own mask, transparent corners turn black.
 * The sandbox's (grey with the library on); My documents links its own.
 */
export default function AppleIcon() {
  return new ImageResponse(
    <BrandMark size={size.width} variant="square" palette={SANDBOX_PALETTE} />,
    size,
  );
}
