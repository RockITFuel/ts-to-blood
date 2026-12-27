import { defineConfig } from "../../config.ts";

/** A made-up shop: roles only, one middleware, one mail SDK. */
export default defineConfig({
  procedures: { middleware: ["use"], handler: ["handler"], roots: ["procedure"] },
  permits: {
    guards: [
      {
        name: "withRole",
        file: "src/guards.ts",
        how: "refuses",
        refusedAs: "FORBIDDEN",
        gives: ([role]) =>
          role?.literal === undefined
            ? undefined
            : { ask: "role", action: `role:${role.literal}`, on: {} },
      },
    ],
    tenantKeys: [],
  },
  types: { OrderId: "shop.OrderId" },
  outside: [{ matches: /^MailClient\.send$/, port: "shop.Mailer" }],
  libraries: /^zod(?:\/|$)/,
  database: /^(?:pg|drizzle-orm)(?:\/|$)/,
  jobs: { starts: [], classes: {} },
});
