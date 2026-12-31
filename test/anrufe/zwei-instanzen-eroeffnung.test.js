import assert from "node:assert/strict";
import { test } from "node:test";

import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { initAuf, platziereAuf } from "./zwei-instanzen-kernwege-hilfen.js";
import { HTTP_OK, ereignis, mitAnbieter } from "./vorspann-zwei-instanzen-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const EINMAL = 1;
const GRUSS = "Hallo,";
const KI_HINWEIS = "ich bin der KI-Assistent von Jonas Beispiel";
const ANSCHLUSS = "";
const TEXT_SQL = "SELECT text FROM vorspann_zustand WHERE call_id = $1";

const vorkommen = (text, teil) => text.split(teil).length - EINMAL;

test("Wechselt das Gespräch nach der Eröffnung auf den anderen Server, sagt der Agent sie dort nicht noch einmal und kennt ihren Wortlaut", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitAnbieter(t, async ({ a: vorspann, b: andererServer, sql, signer, aufrufe, warteBis }) => {
    const callId = await platziereAuf(vorspann, sql, "de");
    assert.equal((await ereignis(signer, vorspann, { callId, art: "call.answered" })).status, HTTP_OK);
    await warteBis(t, () => aufrufe.wiedergaben.length === EINMAL);
    const { rows } = await sql(TEXT_SQL, [callId]);
    const gesprochen = rows[0].text;
    assert.ok(gesprochen.startsWith(GRUSS), gesprochen);
    assert.equal(vorkommen(gesprochen, KI_HINWEIS), EINMAL);
    const anderer = await initAuf(andererServer, sql, callId);
    assert.equal(anderer.conversation_config_override.agent.first_message, ANSCHLUSS);
    assert.equal(anderer.dynamic_variables.eroeffnung_gesagt, gesprochen);
    const wieder = await initAuf(vorspann, sql, callId);
    assert.equal(wieder.conversation_config_override.agent.first_message, ANSCHLUSS);
    assert.equal(aufrufe.wiedergaben.length, EINMAL);
  });
});
