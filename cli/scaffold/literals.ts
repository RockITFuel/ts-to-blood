import { createHash } from "node:crypto";

/** Texts and names as Blood writes them. */

/** A dollar is written twice: `${` opens code in a text of Blood. */
export const textLiteral = (text: string): string =>
  `"${text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t")
    .replaceAll("\r", "\\r")
    .replaceAll("$", "$$$$")}"`;

const words = (text: string) =>
  text
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .split(/[^A-Za-z0-9]+/u)
    .filter((word) => word !== "");

/** `notifications.preferences.save` is `NotificationsPreferencesSave`. */
export function typeName(text: string, most = 8): string {
  const name = words(text)
    .slice(0, most)
    .map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join("");

  if (name === "") return `Part${createHash("sha256").update(text).digest("hex").slice(0, 6)}`;

  return /^\d/u.test(name) ? `N${name}` : name;
}

export const snakeName = (text: string): string => words(text).join("_").toLowerCase();

/** Gives each name once: a second `StepsOpen` is `StepsOpen2`. */
export class Names {
  readonly #taken: Set<string>;

  constructor(taken: Iterable<string> = []) {
    this.#taken = new Set(taken);
  }

  unique(wanted: string): string {
    let name = wanted;

    for (let next = 2; this.#taken.has(name); next += 1) name = `${wanted}${next}`;
    this.#taken.add(name);

    return name;
  }
}
