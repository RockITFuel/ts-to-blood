/** Text as a Blood string literal; `$` begins an interpolation there, and `$$` is the character. */
export const quoted = (text: string) =>
  JSON.stringify(text)
    .replaceAll("$", "$$$$")
    .replaceAll(
      /(?<!\\)((?:\\\\)*)\\(?:u([0-9a-f]{4})|([bf]))/gu,
      (_, before: string, code: string | undefined, letter: string | undefined) =>
        `${before}\\u{${code === undefined ? (letter === "b" ? "8" : "c") : code.replace(/^0+(?=.)/u, "")}}`,
    );

/** A number as a Blood `f64` literal. */
export function float(value: number): string {
  const text = String(value);

  if (/^-?\d+$/u.test(text)) return `${text}.0`;

  if (/^-?\d+\.\d+$/u.test(text)) return text;

  throw new Error(`${text} has no plain decimal form`);
}
