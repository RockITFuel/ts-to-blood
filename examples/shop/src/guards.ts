export interface Caller {
  readonly id: string;
  readonly role: string;
}

export const withRole = (role: string) => (context: { readonly caller: Caller }) => {
  if (context.caller.role !== role) throw new Error("FORBIDDEN");
};
