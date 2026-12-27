import { expect, test } from "bun:test";
import { pairsOf } from "../src/pairs.ts";

test("every filter is on and off, and so is every pair, with far fewer requests than all", () => {
  const names = ["kind", "q", "role", "choices", "monitoring"] as const;
  const requests = pairsOf(names.map((name) => ({ [name]: true })));
  expect(requests.length).toBeLessThan(10);

  for (const one of names)
    for (const other of names) {
      if (one === other) continue;

      const ways = new Set(requests.map((request) => `${one in request} ${other in request}`));
      expect(ways.size).toBe(4);
    }
});
