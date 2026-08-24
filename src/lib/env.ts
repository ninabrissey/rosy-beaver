/**
 * Environment-variable loader factory.
 *
 * Each source module owns its own env slice, validated with Zod, cached after
 * first call. Reasons for this shape:
 *
 * 1. **Lazy access.** Reading `process.env.X` at module load freezes the value
 *    at import time, which breaks tools that populate env vars after import
 *    (e.g., `--env-file`). Wrapping in a function defers the read.
 * 2. **Per-source failure.** If GitHub env is missing but ADO is fine, the ADO
 *    run should succeed. Per-source loaders isolate the failure.
 * 3. **Clear error messages.** Zod's error text tells you exactly which env
 *    var is missing or malformed, tagged with the source name.
 */

import type { ZodType, infer as zInfer } from 'zod';

/**
 * Build a lazy, validated, cached env accessor for a given source.
 *
 * @param schema - Zod schema describing the env vars this source needs
 * @param sourceName - short tag included in error messages (e.g., 'ado')
 * @returns a function that returns the validated env object, memoized after
 *   the first call. Throws with a source-tagged error message if validation
 *   fails.
 */
export function createEnvLoader<T extends ZodType>(schema: T, sourceName: string): () => zInfer<T> {
  let cached: zInfer<T> | undefined;
  return () => {
    if (cached === undefined) {
      const result = schema.safeParse(process.env);
      if (!result.success) {
        throw new Error(
          `[${sourceName}] env validation failed: ${result.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
        );
      }
      cached = result.data;
    }
    return cached;
  };
}
