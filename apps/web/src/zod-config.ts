/**
 * Must be imported before the protocol package. The content policy forbids `eval`; without this the schema library
 * probes for it, which the browser reports as a policy violation.
 */
const shared = globalThis as { __zod_globalConfig?: { jitless?: boolean } };
shared.__zod_globalConfig = { ...shared.__zod_globalConfig, jitless: true };

export {};
