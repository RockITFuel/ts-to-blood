/** What the types of `pg` leave out: how the driver turns a value into what it sends. */
declare module "pg/lib/utils" {
  import type { Value } from "./driver.ts";

  export const prepareValue: (value: Value) => Buffer | string | null | undefined;
}
