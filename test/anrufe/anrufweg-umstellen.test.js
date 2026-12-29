import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { calleeVon, elVon, meldePfad, starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997488";
const HEUTIGE_METHODE = { ...NEUER_WEG, OUTBOUND_WEG: "telnyx_vorspann" };
const GESPRAECH_MS = 90_000;
const VORSPRUNG_MS = 120_000;

async function starteAnrufAnsZiel(srv) {
  const { status, koerper } = await starteAnruf(srv, ZIEL);
  assert.equal(status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

const gespeichert = async (srv, callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);

async function stelleUm(t, srv, weg) {
  const umgestellt = await srv.neustart({ env: { OUTBOUND_WEG: weg } });
  t.after(() => umgestellt.stop());
  await uhrAnhalten(umgestellt);
  await uhrVorstellen(umgestellt, VORSPRUNG_MS);
  return umgestellt;
}

async function endeVon(srv, callId) {
  const [{ status, failure_reason: grund, minuten, buchungen }] = (await srv.sql(ENDE_SQL, [callId])).rows;
  return { status, grund, minuten, buchungen };
}

const nachDerGespraechsdauer = ({ startedAt }) => new Date(Date.parse(startedAt) + GESPRAECH_MS).toISOString();

async function meldeZumAnruf({ srv, signer }, callId, angaben) {
  const meldung = leitungsmeldung(signer, { von: EIGENE_NUMMER, an: ZIEL, ...angaben });
  const { status } = await abrufMitFrist(`${srv.localUrl}${meldePfad(callId, angaben.leitung)}`, meldung);
  assert.equal(status, 200, `Hermes nimmt ${angaben.typ} für ${angaben.leitung} an`);
}

async function verbindeUeberTelnyx(t, hermes, callId) {
  const { srv, anbieter } = hermes;
  const melde = (typ, leitung, ursache) => meldeZumAnruf(hermes, callId, { typ, leitung, ursache });
  const bis = (bedingung) => srv.warteBis(t, async () => bedingung(await gespeichert(srv, callId)), [anbieter.ereignisse]);
  await melde("call.answered", calleeVon(callId));
  await bis(({ elCallControlId }) => elCallControlId === elVon(callId));
  await melde("call.playback.ended", calleeVon(callId), { status: "completed" });
  await melde("call.answered", elVon(callId));
  await bis(({ bridgedAt }) => Boolean(bridgedAt));
}

test("Stellt der Betreiber auf die heutige Methode zurück, während ein von ElevenLabs gewähltes Gespräch läuft, endet es beim Auflegen als abgeschlossen, mit seinen Minuten", ZEITGRENZE, async (t) => {
  const { srv, signer } = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAnsZiel(srv);
  const anruf = await gespeichert(srv, callId);
  const meldung = (angaben) => leitungsmeldung(signer, { leitung: "leitung_1", von: EIGENE_NUMMER, an: ZIEL, ...angaben });
  assert.equal(await stelleMeldungZu(srv, meldung({ typ: "call.answered" })), 200);

  const umgestellt = await stelleUm(t, srv, "telnyx_vorspann");
  assert.equal((await endeVon(umgestellt, callId)).status, "active", "nach dem Umstellen läuft das Gespräch weiter");
  const aufgelegt = meldung({ typ: "call.hangup", um: nachDerGespraechsdauer(anruf), ursache: NACH_GESPRAECH_AUFGELEGT });
  assert.equal(await stelleMeldungZu(umgestellt, aufgelegt), 200);

  assert.deepEqual(await endeVon(umgestellt, callId), { status: "completed", grund: null, minuten: 2, buchungen: 1 });
});

test("Stellt der Betreiber auf den neuen Weg um, während ein von Hermes über Telnyx gewähltes Gespräch läuft, endet es beim Auflegen als abgeschlossen, mit seinen Minuten", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: HEUTIGE_METHODE });
  const { srv, signer } = hermes;
  const callId = await starteAnrufAnsZiel(srv);
  const anruf = await gespeichert(srv, callId);
  await verbindeUeberTelnyx(t, hermes, callId);

  const umgestellt = await stelleUm(t, srv, "elevenlabs");
  assert.equal((await endeVon(umgestellt, callId)).status, "active", "nach dem Umstellen läuft das Gespräch weiter");
  await meldeZumAnruf({ srv: umgestellt, signer }, callId, { typ: "call.hangup", leitung: calleeVon(callId), um: nachDerGespraechsdauer(anruf), ursache: NACH_GESPRAECH_AUFGELEGT });

  assert.deepEqual(await endeVon(umgestellt, callId), { status: "completed", grund: null, minuten: 2, buchungen: 1 });
});
