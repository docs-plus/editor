import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    "out/**",
    "dist/**",
    "build/**",
    "playwright-report-electron/**",
    "test-results-electron/**",
    "next-env.d.ts",
    "desktop/smoke/dist/**",
    "desktop/storage-harness/dist/**",
    // Built by scripts/build-workers.ts.
    "public/workers/**",
    // Spike probes run as plain CommonJS under Electron (Biome skips them too).
    "docs/research/spike-evidence/**",
  ]),
  {
    settings: {
      react: {
        version: "19",
      },
    },
    rules: {
      "import/order": "off",
      "import/newline-after-import": "off",
      "import/no-duplicates": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "prefer-const": "off",
      "no-console": "off",
      "no-extra-semi": "off",
      semi: "off",
      quotes: "off",
      "comma-dangle": "off",
      indent: "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      // Biome's lint/complexity/noArguments owns this (one audited exception: gtag).
      "prefer-rest-params": "off",
    },
  },
  {
    // CommonJS by design (PM2 reads ecosystem.config.cjs with require).
    files: ["**/*.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    // The desktop-only X link card is required inside the folded
    // `NEXT_PUBLIC_APP_TARGET` branch: a static import would ship the card
    // to the sandbox's editor chunk (+1,064 B gz), the require adds 5 B
    // (#474). My documents' asset kit imports it statically.
    files: ["extensions/hyper-multimedia/hyper-multimedia-kit.ts"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // Satori (next/og) draws <img>; next/image doesn't exist there.
    files: ["components/brand/**"],
    rules: { "@next/next/no-img-element": "off" },
  },
]);

export default eslintConfig;
