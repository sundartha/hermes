import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, JE_AUFTRAG_EINE_EIGENE, NEUER_WEG, neuerAnfang, neuesZiel, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { werkzeug } from "./gespraech-nach-auflegen.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { BESETZT, leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { geschriebeneZeilen, protokolliereTranskript } from "./transkript-protokoll.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE = { timeout: 120_000 };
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

const kontext = dateiKontext();
const modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
kontext.after(() => modell.close());
const fertigeGespraeche = {};
const { srv, signer } = await starteHermes(kontext, {
  env: { ...NEUER_WEG, WEBHOOK_ZUSTELLUNG_SECRET, ANTHROPIC_BASE_URL: modell.url, FRISTEN_TAKT_MS: "50", ELEVENLABS_RESULT_POLL_MS: "100" },
  gespraechskennung: JE_AUFTRAG_EINE_EIGENE,
  fertigeGespraeche,
});
await protokolliereTranskript(srv.sql);

beforeEach(() => neuerAnfang(srv));

const meldungZu = ({ id, to: an }, angaben) => leitungsmeldung(signer, { leitung: `leitung_${id}`, von: EIGENE_NUMMER, an, ...angaben });
const melde = async (anruf, angaben) => stelleMeldungZu(srv, meldungZu(anruf, angaben));

async function endeVon({ id: callId }) {
  const [zeile] = (await srv.sql(ENDE_SQL, [callId])).rows;
  return {
    status: zeile.status,
    grund: zeile.failure_reason,
    beendetUm: zeile.ended_at && new Date(zeile.ended_at).toISOString(),
    minuten: zeile.minuten,
    buchungen: zeile.buchungen,
  };
}

async function starteNeuenAnruf() {
  const { status, koerper } = await starteAnruf(srv, neuesZiel());
  assert.equal(status, 200, JSON.stringify(koerper));
  return (await srv.leseSpeicher()).calls.find(({ id }) => id === koerper.callId);
}

async function gespraechVonZweiMinuten() {
  const anruf = await starteNeuenAnruf();
  await uhrVorstellen(srv, 10_000);
  assert.equal(await melde(anruf, { typ: "call.answered", um: spaeter(anruf.startedAt, 5_000) }), 200);
  await uhrVorstellen(srv, 180_000);
  const aufgelegtUm = spaeter(anruf.startedAt, 125_000);
  const aufgelegt = { typ: "call.hangup", um: aufgelegtUm, ursache: NACH_GESPRAECH_AUFGELEGT };
  return { anruf, aufgelegtUm, aufgelegt };
}

test("Nach dem Auflegen wertet Hermes das Gespräch aus, get_call_result liefert das Ergebnis, und der erste Satz steht genau einmal im Transkript", ZEITGRENZE, async (t) => {
  const { anruf, aufgelegt } = await gespraechVonZweiMinuten();
  fertigeGespraeche[anruf.elevenlabsConversationId] = GESPRAECH_FERTIG;

  assert.equal(await melde(anruf, aufgelegt), 200);
  const { status, grund } = await endeVon(anruf);
  assert.deepEqual({ status, grund }, { status: "completed", grund: null }, "direkt nach dem Auflegen");
  const ergebnis = await srv.warteBis(t, async () => {
    const stand = await werkzeug(srv, "get_call_result", { call_id: anruf.id });
    return stand.result_pending ? null : stand;
  });

  assert.equal(ergebnis.result_summary, ZUSAMMENFASSUNG);
  assert.deepEqual((await geschriebeneZeilen(srv.sql, anruf.id)).map(({ text }) => text), [ERSTER_SATZ, "Donnerstag um zehn passt."]);
});

test("Legt der Angerufene nach zwei Minuten auf und meldet Telnyx das erst eine Minute später und doppelt, bekommt es beide Male 200, der Anruf ist abgeschlossen, und zwei Minuten sind einmal gebucht", ZEITGRENZE, async () => {
  const { anruf, aufgelegtUm, aufgelegt } = await gespraechVonZweiMinuten();

  const antworten = [await melde(anruf, aufgelegt), await melde(anruf, aufgelegt)];

  assert.deepEqual(antworten, [200, 200]);
  assert.deepEqual(await endeVon(anruf), { status: "completed", grund: null, beendetUm: aufgelegtUm, minuten: 2, buchungen: 1 });
});

test("Ist die Leitung besetzt und das Auflegen die erste Meldung zu einem Anruf, endet er als besetzt, ohne gebuchte Minuten", ZEITGRENZE, async () => {
  const anruf = await starteNeuenAnruf();

  assert.equal(await melde(anruf, { typ: "call.hangup", ursache: BESETZT }), 200);

  const { status, grund, minuten, buchungen } = await endeVon(anruf);
  assert.deepEqual({ status, grund, minuten, buchungen }, { status: "failed", grund: "busy", minuten: 0, buchungen: 0 });
});

test("Lässt sich das Ende nicht speichern, bekommt Telnyx 503, und die Wiederholung derselben Meldung beendet den Anruf mit denselben Minuten", ZEITGRENZE, async (t) => {
  const { anruf, aufgelegtUm, aufgelegt } = await gespraechVonZweiMinuten();
  const meldung = meldungZu(anruf, aufgelegt);
  const stoerung = await stoereDatenbank(t, srv.sql, speichernDesEndes(anruf.id));

  const waehrendDerStoerung = await stelleMeldungZu(srv, meldung);
  await stoerung.zurueckziehen();

  assert.equal(waehrendDerStoerung, 503);
  assert.equal((await endeVon(anruf)).status, "active", "nach der ersten Zustellung");
  assert.equal(await stelleMeldungZu(srv, meldung), 200, "zweite Zustellung derselben Meldung");
  assert.deepEqual(await endeVon(anruf), { status: "completed", grund: null, beendetUm: aufgelegtUm, minuten: 2, buchungen: 1 });
});
