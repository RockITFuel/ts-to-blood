/**
 * What a permit is in one app. The tool follows the code, prints Blood and asks the prover for every app alike; who may do
 * something, and on what, is of the app itself. An app gives one value of `PermitModel`, and nothing in this file, or in the
 * files beside it, may know the words of one app.
 */

/** Something that a permit holds its owner to: a role, a part of the data, their own rows. */
export interface Claim {
  readonly id: string;
  /** For people: `the role of the caller`. */
  readonly words: string;
}

/** A question about the caller, as the source asks it. */
export interface AskedRight {
  /** The name of the guard. */
  readonly ask: string;
  readonly action?: string;
  /** What it is asked on, by key. */
  readonly on: Readonly<Record<string, string>>;
  readonly denied?: boolean;
}

/** An argument of a guard, as far as it can be followed. */
export interface Given {
  /** `input.teamId`, `"coach"`, or `?` with what stands there when nobody could follow it. */
  readonly text: string;
  /** The value of a text that stands in the source. */
  readonly literal?: string;
  /** Of an object that is written out. */
  readonly fields?: ReadonlyMap<string, Given>;
}

/** A guard of the source, by its own name and the end of its file: another function can have the same name. */
export interface Guard {
  readonly name: string;
  readonly file: string;
  /** `refuses`: it throws or fails by itself. `answers`: it gives yes or no, and the code around it refuses. */
  readonly how: "refuses" | "answers";
  /** The property of its answer that says yes: `granted`. */
  readonly yesIn?: string;
  /** What it gives back when somebody passes: `caller`. */
  readonly is?: string;
  /** What somebody hears whom it refuses. */
  readonly refusedAs: string;
  /** Asks no right by itself, such as "is anybody signed in". Without `gives` it is one of these. */
  readonly gives?: (args: readonly Given[]) => AskedRight | undefined;
}

/** How one permit stands to what the source asks. */
export interface Fit {
  /** Undefined when the source names no action: then the placeholder of the model stands there, and an open part. */
  readonly action: string | undefined;
  /** The functions that tell the framework what the permit is about, for a request of this type. */
  readonly about: (input: string) => readonly string[];
  /** Everything that the source asks and this permit does not, in words. Each one becomes an open part. */
  readonly uncovered: readonly string[];
}

export interface PermitKind<Proof> {
  readonly id: string;
  /** What it stands on, as Blood names it: the first type of the permit. */
  readonly blood: string;
  /** The claims that hold for whoever has it. */
  readonly carries: readonly string[];
  /** The definition of `blood`, when the framework does not have it. */
  readonly declares?: string;
  /** What the framework answers itself with this permit, as Blood names it. */
  readonly fails: readonly string[];
  /** Undefined when it is no permit for this. */
  readonly fits: (proof: Proof) => Fit | undefined;
}

/** Something about the access that is no right: said beside those that the permit does not ask. */
export interface Remark {
  readonly name: string;
  readonly why: string;
  readonly at?: string;
}

export interface PermitModel<Proof> {
  readonly claims: readonly Claim[];
  readonly guards: readonly Guard[];
  /** The first one that fits is taken, so the one that asks most of what the source asks stands first. */
  readonly permits: readonly PermitKind<Proof>[];
  /** An action that everybody holds, for an operation without one. */
  readonly placeholder: string;
  /** All that the source asks, in words. */
  readonly asked: (proof: Proof) => readonly string[];
  readonly remarks: (proof: Proof, chosen: Chosen<Proof>) => readonly Remark[];
  /** What keeps the rows of one apart from those of another, looked for in the keys of a record; undefined: this app has none. */
  readonly keyRemark: (keys: readonly string[]) => string | undefined;
  readonly blood: {
    readonly permit: (kind: string, action: string) => string;
    readonly action: (name: string, key: string) => string;
    readonly about: (kind: string, input: string, functions: readonly string[]) => string;
  };
}

export interface Chosen<Proof> {
  readonly kind: PermitKind<Proof>;
  readonly fit: Fit;
}

/** The permit for an operation. An app where none fits has an operation that nobody may do, so that is an error. */
export function chosenPermit<Proof>(model: PermitModel<Proof>, proof: Proof): Chosen<Proof> {
  for (const kind of model.permits) {
    const fit = kind.fits(proof);

    if (fit !== undefined) return { kind, fit };
  }

  throw new Error("No permit of this app fits, also not one that leaves everything open");
}
