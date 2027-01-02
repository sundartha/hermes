import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { beinLegtAuf, elGewaehlt } from "../gemeinsam/vorspann-fahrzeug.js";
import { JAPANISCH, PORTUGIESISCH, UEBERSETZER, starteBegruessungsUebersetzer, wahlenAn } from "../helpers/begruessung-uebersetzer.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
const OWNER = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;
const EIGENE_NUMMER = "+5511912345678";
const GRUND_PT = "Estou a ligar para perguntar se amanhã há uma vaga para uma marcação.";
const ANLASS_PT = GRUND_PT.slice(0, -1);

const GRUND_JA = "明日の予約の件でお電話しました";

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

const PT_DRITT_SATZ = `${PORTUGIESISCH.kopf} ${ANLASS_PT} – ${PORTUGIESISCH.kiSatzMitName.replace("{owner}", OWNER).replace("{name}", OWNER_TEST_FIRST_NAME)}`;
const PT_MAILBOX = `${PORTUGIESISCH.offenlegung.replace("{owner}", OWNER)} ${PORTUGIESISCH.mailbox.replace("{reason}", GRUND_PT)}`;
const EN_DRITT_SATZ_PT_ANLASS = `Hello, this is Hermes. ${ANLASS_PT} – I am the AI assistant of ${OWNER}, and I will summarise this conversation for ${OWNER_TEST_FIRST_NAME}.`;

const HEUTE = Object.freeze({
  de: {
    to: "+4917139200120",
    grund: "Es geht um Folgendes: Termin vereinbaren.",
    eroeffnung: `Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von ${OWNER}, und ich fasse das Gespräch für ${OWNER_TEST_FIRST_NAME} zusammen.`,
    mailbox: `Guten Tag, hier spricht ein KI-Assistent im Auftrag von ${OWNER}. Das Gespräch wird für meinen Auftraggeber zusammengefasst. Ich hinterlasse diese Nachricht, weil niemand abgehoben hat. Es geht um Folgendes: Termin vereinbaren. Ich versuche es später noch einmal. Auf Wiederhören.`,
  },
  en: {
    to: "+447400123456",
    grund: "Here's what I'm calling about: arrange an appointment.",
    eroeffnung: `Hello, this is Hermes. Here's what I'm calling about: arrange an appointment – I am the AI assistant of ${OWNER}, and I will summarise this conversation for ${OWNER_TEST_FIRST_NAME}.`,
    mailbox: `Hello, this is an AI assistant calling on behalf of ${OWNER}. This conversation will be summarised for the person I represent. I am leaving this message because nobody picked up. Here's what I'm calling about: arrange an appointment. I will try again later. Goodbye.`,
  },
  fr: {
    to: "+33612345678",
    grund: "Voici l'objet de mon appel : prendre rendez-vous.",
    eroeffnung: `Bonjour, ici Hermes. Voici l'objet de mon appel : prendre rendez-vous – je suis l'assistant IA de ${OWNER}, et je résume cette conversation pour ${OWNER_TEST_FIRST_NAME}.`,
    mailbox: `Bonjour, ceci est un assistant IA mandaté par ${OWNER}. Cette conversation sera résumée pour mon mandant. Je laisse ce message parce que personne n'a décroché. Voici l'objet de mon appel : prendre rendez-vous. Je réessaierai plus tard. Au revoir.`,
  },
});

const JE_SPRACHE = Object.freeze({
  sv: { art: UEBERSETZER.FEHLER },
  it: { art: UEBERSETZER.OHNE_WERKZEUG },
  es: { art: UEBERSETZER.OHNE_OWNER },
  pl: { abweichend: { kopf: "Olá, aqui fala o Hermes, tem um minuto?" } },
  ja: { abweichend: JAPANISCH },
  cs: { abweichend: { kopf: ` ${PORTUGIESISCH.kopf}`, kiSatzMitName: `${PORTUGIESISCH.kiSatzMitName} ` } },
});

async function starteWelt({ env = {}, seed }) {
  const modell = await starteBegruessungsUebersetzer({ jeSprache: JE_SPRACHE });
  const srv = await starteHermesAufTestdatenbank({
    env: { ...VORSPANN_ENV, ANTHROPIC_BASE_URL: modell.url, LLM_BREAKER_THRESHOLD: "1000", ...env },
    seed,
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  modell.beobachteWahlen(() => wahlenAn(srv));
  const stop = async () => {
    await srv.stop();
    await modell.close();
  };
  return { srv, modell, stop };
}

async function anrufen(srv, { to, language, grund, identitaet }) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(identitaet ? { "X-Internal-Identity": identitaet } : {}) },
    body: JSON.stringify({ to, objective: "Termin vereinbaren", opening_sentence: grund, language }),
  });
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, antwort);
  return JSON.parse(antwort).callId;
}

const LAUFENDE_ANRUFE = new Set(["queued", "dialing", "ringing", "active"]);

async function anrufInhalt(t, srv, auftrag) {
  const callId = await anrufen(srv, auftrag);
  const inhalt = await initInhaltAufTestdatenbank(srv, { callId });
  await elGewaehlt(srv, callId);
  await beinLegtAuf(srv, callId);
  await beinLegtAuf(srv, callId, { vomElBein: true });
  await srv.warteBis(t, async () => {
    const { calls } = await srv.leseSpeicher();
    return !LAUFENDE_ANRUFE.has(calls.find((call) => call.id === callId)?.status);
  });
  return inhalt;
}

async function gespeicherteBegruessungen(srv, sprache) {
  const { rows } = await srv.sql("SELECT werte FROM texte_erzeugt WHERE bestand = 'begruessung' AND sprache = $1", [sprache]);
  return rows;
}

function vorspannGenutzt(inhalt) {
  assert.equal(inhalt.dynamic_variables.eroeffnung, "", "die Begruessung kam aus dem Vorspann, nicht als Rueckfall ueber den Agenten");
  assert.equal(inhalt.conversation_config_override.agent.first_message, "", "nach dem Vorspann spricht der Agent keinen eigenen Starttext");
}

describe("Begruessung eines ausgehenden Anrufs in der Anrufsprache", () => {
  let srv;
  let modell;
  let stop;

  before(async () => {
    const kunde = { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER, firstName: OWNER_TEST_FIRST_NAME, privateNumber: EIGENE_NUMMER };
    ({ srv, modell, stop } = await starteWelt({ seed: seedState({ tenants: [kunde], profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } } }) }));
  });

  after(() => stop?.());

  it("Ein Dritter hoert Begruessung und Mailbox-Nachricht auf Portugiesisch", { timeout: ZEITGRENZE_MS }, async (t) => {
    const inhalt = await anrufInhalt(t, srv, { to: "+4915112340001", language: "pt", grund: GRUND_PT });
    assert.equal(inhalt.dynamic_variables.eroeffnung_gesagt, PT_DRITT_SATZ);
    assert.equal(inhalt.dynamic_variables.voicemail_line, PT_MAILBOX);
    assert.equal(inhalt.conversation_config_override.agent.language, "pt");
    vorspannGenutzt(inhalt);
  });

  it("Uebersetzt wird genau einmal, und zwar bevor es beim Angerufenen klingelt", { timeout: ZEITGRENZE_MS }, async (t) => {
    const wahlenBisher = wahlenAn(srv);
    await anrufInhalt(t, srv, { to: "+4915112340002", language: "nl", grund: GRUND_PT });
    assert.deepEqual(modell.anfragenFuer("nl").map(({ wahlenVorher }) => wahlenVorher), [wahlenBisher]);
  });

  it("Der Besitzer hoert an seiner eigenen Nummer den Gruss auf Portugiesisch; nimmt jemand anderes ab, kennt der Agent den vollen Satz auf Portugiesisch", { timeout: ZEITGRENZE_MS }, async (t) => {
    const inhalt = await anrufInhalt(t, srv, { to: EIGENE_NUMMER, language: "pt", grund: GRUND_PT });
    const { eroeffnung_gesagt: gesagt, callee_relation: beziehung, situation } = inhalt.dynamic_variables;
    assert.equal(gesagt, `${PORTUGIESISCH.besitzer} ${GRUND_PT}`);
    assert.ok(beziehung.includes(PORTUGIESISCH.offenlegung.replace("{owner}", OWNER)), `callee_relation traegt den vollen Satz auf Portugiesisch: ${beziehung}`);
    assert.ok(situation.includes(PORTUGIESISCH.offenlegung.replace("{owner}", OWNER)), `situation traegt den vollen Satz auf Portugiesisch: ${situation}`);
    vorspannGenutzt(inhalt);
  });

  it("Beginnt der uebersetzte KI-Satz mit dem Auftraggeber (ja), stehen Auftraggeber und Vorname an ihrer Stelle, und die Uebersetzung ist gespeichert", { timeout: ZEITGRENZE_MS }, async (t) => {
    const inhalt = await anrufInhalt(t, srv, { to: "+4915112340003", language: "ja", grund: GRUND_JA });
    assert.equal(
      inhalt.dynamic_variables.eroeffnung_gesagt,
      `こんにちは、Hermesです。 ${GRUND_JA} – ${OWNER}のAIアシスタントです。${OWNER_TEST_FIRST_NAME}さんのためにこの会話を要約します。`,
    );
    vorspannGenutzt(inhalt);
    assert.equal((await gespeicherteBegruessungen(srv, "ja")).length, 1, "in texte_erzeugt steht eine Zeile fuer (begruessung, ja)");
  });

  it("Steht in der Uebersetzung ein Leerzeichen am Rand, startet der Anruf trotzdem, und ein Dritter hoert den vollen Satz", { timeout: ZEITGRENZE_MS }, async (t) => {
    const inhalt = await anrufInhalt(t, srv, { to: "+4915112340009", language: "cs", grund: GRUND_PT });
    assert.equal(inhalt.dynamic_variables.eroeffnung_gesagt.trim(), PT_DRITT_SATZ);
    vorspannGenutzt(inhalt);
  });

  for (const [sprache, { to, grund, eroeffnung, mailbox }] of Object.entries(HEUTE))
    it(`Auf ${sprache} gelten die festen Saetze von Hermes, ohne das Uebersetzungsmodell zu fragen`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const { dynamic_variables: variablen } = await anrufInhalt(t, srv, { to, language: sprache, grund });
      assert.equal(variablen.eroeffnung_gesagt, eroeffnung);
      assert.equal(variablen.voicemail_line, mailbox);
      assert.deepEqual(modell.anfragenFuer(sprache), []);
    });

  it("Sind die gespeicherten Uebersetzungen nicht lesbar, bleiben Anrufe auf de und fr in ihrer Sprache", { timeout: ZEITGRENZE_MS }, async (t) => {
    const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "texte_erzeugt", bei: "lesen" });
    const auf = async (sprache, to) => {
      const { dynamic_variables: variablen } = await anrufInhalt(t, srv, { to, language: sprache, grund: HEUTE[sprache].grund });
      return variablen.eroeffnung_gesagt;
    };
    assert.equal(await auf("de", "+4917139200121"), HEUTE.de.eroeffnung);
    assert.equal(await auf("fr", "+33612345679"), HEUTE.fr.eroeffnung);
    await anrufInhalt(t, srv, { to: "+4915112340004", language: "da", grund: GRUND_PT });
    assert.ok((await stoerung.treffer()) > 0, "die Stoerung ist wirksam: ein Anruf auf da liest texte_erzeugt und scheitert daran");
    await stoerung.beheben();
  });

  for (const { fall, sprache, to } of [
    { fall: "Meldet das Modell einen Fehler", sprache: "sv", to: "+4915112340005" },
    { fall: "Antwortet das Modell ohne Werkzeug", sprache: "it", to: "+4915112340006" },
    { fall: "Fehlt der Uebersetzung der Auftraggeber", sprache: "es", to: "+4915112340007" },
    { fall: "Fragt die Uebersetzung etwas, bevor sie die KI nennt", sprache: "pl", to: "+4915112340008" },
  ])
    it(`${fall}, wird trotzdem gewaehlt: die festen Saetze sind englisch, der Grund bleibt, und nichts wird gespeichert`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const inhalt = await anrufInhalt(t, srv, { to, language: sprache, grund: GRUND_PT });
      assert.equal(inhalt.dynamic_variables.eroeffnung_gesagt, EN_DRITT_SATZ_PT_ANLASS);
      vorspannGenutzt(inhalt);
      assert.equal(modell.anfragenFuer(sprache).length, 1, "die Uebersetzung wurde versucht");
      assert.deepEqual(await gespeicherteBegruessungen(srv, sprache), [], "der englische Satz wird nicht als Uebersetzung gespeichert");
    });
});

const KUNDE_A = Object.freeze({ id: "t_begruessung_a", sub: "sub-begruessung-a", owner: "Ana Exemplo", nummer: "+4915005558101" });
const KUNDE_B = Object.freeze({ id: "t_begruessung_b", sub: "sub-begruessung-b", owner: "Bruno Modelo", nummer: "+4915005558102" });

function zweiKunden() {
  const kunden = [KUNDE_A, KUNDE_B];
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      ...kunden.map((kunde) => ({ id: kunde.id, status: "active", idpSubject: kunde.sub, ownerName: kunde.owner, kycLevel: "card", ...kontingentSaat() })),
    ],
    numbers: kunden.map((kunde) => ({
      id: `num_${kunde.id}`,
      e164: kunde.nummer,
      tenantId: kunde.id,
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_${kunde.id}`,
    })),
    profiles: Object.fromEntries(kunden.map((kunde) => [kunde.id, { maxCallsPerHour: null }])),
  });
}

describe("Eine Uebersetzung je Sprache fuer alle Kunden", () => {
  it("Rufen zwei Kunden auf Portugiesisch an, hoeren beide Angerufenen dieselben festen Saetze aus einer einzigen Uebersetzung", { timeout: ZEITGRENZE_MS }, async (t) => {
    const env = { MULTI_TENANT: "true", ELEVENLABS_INBOUND_TENANT_IDS: `${BOOTSTRAP_TENANT_ID},${KUNDE_A.id},${KUNDE_B.id}` };
    const { srv, modell, stop } = await starteWelt({ env, seed: zweiKunden() });
    t.after(stop);
    const auf = async (kunde) => {
      const { dynamic_variables: variablen } = await anrufInhalt(t, srv, { to: TELNYX_TEST_PEER_NUMBER, language: "pt", grund: GRUND_PT, identitaet: kunde.sub });
      return variablen.eroeffnung_gesagt;
    };
    assert.equal(await auf(KUNDE_A), `Olá, aqui fala o Hermes. ${ANLASS_PT} – sou o assistente de IA de Ana Exemplo e vou resumir esta conversa para Ana.`);
    assert.equal(await auf(KUNDE_B), `Olá, aqui fala o Hermes. ${ANLASS_PT} – sou o assistente de IA de Bruno Modelo e vou resumir esta conversa para Bruno.`);
    assert.equal(modell.anfragenFuer("pt").length, 1, "der zweite Anruf in pt loest keine Uebersetzung aus");
    assert.equal((await gespeicherteBegruessungen(srv, "pt")).length, 1, "in texte_erzeugt steht genau eine Zeile fuer (begruessung, pt)");
  });
});
