"use client";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n/t-core";

export function RetryButton() {
  return (
    <Button onClick={() => window.location.reload()}>
      {t("pwa.tryAgain", "Try again")}
    </Button>
  );
}
