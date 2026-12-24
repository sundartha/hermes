import { test } from "node:test";
import assert from "node:assert/strict";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const NUMMER = "+15005550006";
const MANDANT = "owner";
const ANBIETER = "telnyx";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { makePgTestStore } = await import("../pg-helpers.js");
const { poolAufPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const { store: andere, db } = await makePgTestStore();
poolAufPglite(db);
const speicher = await import("../../src/store.js").then(oeffneSpeicherAn);

const nummernDesSpeichers = async () => (await speicher.alleNummern()).map((nummer) => nummer.e164);

test("pg-Speicher: sieht eine Nummer, die eine andere Instanz angelegt hat, auch nach zustandNachladen", async () => {
  assert.deepEqual(await nummernDesSpeichers(), []);
  await andere.bootstrapTenant(NUMMER, MANDANT, ANBIETER);
  assert.deepEqual(await nummernDesSpeichers(), [NUMMER]);
  await speicher.zustandNachladen();
  assert.deepEqual(await nummernDesSpeichers(), [NUMMER]);
});
