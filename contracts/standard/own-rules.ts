/**
 * Generated wire contracts depend only on `wire` from `RockITFuel/blood-libs`.
 * Helpers that a schema needs beyond `wire` are emitted inline so the file compiles standalone.
 */

const CHARACTERS = `priv fn characters(text: str) -> u64 {
    let count: u64 = 0
    for _ in text.chars() { count += 1 }
    count
}`;

const OWN: ReadonlyMap<string, string> = new Map([
  ["min_chars", "priv fn min_chars(text: str, n: u64) -> bool { characters(text) >= n }"],
  ["max_chars", "priv fn max_chars(text: str, n: u64) -> bool { characters(text) <= n }"],
]);

export function withOwnRules(blood: string): string {
  const used = [...OWN].filter(([name]) => blood.includes(`wire.${name}(`));

  if (used.length === 0) return blood;

  const own = used.reduce((text, [name]) => text.replaceAll(`wire.${name}(`, `${name}(`), blood);

  return [own, CHARACTERS, ...used.map(([, source]) => source)].join("\n\n");
}
