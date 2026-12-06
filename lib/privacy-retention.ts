/**
 * Retention periods `/privacy` states for shared documents
 * (`#shared-documents`). Literals, because the modules that own them are
 * server code the page must not bundle (`lib/sharing/share-config.ts`,
 * `scripts/purge-retention.ts`); `tests/unit/lib/privacy-retention.test.ts`
 * keeps them equal.
 */
export const PRIVACY_RETENTION = {
  /** `SHARE_EXPIRY_DAYS`' default. */
  shareExpiryDays: 30,
  /** `SHARE_IP_HASH_RETENTION_DAYS`. */
  shareIpHashDays: 30,
  /** `SHARE_REPORT_CONTACT_DAYS`' default. */
  reportContactDays: 90,
  /** `PURGE_BACKUP_RETENTION_DAYS`. */
  backupDays: 14,
} as const;
