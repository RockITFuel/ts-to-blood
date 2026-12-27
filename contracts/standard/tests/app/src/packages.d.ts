/** Packages that are not installed: a stand-in takes their place when the app is read. */
declare module "a-server" {
  interface Builder {
    input<Given>(schema: { readonly _output: Given }): {
      handler<Value>(run: (given: { readonly input: Given }) => Value): Value;
    };
  }

  export const os: Builder;

  export const mostItems: number;
}
