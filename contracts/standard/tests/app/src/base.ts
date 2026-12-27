import { os } from "a-server";
import { DATABASE } from "./env";

export const open = os;

export const database = () => DATABASE;
