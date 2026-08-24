/**
 * Minimal logger wrapping `console`.
 *
 * One indirection layer so a future logger swap (pino, winston, etc.) is a
 * single-file change instead of a codebase-wide grep. Every log line includes
 * a source-name prefix so multi-source runs remain readable.
 */

/** Log at "info" level (routine progress: source completed, run finished, etc.). */
export const info = (source: string, message: string): void => {
  console.log(`  [${source}] ${message}`);
};

/**
 * Log at "warn" level. Used for degraded-but-continuing conditions
 * (source missing config, non-fatal API glitch, etc.).
 */
export const warn = (source: string, message: string): void => {
  console.warn(`  [${source}] WARN: ${message}`);
};

/** Log at "error" level. Used when a source fails; the run typically continues. */
export const error = (source: string, message: string): void => {
  console.error(`  [${source}] ERROR: ${message}`);
};

/** Bare header line (no source prefix). Used for top-level pipeline phases. */
export const header = (message: string): void => {
  console.log(message);
};
