import assert from "node:assert/strict";

import { startServer } from "../helpers.js";

const BOOTSTRAP_E164 = "+15005550006";
const BOOTSTRAP_PROVIDER = "telnyx";
const PGBOUNCER_VARIABLE = "HERMES_TEST_PGBOUNCER_URL";

export function pgStartUmgebung(adresse, zusatz = {}) {
  return {
    DATABASE_URL: adresse,
    BOOTSTRAP_E164,
    BOOTSTRAP_PROVIDER,
    ...zusatz,
  };
}

export function verteilerUmgebung() {
  const adresse = process.env[PGBOUNCER_VARIABLE];
  assert.ok(adresse || !process.env.CI, `${PGBOUNCER_VARIABLE} fehlt unter CI: Tests mit mehreren Servern laufen dort hinter PgBouncer und nicht still an ihm vorbei`);
  return adresse ? { DATABASE_POOLER_URL: adresse } : {};
}

export function verteilerOderUeberspringen(t) {
  const { DATABASE_POOLER_URL } = verteilerUmgebung();
  if (!DATABASE_POOLER_URL) t.skip(`kein PgBouncer, übersprungen (${PGBOUNCER_VARIABLE} fehlt)`);
  return DATABASE_POOLER_URL;
}

export const pgSpeicherUmgebung = (adresse) => ({ DATABASE_URL: adresse });

export const pgSpeicherKonfiguration = (adresse) => ({ databaseUrl: adresse });

export async function mitGestartetemHermes(adresse, zusatz, aktion) {
  const prozess = await startServer({ env: pgStartUmgebung(adresse, zusatz) });
  try {
    return await aktion(prozess);
  } finally {
    await prozess.stop();
  }
}
