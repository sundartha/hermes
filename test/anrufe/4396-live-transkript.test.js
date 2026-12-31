import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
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

const agent = (text) => ({ role: "agent", text });
const anrufer = (text) => ({ role: "caller", text });
const vomAgenten = (message) => ({ role: "agent", message });
const vomAnrufer = (message) => ({ role: "user", message });

const UEBERLAPPUNGEN = [
  {
    name: "Sagt der Anrufer denselben Satz wie der Agent, steht er als eigene Zeile im Transkript",
    kennung: "andere_rolle",
    gespeichert: [agent("Guten Tag.")],
    geliefert: [vomAnrufer("Guten Tag.")],
    transkript: [agent("Guten Tag."), anrufer("Guten Tag.")],
  },
  {
    name: "Passt nur ein Teil des gespeicherten Endes zu den gelieferten Zeilen, kommen alle gelieferten dazu",
    kennung: "teil_passt",
    gespeichert: [agent("Davor"), anrufer("Ja, bitte?")],
    geliefert: [vomAgenten("Guten Tag."), vomAnrufer("Ja, bitte?"), vomAgenten("Einen Termin, bitte.")],
    transkript: [agent("Davor"), anrufer("Ja, bitte?"), agent("Guten Tag."), anrufer("Ja, bitte?"), agent("Einen Termin, bitte.")],
  },
  {
    name: "Ist die letzte gespeicherte Zeile die erste gelieferte, kommt nur der Rest dazu",
    kennung: "rest_fehlt",
    gespeichert: [agent("Davor"), agent("Guten Tag.")],
    geliefert: [vomAgenten("Guten Tag."), vomAnrufer("Ja, bitte?")],
    transkript: [agent("Davor"), agent("Guten Tag."), anrufer("Ja, bitte?")],
  },
  {
    name: "Sagt der Anrufer dreimal dasselbe und zwei davon sind gespeichert, kommt genau eine Zeile dazu",
    kennung: "wiederholung",
    gespeichert: [anrufer("Ja."), anrufer("Ja.")],
    geliefert: [vomAnrufer("Ja."), vomAnrufer("Ja."), vomAnrufer("Ja.")],
    transkript: [anrufer("Ja."), anrufer("Ja."), anrufer("Ja.")],
  },
].map((fall) => ({ ...fall, id: `call_4396_${fall.kennung}`, conversationId: `conv_4396_${fall.kennung}` }));

const gespraech = (status, zeilen, conversationId = CONV_ID) => ({
  conversation_id: conversationId,
  status,
  transcript: zeilen,
  analysis: status === "done" ? { call_successful: "success", transcript_summary: "Termin vereinbart." } : null,
  metadata: { call_duration_secs: GESPRAECH_S, phone_call: { direction: "outbound", call_id: "sip_4396" } },
});

const anrufIn = (stand, id = ID) => stand.calls.find((call) => call.id === id);
const zeilenVon = async (id = ID) => anrufIn(await srv.leseSpeicher(), id).transcript;
const texte = async () => (await zeilenVon()).map((zeile) => zeile.text);

function laufenderAnruf({ id, conversationId, gespeichert }) {
  const answeredAt = isoVor(FRISCH_S);
  return seedCall({
    id,
    provider: "telnyx",
    twilioSid: `v3:${id}`,
    maxDurationS: MAX_DAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt,
    startedAt: answeredAt,
    elevenlabsConversationId: conversationId,
    transcript: gespeichert.map((zeile) => ({ ...zeile, at: answeredAt })),
  });
}

let el;
let srv;

before(async () => {
  el = await starteAnbieterAttrappe();
  el.setzeAntwort(null);
  for (const { conversationId, geliefert } of UEBERLAPPUNGEN)
    el.antwortJeGespraech.set(conversationId, gespraech("in-progress", geliefert, conversationId));
  const anrufe = [{ id: ID, conversationId: CONV_ID, gespeichert: [agent(VORSPANN)] }, ...UEBERLAPPUNGEN];
  srv = await starteHermesAufTestdatenbank({
    env: { ELEVENLABS_API_BASE: el.url, ELEVENLABS_API_KEY: "test-key", ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS), FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS) },
    seed: seedState({ settings: { allowSummaries: false }, calls: anrufe.map(laufenderAnruf) }),
  });
  await protokolliereTranskript(srv.sql);
  for (const { id } of anrufe) await bindungSetzen(srv, id, FRISCH_S);
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await el?.close();
});

test("4396: ein laufender Anruf zeigt, was gesagt wurde, sobald der Anbieter es liefert: neue Zeilen kommen dazu, keine doppelt, und nach dem Ende ist das Transkript geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ohneGespraech = el.gets().length;
  await srv.warteBis(t, () => el.gets().length >= ohneGespraech + 2, [el.ereignisse]);
  assert.deepEqual(await texte(), [VORSPANN], "ein Abruf ohne Gespräch schreibt nichts");

  el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
  await srv.warteBis(t, async () => (await zeilenVon()).length >= 3);
  assert.equal(anrufIn(await srv.leseSpeicher()).status, "active");
  assert.deepEqual(await texte(), [VORSPANN, SPRECHBAR[0], SPRECHBAR[1]]);

  const abrufe = el.gets().length;
  await srv.warteBis(t, () => el.gets().length >= abrufe + 2, [el.ereignisse]);
  assert.deepEqual(await texte(), [VORSPANN, SPRECHBAR[0], SPRECHBAR[1]], "kein Duplikat bei unverändertem Stand");

  el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 3)));
  await srv.warteBis(t, async () => (await zeilenVon()).length >= 4);
  assert.deepEqual(await texte(), [VORSPANN, ...SPRECHBAR.slice(0, 3)]);

  el.setzeAntwort(gespraech("done", ZEILEN));
  await srv.warteBis(t, async () => Boolean(anrufIn(await srv.leseSpeicher()).billedAt));
  await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, ID));
  assert.deepEqual((await geschriebeneZeilen(srv.sql, ID)).map((zeile) => zeile.text), SPRECHBAR, "jede Anbieterzeile genau einmal geschrieben");
  assert.deepEqual(await texte(), [], "nach dem Abschluss ist das Transkript geloescht");
});

for (const { name, id, conversationId, transkript } of UEBERLAPPUNGEN)
  test(name, { timeout: ZEITGRENZE_MS }, async (t) => {
    await srv.warteBis(t, () => el.gets(conversationId).length >= 3, [el.ereignisse]);
    assert.deepEqual((await zeilenVon(id)).map(({ role, text }) => ({ role, text })), transkript);
  });
