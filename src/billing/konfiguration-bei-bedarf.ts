import { createRequire } from "node:module";

import type { config as Konfiguration } from "../config.ts";

const ladeBeiBedarf: (pfad: string) => { config: typeof Konfiguration } = createRequire(import.meta.url);

export function konfiguration(): typeof Konfiguration {
  return ladeBeiBedarf("../config.ts").config;
}
