import { createRequire } from "node:module";

import type { config as Konfiguration, MINUTENFAKTOR_SAETZE as MinutenfaktorSaetze } from "../config.ts";

const ladeBeiBedarf: (pfad: string) => { config: typeof Konfiguration; MINUTENFAKTOR_SAETZE: typeof MinutenfaktorSaetze } = createRequire(import.meta.url);

export function konfiguration(): typeof Konfiguration {
  return ladeBeiBedarf("../config.ts").config;
}

export function minutenfaktorSaetze(): typeof MinutenfaktorSaetze {
  return ladeBeiBedarf("../config.ts").MINUTENFAKTOR_SAETZE;
}
