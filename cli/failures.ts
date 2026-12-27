/** The target is wrong: an unknown or ambiguous name, a file that is not there. Exit code 1, and no stack. */
export class WrongTarget extends Error {
  override readonly name = "WrongTarget";
}
