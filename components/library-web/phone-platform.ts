/**
 * This browser's phone platform (phones and tablets PT-D2, M23): iOS,
 * iPadOS or Android, for OS capabilities and copy, never layout. The
 * library renders in the browser only, so `navigator` is always there.
 */
import {
  type PhonePlatform,
  phonePlatform,
} from "@/lib/platform/web/library/phone-storage";

export function currentPhonePlatform(): PhonePlatform | null {
  return phonePlatform({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
  });
}
