import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { mitZweiInstanzenUndGespraechsende, sendeEnde } from "./zwei-instanzen-kernwege-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const VORSPANN_ZEILEN = 1;
const GESPRAECH = Object.freeze([
  { role: "agent", message: "Guten Tag, ich rufe wegen des Termins an." },
  { role: "user", message: "Ja, worum geht es genau?" },
  { role: "agent", message: "Ich moechte einen Termin am Donnerstag vereinbaren." },
  { role: "user", message: "Donnerstag um zehn Uhr passt." },
]);
const GESPRAECH_TEXTE = GESPRAECH.map((zeile) => zeile.message);
const ZEILEN_SQL = "SELECT text FROM transcript_segment WHERE call_id = $1 ORDER BY id";
const BRUECKE_SQL = "SELECT bridged_at IS NOT NULL AS verbunden FROM call WHERE id = $1";

async function endeInReihenfolge(t, [erste, zweite]) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzenUndGespraechsende(t, async ({ a, b, sql, rufeAn, transkriptVon, beendeGespraech, aenderungen }) => {
    const instanzen = { a, b };
    const callId = await rufeAn(a);
    const lies = async () => (await sql(ZEILEN_SQL, [callId])).rows.map((zeile) => zeile.text);
    const mindestensZeilen = (mindestens) =>
      warteBis(t, { quellen: [aenderungen] }, async () => {
        const zeilen = await lies();
        return zeilen.length >= mindestens && zeilen;
      });
    const [vorspann] = await mindestensZeilen(VORSPANN_ZEILEN);
    await warteBis(t, { quellen: [aenderungen] }, async () => (await sql(BRUECKE_SQL, [callId])).rows[0]?.verbunden === true);
    beendeGespraech(`conv_${callId}`, GESPRAECH);
    await sendeEnde(instanzen[erste], callId);
    await mindestensZeilen(VORSPANN_ZEILEN + GESPRAECH.length);
    await sendeEnde(instanzen[zweite], callId);
    const erwartet = [vorspann, ...GESPRAECH_TEXTE];
    assert.deepEqual(await lies(), erwartet);
    assert.deepEqual(await transkriptVon(a, callId), erwartet);
    assert.deepEqual(await transkriptVon(b, callId), erwartet);
  });
}

test("T8 Ende auf A, dann auf B: beide Instanzen zeigen den Vorspann zuerst und jede Anbieter-Zeile genau einmal in gesprochener Reihenfolge", { timeout: ZEITGRENZE_MS }, (t) =>
  endeInReihenfolge(t, ["a", "b"]));

test("T8 Ende auf B, dann auf A: beide Instanzen zeigen den Vorspann zuerst und jede Anbieter-Zeile genau einmal in gesprochener Reihenfolge", { timeout: ZEITGRENZE_MS }, (t) =>
  endeInReihenfolge(t, ["b", "a"]));
