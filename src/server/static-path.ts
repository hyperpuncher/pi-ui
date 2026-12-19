import { fileURLToPath } from "node:url";

export const staticRoot = fileURLToPath(new URL("../../static", import.meta.url));
