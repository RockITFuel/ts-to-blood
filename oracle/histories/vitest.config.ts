import { defineConfig } from "vitest/config";

/** `*.oracle.ts` need a bench and are run by `run.ts`; `tests/` need nothing. */
export default defineConfig({
  test: { include: ["tests/*.test.ts"], testTimeout: 600_000 },
});
