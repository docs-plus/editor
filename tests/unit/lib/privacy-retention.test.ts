import { describe, expect, test } from "bun:test";

import { PRIVACY_RETENTION } from "@/lib/privacy-retention";
import { PURGE_BACKUP_RETENTION_DAYS } from "@/scripts/purge-retention";

import { importFresh, resetModules } from "../../helpers/import-fresh";

describe("/privacy's retention periods", () => {
  test("match the server's defaults", async () => {
    const saved = {
      expiry: process.env.SHARE_EXPIRY_DAYS,
      contact: process.env.SHARE_REPORT_CONTACT_DAYS,
    };
    delete process.env.SHARE_EXPIRY_DAYS;
    delete process.env.SHARE_REPORT_CONTACT_DAYS;
    try {
      const config = await importFresh<
        typeof import("@/lib/sharing/share-config")
      >("@/lib/sharing/share-config");
      expect({ ...PRIVACY_RETENTION } as Record<string, number>).toEqual({
        shareExpiryDays: config.SHARE_EXPIRY_DAYS,
        shareIpHashDays: config.SHARE_IP_HASH_RETENTION_DAYS,
        reportContactDays: config.SHARE_REPORT_CONTACT_DAYS,
        backupDays: PURGE_BACKUP_RETENTION_DAYS,
      });
    } finally {
      if (saved.expiry !== undefined)
        process.env.SHARE_EXPIRY_DAYS = saved.expiry;
      if (saved.contact !== undefined)
        process.env.SHARE_REPORT_CONTACT_DAYS = saved.contact;
      resetModules();
    }
  });
});
