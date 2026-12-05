const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether `id` may be given to `DocumentIndex.create`: a UUID, as
 * `crypto.randomUUID()` makes. System names (`playground`, `global-tabs`)
 * and path-like ids are never listed as new documents.
 */
export const isNewDocumentId = (id: string): boolean => UUID.test(id);
