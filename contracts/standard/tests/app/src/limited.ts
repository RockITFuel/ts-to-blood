import { mostItems } from "a-server";
import { z } from "zod";

export const Few = z.array(z.string()).max(mostItems);
