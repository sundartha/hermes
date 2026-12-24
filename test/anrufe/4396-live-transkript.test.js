import { test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptGeschlossen } from "./transkript-protokoll.js";

const ZEITGRENZE_MS = 120_000;
const POLL_TAKT_MS = 100;
const FRISTEN_TAKT_MS = 40;
const MAX_DAUER_S = 3600;
const FRISCH_S = 5;
const GESPRAECH_S = 30;
const ID = "call_4396_live";
const BINDUNG_SETZEN_SQL = "UPDATE call SET el_bound_at = now() - make_interval(secs => $1) WHERE id = $2";
async function bindungSetzen(srv, id, vorS) {
  await srv.sql(BINDUNG_SETZEN_SQL, [vorS, id]);
  await setzeFrist(srv.sql, { callId: id, art: "abfrage", inZeit: `-${vorS} seconds` });
}
const VORSPANN = "Hallo, hier ist Hermes";
const ZEILEN = [
  { role: "agent", message: "Guten Tag, hier spricht ein KI-Assistent." },
  { role: "user", message: "Ja, bitte?" },
  { role: "agent", message: "Ich möchte einen Termin [laut] vereinbaren." },
  { role: "user", message: null },
  { role: "user", message: "Donnerstag passt." },
];
const SPRECHBAR = [
  "Guten Tag, hier spricht ein KI-Assistent.",
  "Ja, bitte?",
  "Ich möchte einen Termin vereinbaren.",
  "Donnerstag passt.",
];

const gespraech = (status, zeilen) => ({
  conversation_id: CONV_ID,
  status,
  transcript: zeilen,
  analysis: status === "done" ? { call_successful: "success", transcript_summary: "Termin vereinbart." } : null,
  metadata: { call_duration_secs: GESPRAECH_S, phone_call: { direction: "outbound", call_id: "sip_4396" } },
});

const anrufIn = (stand) => stand.calls.find((call) => call.id === ID);
const zeilenVon = async (srv) => anrufIn(await srv.leseSpeicher()).transcript;
const texte = async (srv) => (await zeilenVon(srv)).map((zeile) => zeile.text);

async function mitLaufendemAnruf(lauf, bisher = [{ role: "agent", text: VORSPANN }]) {
  const el = await starteAnbieterAttrappe();
  const answeredAt = isoVor(FRISCH_S);
  const call = seedCall({
    id: ID,
    provider: "telnyx",
    twilioSid: `v3:${ID}`,
    maxDurationS: MAX_DAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    diagnostic: true,
    answeredAt,
    startedAt: answeredAt,
    elevenlabsConversationId: CONV_ID,
    transcript: bisher.map((zeile) => ({ ...zeile, at: answeredAt })),
  });
  const srv = await starteHermesAufPglite({
    env: { ELEVENLABS_API_BASE: el.url, ELEVENLABS_API_KEY: "test-key", ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS), FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS), DIAGNOSTIC_RETENTION_DAYS: "7" },
    seed: seedState({ settings: { allowSummaries: false }, calls: [call] }),
  });
  try {
    await protokolliereTranskript(srv.sql);
    await bindungSetzen(srv, ID, FRISCH_S);
    await lauf({ srv, el });
  } finally {
    await srv.stop();
    await el.close();
  }
}

test("4396: laufender Anruf zeigt die Zeilen des Anbieters, neue Zeilen kommen dazu, nichts doppelt, bis zum Ende ohne Duplikate geschrieben, danach geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitLaufendemAnruf(async ({ srv, el }) => {
    el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
    await srv.warteBis(t, async () => (await zeilenVon(srv)).length >= 3);
    assert.equal(anrufIn(await srv.leseSpeicher()).status, "active");
    assert.deepEqual(await texte(srv), [VORSPANN, SPRECHBAR[0], SPRECHBAR[1]]);

    const abrufe = el.gets().length;
    await srv.warteBis(t, () => el.gets().length >= abrufe + 2, [el.ereignisse]);
    assert.deepEqual(await texte(srv), [VORSPANN, SPRECHBAR[0], SPRECHBAR[1]], "kein Duplikat bei unverändertem Stand");

    el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 3)));
    await srv.warteBis(t, async () => (await zeilenVon(srv)).length >= 4);
    assert.deepEqual(await texte(srv), [VORSPANN, ...SPRECHBAR.slice(0, 3)]);

    el.setzeAntwort(gespraech("done", ZEILEN));
    await srv.warteBis(t, async () => Boolean(anrufIn(await srv.leseSpeicher()).billedAt));
    await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, ID));
    assert.deepEqual((await geschriebeneZeilen(srv.sql, ID)).map((zeile) => zeile.text), SPRECHBAR, "jede Anbieterzeile genau einmal geschrieben");
    assert.deepEqual(await texte(srv), [], "nach dem Abschluss ist das Transkript geloescht");
  });
});

test("4396: ein Abruf ohne Gespräch schreibt nichts und stoppt den Takt nicht; gleicher Text anderer Rolle ist eine neue Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitLaufendemAnruf(async ({ srv, el }) => {
    el.setzeAntwort(null);
    const abrufe = el.gets().length;
    await srv.warteBis(t, () => el.gets().length >= abrufe + 2, [el.ereignisse]);
    assert.deepEqual(await texte(srv), [VORSPANN]);

    el.setzeAntwort(gespraech("in-progress", [{ role: "user", message: VORSPANN }]));
    await srv.warteBis(t, async () => (await zeilenVon(srv)).length >= 2);
    assert.deepEqual(await texte(srv), [VORSPANN, VORSPANN]);
    assert.deepEqual((await zeilenVon(srv)).map((zeile) => zeile.role), ["agent", "caller"]);
  });
});

test("4396: nur ein Teil des gespeicherten Endes passt zum Anfang der Anbieterzeilen: alle Anbieterzeilen kommen dazu", { timeout: ZEITGRENZE_MS }, async (t) => {
  const bisher = [{ role: "agent", text: "Davor" }, { role: "caller", text: SPRECHBAR[1] }];
  await mitLaufendemAnruf(async ({ srv, el }) => {
    el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 3)));
    await srv.warteBis(t, async () => (await zeilenVon(srv)).length >= 5);
    assert.deepEqual(await texte(srv), ["Davor", SPRECHBAR[1], ...SPRECHBAR.slice(0, 3)]);
  }, bisher);
});

test("4396: das letzte gespeicherte Stück ist der Anfang der Anbieterzeilen: nur der Rest kommt dazu", { timeout: ZEITGRENZE_MS }, async (t) => {
  const bisher = [{ role: "agent", text: "Davor" }, { role: "agent", text: SPRECHBAR[0] }];
  await mitLaufendemAnruf(async ({ srv, el }) => {
    el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 3)));
    await srv.warteBis(t, async () => (await zeilenVon(srv)).length >= 4);
    const abrufe = el.gets().length;
    await srv.warteBis(t, () => el.gets().length >= abrufe + 2, [el.ereignisse]);
    assert.deepEqual(await texte(srv), ["Davor", SPRECHBAR[0], SPRECHBAR[1], SPRECHBAR[2]]);
  }, bisher);
});
