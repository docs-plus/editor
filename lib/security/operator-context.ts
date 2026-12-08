/**
 * The operator's direct connections (`openDirectConnection` from the admin
 * listener, e.g. a share comment takedown) carry this context. Hooks skip
 * their counters and the memory budget for it. Only server code sets it:
 * a client's context starts empty and no client input reaches it.
 * Dependency-free, so the document guard can import it without the stores.
 */
export const OPERATOR_CONTEXT = { operator: true } as const;

export const isOperatorContext = (context: unknown): boolean =>
  (context as { operator?: unknown } | undefined)?.operator === true;
