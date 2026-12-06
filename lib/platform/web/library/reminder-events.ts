/**
 * The window event a tab fires after it changed the backup reminder's
 * state itself (W10: the first live share makes it due), so the reminder
 * re-reads at once instead of on the next focus. Its own module: the
 * reminder UI listens from the library's first chunk, which must not
 * carry `backup-reminders.ts`.
 */
export const REMINDER_CHANGED_EVENT = "tinydocy-backup-reminder-changed";
