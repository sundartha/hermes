import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { mitZweiInstanzenUndGespraechsende, sendeEnde } from "./zwei-instanzen-kernwege-hilfen.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptGeschlossen } from "./transkript-protokoll.js";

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
    await protokolliereTranskript(sql);
    const instanzen = { a, b };
    const callId = await rufeAn(a);
    const geschrieben = async () => (await geschriebeneZeilen(sql, callId)).map((zeile) => zeile.text);
    const mindestensZeilen = (mindestens) =>
      warteBis(t, { quellen: [aenderungen] }, async () => {
        const zeilen = await geschrieben();
        return zeilen.length >= mindestens && zeilen;
      });
    const [vorspann] = await mindestensZeilen(VORSPANN_ZEILEN);
    await warteBis(t, { quellen: [aenderungen] }, async () => (await sql(BRUECKE_SQL, [callId])).rows[0]?.verbunden === true);
    beendeGespraech(`conv_${callId}`, GESPRAECH);
    await sendeEnde(instanzen[erste], callId);
    await mindestensZeilen(VORSPANN_ZEILEN + GESPRAECH.length);
    await sendeEnde(instanzen[zweite], callId);
    await warteBis(t, { quellen: [aenderungen] }, () => transkriptGeschlossen(sql, callId));
    assert.deepEqual(await geschrieben(), [vorspann, ...GESPRAECH_TEXTE], "jede Zeile genau einmal, der Vorspann zuerst, in gesprochener Reihenfolge");
    assert.deepEqual((await sql(ZEILEN_SQL, [callId])).rows, [], "nach dem Abschluss ist das Transkript geloescht");
    assert.deepEqual(await transkriptVon(a, callId), []);
    assert.deepEqual(await transkriptVon(b, callId), []);
  });
}

test("T8 Ende auf A, dann auf B: Hermes schreibt den Vorspann zuerst und jede Anbieter-Zeile genau einmal in gesprochener Reihenfolge, danach ist das Transkript auf beiden Instanzen geloescht", { timeout: ZEITGRENZE_MS }, (t) =>
  endeInReihenfolge(t, ["a", "b"]));

test("T8 Ende auf B, dann auf A: Hermes schreibt den Vorspann zuerst und jede Anbieter-Zeile genau einmal in gesprochener Reihenfolge, danach ist das Transkript auf beiden Instanzen geloescht", { timeout: ZEITGRENZE_MS }, (t) =>
  endeInReihenfolge(t, ["b", "a"]));
