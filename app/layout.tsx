import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";

import { GoogleAnalytics } from "@/components/analytics";
import { InputModality } from "@/components/input-modality";
import { ServiceWorkerRegistration } from "@/components/pwa";
import { ThemeRuntime } from "@/components/theme/theme-runtime";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  SITE_DESCRIPTION,
  SITE_INDEXABLE,
  SANDBOX_APP_NAME,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
  SOCIAL_DESCRIPTION,
  SOCIAL_TITLE,
  THEME_COLOR,
} from "@/lib/site-config";
import { INSTALL_PROMPT_CAPTURE_SCRIPT } from "@/lib/pwa/install-prompt";
import { BOOT_SCRIPT } from "@/lib/prefs/boot-script";

import "./globals.css";
import "@/styles/_variables.scss";
import "@/styles/_keyframe-animations.scss";
import "@/styles/_page.scss";
// After the page styles, so print rules come later in the cascade.
import "@/styles/_print.scss";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: `%s | ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  alternates: { canonical: "/" },
  robots: SITE_INDEXABLE
    ? { index: true, follow: true }
    : { index: false, follow: false },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    url: "/",
    title: SOCIAL_TITLE,
    description: SOCIAL_DESCRIPTION,
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: SOCIAL_TITLE,
    description: SOCIAL_DESCRIPTION,
  },
  formatDetection: { email: false, address: false, telephone: false },
  appleWebApp: {
    capable: true,
    title: SANDBOX_APP_NAME,
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  themeColor: THEME_COLOR,
  // Edge to edge on notched phones and installed apps; the shell, the tab
  // strip, the phone bar and its sheet pad themselves by the safe areas.
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      // Touch organise (phones and tablets M22) is on in this build; its
      // e2e spec reads this to know (the CSS is compiled in or out by
      // `$touch-organise`, not keyed on it).
      data-touch-organise={
        process.env.NEXT_PUBLIC_TOUCH_ORGANISE === "1" ? "" : undefined
      }
    >
      <head>
        {/*
          In <head>, not <body>: Chromium may render as soon as <body> is
          inserted, and a busy parser can yield before the body's first
          script, painting one frame in the wrong theme.
        */}
        <script
          // biome-ignore lint/security/noDangerouslySetInnerHtml: applies the theme and page preferences before the first frame
          dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }}
        />
      </head>
      <body className={inter.variable}>
        <script
          // biome-ignore lint/security/noDangerouslySetInnerHtml: catches the install prompt before hydration
          dangerouslySetInnerHTML={{ __html: INSTALL_PROMPT_CAPTURE_SCRIPT }}
        />
        <TooltipProvider>{children}</TooltipProvider>
        {/* Never on desktop (OF1): Gate 2 allows no request at boot. */}
        {process.env.NEXT_PUBLIC_APP_TARGET !== "desktop" && (
          <GoogleAnalytics />
        )}
        <ServiceWorkerRegistration />
        {/* Tablets (M27): tooltips for a trackpad, glyphs after a hardware
            key press. Dark until NEXT_PUBLIC_TABLET_INPUT=1 (read inside). */}
        <InputModality />
        <ThemeRuntime />
      </body>
    </html>
  );
}
