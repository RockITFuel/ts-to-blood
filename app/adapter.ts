import type { Adapter } from "../cli/check/adapter.ts";
import { readSourceConfig } from "../source-config.ts";
import type { Loaded } from "./load.ts";

/** What `check` asks of a repository: its own when the config gives one, else what the config and `source.json` say. */
export async function adapterOf({ config, sourceFile }: Loaded): Promise<Adapter> {
  if (config.adapter !== undefined) return config.adapter();

  const leftOut = (readSourceConfig(sourceFile).translated?.leftOut ?? []).map(
    (pattern) => new RegExp(pattern, "u"),
  );

  return {
    filesOfName: () => undefined,
    isLeftOut: (file) => file.endsWith(".d.ts") || leftOut.some((pattern) => pattern.test(file)),
    outside: config.database,
    isPureOptional: true,
    layersOf: async () => [],
  };
}
