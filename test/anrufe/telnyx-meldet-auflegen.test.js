import assert from "node:assert/strict";
import { test } from "node:test";

import { speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { werkzeug } from "./gespraech-nach-auflegen.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { BESETZT, leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { geschriebeneZeilen, protokolliereTranskript } from "./transkript-protokoll.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997488";
const ERSTER_SATZ =
  "Hallo, hier ist Hermes. Es geht um Folgendes: Termin am Donnerstag vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";
const ZUSAMMENFASSUNG = "Termin am Donnerstag um 10 Uhr vereinbart.";
const GESPRAECH_FERTIG = {
  status: "done",
  transcript: [
    { role: "agent", message: ERSTER_SATZ },
    { role: "user", message: "Donnerstag um zehn passt." },
  ],
  metadata: { call_duration_secs: 120, error: null },
};

const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

const meldungZu = ({ signer }, angaben) => leitungsmeldung(signer, { leitung: "leitung_1", von: EIGENE_NUMMER, an: ZIEL, ...angaben });
const melde = async (hermes, angaben) => stelleMeldungZu(hermes.srv, meldungZu(hermes, angaben));

async function endeVon(srv, callId) {
  const [zeile] = (await srv.sql(ENDE_SQL, [callId])).rows;
  return {
    status: zeile.status,
    grund: zeile.failure_reason,
    beendetUm: zeile.ended_at && new Date(zeile.ended_at).toISOString(),
    minuten: zeile.minuten,
    buchungen: zeile.buchungen,
  };
}

async function starteAnrufAnsZiel(srv) {
  const { status, koerper } = await starteAnruf(srv, ZIEL);
  assert.equal(status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

async function gespraechVonZweiMinuten(t, { env, fertigeGespraeche, vorDemStart = async () => {} } = {}) {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...env }, fertigeGespraeche });
  const { srv } = hermes;
  await vorDemStart(srv);
  await uhrAnhalten(srv);
  const callId = await starteAnrufAnsZiel(srv);
  const { startedAt } = (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);
  await uhrVorstellen(srv, 10_000);
  assert.equal(await melde(hermes, { typ: "call.answered", um: spaeter(startedAt, 5_000) }), 200);
  await uhrVorstellen(srv, 180_000);
  const aufgelegtUm = spaeter(startedAt, 125_000);
  const aufgelegt = { typ: "call.hangup", um: aufgelegtUm, ursache: NACH_GESPRAECH_AUFGELEGT };
  return { hermes, srv, callId, aufgelegtUm, aufgelegt };
}

test("Legt der Angerufene nach zwei Minuten auf, ist der Anruf abgeschlossen, und zwei Minuten sind gebucht, auch wenn die Meldung von Telnyx erst eine Minute später ankommt", ZEITGRENZE, async (t) => {
  const { hermes, srv, callId, aufgelegtUm, aufgelegt } = await gespraechVonZweiMinuten(t);

  assert.equal(await melde(hermes, aufgelegt), 200);

  assert.deepEqual(await endeVon(srv, callId), { status: "completed", grund: null, beendetUm: aufgelegtUm, minuten: 2, buchungen: 1 });
});

test("Nach dem Auflegen wertet Hermes das Gespräch aus, get_call_result liefert das Ergebnis, und der erste Satz steht genau einmal im Transkript", ZEITGRENZE, async (t) => {
  const modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
  t.after(() => modell.close());
  const { hermes, srv, callId, aufgelegt } = await gespraechVonZweiMinuten(t, {
    env: { ANTHROPIC_BASE_URL: modell.url, FRISTEN_TAKT_MS: "50", ELEVENLABS_RESULT_POLL_MS: "100" },
    fertigeGespraeche: { conv_1: GESPRAECH_FERTIG },
    vorDemStart: (srv) => protokolliereTranskript(srv.sql),
  });

  assert.equal(await melde(hermes, aufgelegt), 200);
  assert.deepEqual(await endeVon(srv, callId).then(({ status, grund }) => ({ status, grund })), { status: "completed", grund: null }, "direkt nach dem Auflegen");
  await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
  const ergebnis = await srv.warteBis(t, async () => {
    const stand = await werkzeug(srv, "get_call_result", { call_id: callId });
    return stand.result_pending ? null : stand;
  });

  assert.equal(ergebnis.result_summary, ZUSAMMENFASSUNG);
  assert.deepEqual((await geschriebeneZeilen(srv.sql, callId)).map(({ text }) => text), [ERSTER_SATZ, "Donnerstag um zehn passt."]);
});

test("Meldet Telnyx dasselbe Auflegen zweimal, bekommt es beide Male 200, und die Minuten sind einmal gebucht", ZEITGRENZE, async (t) => {
  const { hermes, srv, callId, aufgelegtUm, aufgelegt } = await gespraechVonZweiMinuten(t);

  const antworten = [await melde(hermes, aufgelegt), await melde(hermes, aufgelegt)];

  assert.deepEqual(antworten, [200, 200]);
  assert.deepEqual(await endeVon(srv, callId), { status: "completed", grund: null, beendetUm: aufgelegtUm, minuten: 2, buchungen: 1 });
});

test("Ist die Leitung besetzt und das Auflegen die erste Meldung zu einem Anruf, endet er als besetzt, ohne gebuchte Minuten", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAnsZiel(hermes.srv);

  assert.equal(await melde(hermes, { typ: "call.hangup", ursache: BESETZT }), 200);

  const { status, grund, minuten, buchungen } = await endeVon(hermes.srv, callId);
  assert.deepEqual({ status, grund, minuten, buchungen }, { status: "failed", grund: "busy", minuten: 0, buchungen: 0 });
});

test("Lässt sich das Ende nicht speichern, bekommt Telnyx 503, und die Wiederholung derselben Meldung beendet den Anruf mit denselben Minuten", ZEITGRENZE, async (t) => {
  const { hermes, srv, callId, aufgelegtUm, aufgelegt } = await gespraechVonZweiMinuten(t, { env: { WEBHOOK_ZUSTELLUNG_SECRET } });
  const meldung = meldungZu(hermes, aufgelegt);
  const stoerung = await stoereDatenbank(t, srv.sql, speichernDesEndes(callId));

  const waehrendDerStoerung = await stelleMeldungZu(srv, meldung);
  await stoerung.zurueckziehen();

  assert.equal(waehrendDerStoerung, 503);
  assert.equal((await endeVon(srv, callId)).status, "active", "nach der ersten Zustellung");
  assert.equal(await stelleMeldungZu(srv, meldung), 200, "zweite Zustellung derselben Meldung");
  assert.deepEqual(await endeVon(srv, callId), { status: "completed", grund: null, beendetUm: aufgelegtUm, minuten: 2, buchungen: 1 });
});
