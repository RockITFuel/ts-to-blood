/** Fails without the settings of a real server, as an app should. */
const read = (name: string): string => {
  throw new Error(`${name} is not set`);
};

export const DATABASE = read("DATABASE_URL");
