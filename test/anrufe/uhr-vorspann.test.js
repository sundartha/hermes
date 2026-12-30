import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { angerufenerHebtAb, elGewaehlt, meldeEreignis, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, legeAnruf, neueAnrufNummer } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const KLINGELN_MS = 4_000;
const BIS_WIEDERGABE_LAEUFT_MS = 200;
const BIS_WIEDERGABE_ENDET_MS = 3_000;
const BIS_ELEVENLABS_ANNIMMT_MS = 700;
const BIS_VERBUNDEN_MS = 150;

const mandanten = vorspannMandanten({ kennung: "uhr_vorspann", anzahl: 1, angaben: { ownerName: "Jonas Beispiel" } });
let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env }, seed: seedState(mandanten.saat) });
  await uhrAnhalten(srv);
}, GRENZE);

after(() => srv?.stop(), GRENZE);

const warteAuf = (t, bedingung) => srv.warteBis(t, bedingung, [srv.vorspannAttrappe.ereignisse]);

function messwert({ callId, messung, feld }) {
  const zeile = srv.stdout.split("\n").find((text) => text.includes(` ${messung} `) && text.includes(`call=${callId}`));
  const wert = zeile?.split(" ").find((teil) => teil.startsWith(`${feld}=`));
  return wert === undefined ? null : Number(wert.slice(feld.length + 1));
}

async function gemessen(t, gesucht) {
  await warteAuf(t, () => messwert(gesucht) !== null);
  return messwert(gesucht);
}

async function telnyxAntwortetNach(t, { pfad, ms, ausloesen }) {
  const antworten = srv.vorspannAttrappe.halteAntwortZurueck(pfad);
  try {
    await ausloesen();
    await warteAuf(t, () => srv.vorspannAttrappe.pfade.includes(pfad));
    await uhrVorstellen(srv, ms);
  } finally {
    antworten();
  }
}

test("Vom Abheben bis zur Verbindung nennen Messwerte und bridged_at genau die vergangene Zeit", GRENZE, async (t) => {
  const callId = await legeAnruf(srv, neueAnrufNummer(0), mandanten.naechster());
  const angerufener = calleeVon(callId);
  await uhrVorstellen(srv, KLINGELN_MS);

  await telnyxAntwortetNach(t, {
    pfad: `/v2/calls/${angerufener}/actions/playback_start`,
    ms: BIS_WIEDERGABE_LAEUFT_MS,
    ausloesen: async () => {
      await angerufenerHebtAb(srv, callId, t.signal);
      await elGewaehlt(srv, callId, t.signal);
    },
  });
  assert.equal(await gemessen(t, { callId, messung: "playback_start", feld: "ms_seit_abheben" }), BIS_WIEDERGABE_LAEUFT_MS);

  await uhrVorstellen(srv, BIS_WIEDERGABE_ENDET_MS);
  await meldeEreignis(srv, callId, { typ: "call.playback.ended", bein: angerufener, status: "completed" });
  await warteAuf(t, async () => {
    const { calls } = await srv.leseSpeicher();
    return calls.find(({ id }) => id === callId).transcript.length > 0;
  });

  await uhrVorstellen(srv, BIS_ELEVENLABS_ANNIMMT_MS);
  await telnyxAntwortetNach(t, {
    pfad: `/v2/calls/${angerufener}/actions/bridge`,
    ms: BIS_VERBUNDEN_MS,
    ausloesen: () => meldeEreignis(srv, callId, { typ: "call.answered", bein: elVon(callId) }),
  });
  const abhebenBisAnnahme = BIS_WIEDERGABE_LAEUFT_MS + BIS_WIEDERGABE_ENDET_MS + BIS_ELEVENLABS_ANNIMMT_MS;
  assert.equal(await gemessen(t, { callId, messung: "el_angenommen", feld: "ms_seit_abheben" }), abhebenBisAnnahme);
  assert.equal(await gemessen(t, { callId, messung: "bridge", feld: "ms_seit_vorspann_ende" }), BIS_ELEVENLABS_ANNIMMT_MS + BIS_VERBUNDEN_MS);

  const { answeredAt, bridgedAt, startedAt } = await warteAuf(t, async () => {
    const { calls } = await srv.leseSpeicher();
    const anruf = calls.find(({ id }) => id === callId);
    return anruf.bridgedAt ? anruf : null;
  });
  assert.equal(Date.parse(answeredAt) - Date.parse(startedAt), KLINGELN_MS, "answered_at ist der Zeitpunkt des Abhebens");
  assert.equal(Date.parse(bridgedAt) - Date.parse(answeredAt), abhebenBisAnnahme + BIS_VERBUNDEN_MS, "bridged_at ist der Zeitpunkt der Verbindung");
});
