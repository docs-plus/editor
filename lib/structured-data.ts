import {
  PARENT_ORG,
  PRIVATE_OPTIONS,
  PRODUCT_ANSWER,
  PRODUCT_FEATURES,
  PRODUCT_OPERATING_SYSTEMS,
  PRODUCT_PAGES,
  REPO_URL,
  SITE_ANSWER,
  SITE_FEATURES,
  SITE_NAME,
  SITE_URL,
} from "@/lib/site-config";

const ORG_ID = `${PARENT_ORG.url}/#organization`;
const APP_ID = `${SITE_URL}/#app`;
const DESKTOP_ID = `${SITE_URL}/download#desktop`;

/**
 * The desktop app (brand design §4.6, B7), only with the product pages on
 * (`NEXT_PUBLIC_PRODUCT_PAGES`). No ratings or reviews, so no rich result
 * is expected: the node is for entity clarity and AI answers. The version
 * and screenshots join it with the download page's release record (OB4).
 */
export function buildDesktopAppNode() {
  return {
    "@type": "SoftwareApplication",
    "@id": DESKTOP_ID,
    name: SITE_NAME,
    description: PRODUCT_ANSWER,
    operatingSystem: PRODUCT_OPERATING_SYSTEMS,
    applicationCategory: "BusinessApplication",
    applicationSubCategory: "Document editor",
    downloadUrl: `${SITE_URL}/download`,
    releaseNotes: `${SITE_URL}/releases`,
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    featureList: [...PRODUCT_FEATURES],
    license: "https://opensource.org/licenses/MIT",
    image: `${SITE_URL}/download/opengraph-image`,
    sameAs: [REPO_URL],
    publisher: { "@id": ORG_ID },
  };
}

/**
 * schema.org graph for the public pages. Mirrors the visible copy in
 * lib/site-config.ts; no ratings or reviews (Google spam policy).
 */
export function buildSiteJsonLd() {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": ORG_ID,
        name: PARENT_ORG.name,
        url: PARENT_ORG.url,
        sameAs: [PARENT_ORG.github, PARENT_ORG.repo],
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        name: SITE_NAME,
        url: `${SITE_URL}/`,
        inLanguage: "en",
        publisher: { "@id": ORG_ID },
      },
      {
        "@type": "WebApplication",
        "@id": APP_ID,
        name: SITE_NAME,
        url: `${SITE_URL}/`,
        description: PRODUCT_PAGES
          ? `${SITE_ANSWER} ${PRIVATE_OPTIONS}`
          : SITE_ANSWER,
        applicationCategory: "BusinessApplication",
        applicationSubCategory: "Collaborative document editor",
        operatingSystem: "Any (web browser)",
        browserRequirements: "Requires JavaScript and WebSocket support",
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        featureList: [...SITE_FEATURES],
        license: "https://opensource.org/licenses/MIT",
        image: `${SITE_URL}/opengraph-image`,
        sameAs: [REPO_URL],
        publisher: { "@id": ORG_ID },
      },
      {
        "@type": "SoftwareSourceCode",
        "@id": `${REPO_URL}#code`,
        name: `${SITE_NAME} source code`,
        codeRepository: REPO_URL,
        programmingLanguage: "TypeScript",
        runtimePlatform: "Bun",
        license: "https://opensource.org/licenses/MIT",
        targetProduct: PRODUCT_PAGES
          ? [{ "@id": APP_ID }, { "@id": DESKTOP_ID }]
          : { "@id": APP_ID },
        author: { "@id": ORG_ID },
      },
      ...(PRODUCT_PAGES ? [buildDesktopAppNode()] : []),
    ],
  };
}

/** Escapes `<` so the JSON can never close the surrounding script tag. */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
