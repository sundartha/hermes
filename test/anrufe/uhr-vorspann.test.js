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

async function telnyxAntwortetNach(t, { pfad, ms, ausloesen }) {
  const antworten = srv.vorspannAttrappe.halteAntwortZurueck(pfad);
  try {
    await ausloesen();
    await warteAuf(t, () => srv.vorspannAttrappe.pfade.includes(pfad));
    await uhrVorstellen(srv, ms);
  } finally {
    antworten();
  }
  await srv.hintergrund.abwarten();
}

test("Vom Abheben bis zur Verbindung speichert Hermes genau die vergangene Zeit", GRENZE, async (t) => {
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

  await uhrVorstellen(srv, BIS_WIEDERGABE_ENDET_MS);
  await meldeEreignis(srv, callId, { typ: "call.playback.ended", bein: angerufener, status: "completed" });
  await srv.hintergrund.abwarten();

  await uhrVorstellen(srv, BIS_ELEVENLABS_ANNIMMT_MS);
  await telnyxAntwortetNach(t, {
    pfad: `/v2/calls/${angerufener}/actions/bridge`,
    ms: BIS_VERBUNDEN_MS,
    ausloesen: () => meldeEreignis(srv, callId, { typ: "call.answered", bein: elVon(callId) }),
  });

  const { calls } = await srv.leseSpeicher();
  const { answeredAt, bridgedAt, startedAt } = calls.find(({ id }) => id === callId);
  assert.equal(Date.parse(answeredAt) - Date.parse(startedAt), 4_000, "answered_at ist der Zeitpunkt des Abhebens");
  assert.equal(Date.parse(bridgedAt) - Date.parse(answeredAt), 4_050, "bridged_at ist der Zeitpunkt der Verbindung: 200 + 3000 + 700 + 150 ms nach dem Abheben");
});
