import { test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { bereitsGespeicherteAnbieterZeilen } from "../../src/elevenlabs/anbieter-zeilen.ts";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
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

async function mitLaufendemAnruf(lauf) {
  const el = await starteAnbieterAttrappe();
  const answeredAt = isoVor(FRISCH_S);
  const call = seedCall({
    id: ID,
    provider: "telnyx",
    twilioSid: `v3:${ID}`,
    maxDurationS: MAX_DAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt,
    startedAt: answeredAt,
    elevenlabsConversationId: CONV_ID,
    transcript: [{ role: "agent", text: VORSPANN, at: answeredAt }],
  });
  const srv = await starteHermesAufTestdatenbank({
    env: { ELEVENLABS_API_BASE: el.url, ELEVENLABS_API_KEY: "test-key", ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS), FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS) },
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

test("4396: ein laufender Anruf zeigt, was gesagt wurde, sobald der Anbieter es liefert: neue Zeilen kommen dazu, keine doppelt, und nach dem Ende ist das Transkript geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitLaufendemAnruf(async ({ srv, el }) => {
    el.setzeAntwort(null);
    const ohneGespraech = el.gets().length;
    await srv.warteBis(t, () => el.gets().length >= ohneGespraech + 2, [el.ereignisse]);
    assert.deepEqual(await texte(srv), [VORSPANN], "ein Abruf ohne Gespräch schreibt nichts");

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

const agent = (text) => ({ role: "agent", text });
const anrufer = (text) => ({ role: "caller", text });
const vomAgenten = (message) => ({ role: "agent", message });
const vomAnrufer = (message) => ({ role: "user", message });

for (const { fall, gespeichert, geliefert, schonDa } of [
  { fall: "nichts ist gespeichert", gespeichert: [], geliefert: [vomAgenten("Hallo")], schonDa: 0 },
  { fall: "nur der Vorspann ist gespeichert", gespeichert: [agent(VORSPANN)], geliefert: [vomAgenten("Guten Tag."), vomAnrufer("Ja, bitte?")], schonDa: 0 },
  {
    fall: "alle drei Zeilen stehen schon nach dem Vorspann",
    gespeichert: [agent(VORSPANN), agent("Guten Tag."), anrufer("Ja, bitte?"), agent("Einen Termin, bitte.")],
    geliefert: [vomAgenten("Guten Tag."), vomAnrufer("Ja, bitte?"), vomAgenten("Einen Termin, bitte.")],
    schonDa: 3,
  },
  { fall: "der Anrufer wiederholt den Satz des Agenten", gespeichert: [agent("Guten Tag.")], geliefert: [vomAnrufer("Guten Tag.")], schonDa: 0 },
  {
    fall: "vom gespeicherten Ende passt nur die letzte Zeile zur zweiten gelieferten",
    gespeichert: [agent("Davor"), anrufer("Ja, bitte?")],
    geliefert: [vomAgenten("Guten Tag."), vomAnrufer("Ja, bitte?"), vomAgenten("Einen Termin, bitte.")],
    schonDa: 0,
  },
  {
    fall: "die letzte gespeicherte Zeile ist die erste gelieferte",
    gespeichert: [agent("Davor"), agent("Guten Tag.")],
    geliefert: [vomAgenten("Guten Tag."), vomAnrufer("Ja, bitte?")],
    schonDa: 1,
  },
  { fall: "der Anbieter liefert die Regieanweisung mit, gespeichert ist der Satz ohne sie", gespeichert: [agent("Hallo")], geliefert: [vomAgenten("[laut] Hallo")], schonDa: 1 },
  {
    fall: "dieselbe Zeile kommt mehrfach vor, es zählt die längste Übereinstimmung",
    gespeichert: [anrufer("Ja."), anrufer("Ja.")],
    geliefert: [vomAnrufer("Ja."), vomAnrufer("Ja."), vomAnrufer("Ja.")],
    schonDa: 2,
  },
])
  test(`Wie viele gelieferte Zeilen schon im Transkript stehen: ${fall}`, () => {
    assert.equal(bereitsGespeicherteAnbieterZeilen(gespeichert, geliefert), schonDa);
  });
