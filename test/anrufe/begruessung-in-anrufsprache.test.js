import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { beinLegtAuf, elGewaehlt } from "../gemeinsam/vorspann-fahrzeug.js";
import { ENGLISCHE_SAETZE, JAPANISCH, JAPANISCH_NAME_VOR_OWNER, PORTUGIESISCH, UEBERSETZER, starteBegruessungsUebersetzer, wahlenAn } from "../helpers/begruessung-uebersetzer.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
const OWNER = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;
const EIGENE_NUMMER = "+5511912345678";
const GRUND_PT = "Estou a ligar para perguntar se amanhã há uma vaga para uma marcação.";
const ANLASS_PT = GRUND_PT.slice(0, -1);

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

const mandant = (felder = {}) => ({ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER, firstName: OWNER_TEST_FIRST_NAME, ...felder });

async function mitServer({ uebersetzer = {}, env = {}, seed = seedState({ tenants: [mandant()] }) } = {}, lauf) {
  const modell = await starteBegruessungsUebersetzer(uebersetzer);
  const srv = await starteHermesAufTestdatenbank({
    env: { ...VORSPANN_ENV, ANTHROPIC_BASE_URL: modell.url, LLM_BREAKER_THRESHOLD: "1000", ...env },
    seed,
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  modell.beobachteWahlen(() => wahlenAn(srv));
  try {
    await lauf({ srv, modell });
  } finally {
    await srv.stop();
    await modell.close();
  }
}

async function anrufen(srv, { to = TELNYX_TEST_PEER_NUMBER, language, grund, identitaet }) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(identitaet ? { "X-Internal-Identity": identitaet } : {}) },
    body: JSON.stringify({ to, objective: "Termin vereinbaren", opening_sentence: grund, language }),
  });
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, antwort);
  return JSON.parse(antwort).callId;
}

async function anrufInhalt(srv, auftrag) {
  const callId = await anrufen(srv, auftrag);
  return initInhaltAufTestdatenbank(srv, { callId });
}

const LAUFENDE_ANRUFE = new Set(["queued", "dialing", "ringing", "active"]);

async function anrufUndAuflegen(t, srv, auftrag) {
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

const ENGLISCHE_TEILE = ENGLISCHE_SAETZE.flatMap((satz) => satz.split(/\{[^}]+\}/)).map((teil) => teil.trim()).filter((teil) => teil.length > 3);

function ohneEnglisch(text, wo) {
  for (const teil of ENGLISCHE_TEILE) assert.ok(!text.includes(teil), `${wo} enthaelt den englischen Satzteil "${teil}": ${text}`);
}

function vorspannGenutzt(inhalt) {
  assert.equal(inhalt.dynamic_variables.eroeffnung, "", "die Begruessung kam aus dem Vorspann, nicht als Rueckfall ueber den Agenten");
  assert.equal(inhalt.conversation_config_override.agent.first_message, "", "nach dem Vorspann spricht der Agent keinen eigenen Starttext");
}

describe("Ausgehende Begruessung auf Portugiesisch (language: pt)", () => {
  it("an Dritte: feste Saetze, Grund und Mailbox sind portugiesisch; die Uebersetzung kam vor dem Waehlen, der Init-Webhook uebersetzt nicht erneut", { timeout: ZEITGRENZE_MS }, async () => {
    await mitServer({}, async ({ srv, modell }) => {
      const inhalt = await anrufInhalt(srv, { language: "pt", grund: GRUND_PT });
      const { eroeffnung_gesagt: gesagt, voicemail_line: mailbox } = inhalt.dynamic_variables;
      assert.equal(gesagt, PT_DRITT_SATZ);
      ohneEnglisch(gesagt, "eroeffnung_gesagt");
      assert.equal(mailbox, PT_MAILBOX);
      ohneEnglisch(mailbox, "voicemail_line");
      vorspannGenutzt(inhalt);
      assert.equal(inhalt.conversation_config_override.agent.language, "pt");

      const anfragen = modell.begruessungsAnfragen();
      assert.equal(anfragen.length, 1, "fuer pt wird genau einmal uebersetzt, auch der Init-Webhook fragt nicht erneut");
      assert.equal(anfragen[0].sprache, "pt", "die Anfrage nennt den Sprachcode pt");
      assert.equal(anfragen[0].wahlenVorher, 0, "die Uebersetzung wird angefragt, bevor Telnyx den Waehlauftrag bekommt");
    });
  });

  it("an die eigene Nummer des Besitzers: portugiesischer Gruss an den Besitzer und Grund; nimmt jemand anderes ab, kennt der Agent den vollen Satz auf Portugiesisch", { timeout: ZEITGRENZE_MS }, async () => {
    await mitServer({ seed: seedState({ tenants: [mandant({ privateNumber: EIGENE_NUMMER })] }) }, async ({ srv }) => {
      const inhalt = await anrufInhalt(srv, { to: EIGENE_NUMMER, language: "pt", grund: GRUND_PT });
      const { eroeffnung_gesagt: gesagt, callee_relation: beziehung, situation } = inhalt.dynamic_variables;
      assert.equal(gesagt, `${PORTUGIESISCH.besitzer} ${GRUND_PT}`);
      ohneEnglisch(gesagt, "eroeffnung_gesagt");
      assert.ok(beziehung.includes(PORTUGIESISCH.offenlegung.replace("{owner}", OWNER)), `callee_relation traegt den vollen Satz auf Portugiesisch: ${beziehung}`);
      assert.ok(String(situation).includes(PORTUGIESISCH.offenlegung.replace("{owner}", OWNER)), `situation traegt den vollen Satz auf Portugiesisch: ${situation}`);
      vorspannGenutzt(inhalt);
    });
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
  it("zwei pt-Anrufe von zwei Kunden: genau eine Uebersetzung, eine gespeicherte Zeile, dieselben festen Saetze", { timeout: ZEITGRENZE_MS }, async () => {
    const env = { MULTI_TENANT: "true", ELEVENLABS_INBOUND_TENANT_IDS: `${BOOTSTRAP_TENANT_ID},${KUNDE_A.id},${KUNDE_B.id}` };
    await mitServer({ env, seed: zweiKunden() }, async ({ srv, modell }) => {
      const erster = await anrufInhalt(srv, { language: "pt", grund: GRUND_PT, identitaet: KUNDE_A.sub });
      const zweiter = await anrufInhalt(srv, { language: "pt", grund: GRUND_PT, identitaet: KUNDE_B.sub });
      const festeSaetze = (inhalt, owner) => {
        const vorname = owner.split(" ")[0];
        const ohneAuftraggeber = inhalt.dynamic_variables.eroeffnung_gesagt.replaceAll(owner, "{owner}");
        return ohneAuftraggeber.replace(new RegExp(`\\b${vorname}\\b`, "gu"), "{name}");
      };
      assert.equal(festeSaetze(erster, KUNDE_A.owner), festeSaetze(zweiter, KUNDE_B.owner), "beide Kunden hoeren dieselben festen Saetze, nur Auftraggeber und Vorname sind eingesetzt");
      assert.ok(erster.dynamic_variables.eroeffnung_gesagt.startsWith(`${PORTUGIESISCH.kopf} ${ANLASS_PT} – `), erster.dynamic_variables.eroeffnung_gesagt);
      assert.equal(modell.begruessungsAnfragen().length, 1, "der zweite Anruf in pt loest keine Uebersetzung aus");
      assert.equal((await gespeicherteBegruessungen(srv, "pt")).length, 1, "in texte_erzeugt steht genau eine Zeile fuer (begruessung, pt)");
    });
  });
});

describe("Deutsch, Englisch und Franzoesisch brauchen nie eine Uebersetzung", () => {
  it("de, en und fr klingen wortgleich wie bisher, und das Uebersetzungsmodell wird nicht gefragt", { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitServer({}, async ({ srv, modell }) => {
      for (const [sprache, heute] of Object.entries(HEUTE)) {
        const { dynamic_variables: variablen } = await anrufUndAuflegen(t, srv, { to: heute.to, language: sprache, grund: heute.grund });
        assert.equal(variablen.eroeffnung_gesagt, heute.eroeffnung, sprache);
        assert.equal(variablen.voicemail_line, heute.mailbox, sprache);
      }
      assert.equal(modell.begruessungsAnfragen().length, 0, "fuer de, en und fr wird nie uebersetzt");
    });
  });

  it("faellt das Lesen von texte_erzeugt aus, bleiben de und fr in ihrer Sprache", { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitServer({}, async ({ srv, modell }) => {
      const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "texte_erzeugt", bei: "lesen" });
      for (const sprache of ["de", "fr"]) {
        const { dynamic_variables: variablen } = await anrufUndAuflegen(t, srv, { to: HEUTE[sprache].to, language: sprache, grund: HEUTE[sprache].grund });
        assert.equal(variablen.eroeffnung_gesagt, HEUTE[sprache].eroeffnung, sprache);
        assert.equal(variablen.voicemail_line, HEUTE[sprache].mailbox, sprache);
      }
      assert.equal(modell.begruessungsAnfragen().length, 0, "auch bei einem Datenbankfehler wird de und fr nicht uebersetzt");
      await anrufen(srv, { language: "pt", grund: GRUND_PT });
      assert.ok((await stoerung.treffer()) > 0, "die Stoerung ist wirksam: ein Anruf auf pt liest texte_erzeugt und scheitert daran");
      await stoerung.beheben();
    });
  });
});

describe("Schlaegt die Uebersetzung fehl, startet der Anruf mit den englischen festen Saetzen", () => {
  const FEHLSCHLAEGE = [
    ["das Modell antwortet mit einem Fehler", UEBERSETZER.FEHLER],
    ["das Modell antwortet ohne Werkzeug", UEBERSETZER.OHNE_WERKZEUG],
    ["der Uebersetzung fehlt der Platzhalter {owner}", UEBERSETZER.OHNE_OWNER],
  ];
  for (const [fall, art] of FEHLSCHLAEGE) {
    it(`${fall}: es wird gewaehlt, die festen Saetze sind englisch, der Grund bleibt portugiesisch, nichts wird gespeichert`, { timeout: ZEITGRENZE_MS }, async () => {
      await mitServer({ uebersetzer: { art } }, async ({ srv, modell }) => {
        const inhalt = await anrufInhalt(srv, { language: "pt", grund: GRUND_PT });
        assert.ok(wahlenAn(srv) >= 1, "der Anruf wurde gewaehlt");
        assert.equal(inhalt.dynamic_variables.eroeffnung_gesagt, EN_DRITT_SATZ_PT_ANLASS);
        vorspannGenutzt(inhalt);
        assert.ok(modell.begruessungsAnfragen().length >= 1, "die Uebersetzung wurde versucht");
        assert.deepEqual(await gespeicherteBegruessungen(srv, "pt"), [], "der englische Satz wird nicht als Uebersetzung fuer pt gespeichert");
      });
    });
  }
});

const GRUND_JA = "明日の予約の件でお電話しました";

describe("Steht der Auftraggeber oder der Vorname am Satzanfang, startet der Anruf in der Anrufsprache", () => {
  const WORTSTELLUNGEN = [
    [
      "der KI-Satz beginnt mit dem Auftraggeber",
      JAPANISCH,
      `こんにちは、Hermesです。 ${GRUND_JA} – ${OWNER}のAIアシスタントです。${OWNER_TEST_FIRST_NAME}さんのためにこの会話を要約します。`,
    ],
    [
      "der Vorname steht vor dem Auftraggeber",
      JAPANISCH_NAME_VOR_OWNER,
      `こんにちは、Hermesです。 ${GRUND_JA} – ${OWNER_TEST_FIRST_NAME}さんのために、${OWNER}のAIアシスタントがこの会話を要約します。`,
    ],
  ];
  for (const [fall, tabelle, erwartet] of WORTSTELLUNGEN) {
    it(`ja, ${fall}: es wird gewaehlt, der Gespraechsstart kommt, Auftraggeber und Vorname sind eingesetzt, die Uebersetzung ist gespeichert`, { timeout: ZEITGRENZE_MS }, async () => {
      await mitServer({ uebersetzer: { abweichend: tabelle } }, async ({ srv }) => {
        const inhalt = await anrufInhalt(srv, { language: "ja", grund: GRUND_JA });
        assert.ok(wahlenAn(srv) >= 1, "der Anruf wurde gewaehlt");
        const gesagt = inhalt.dynamic_variables.eroeffnung_gesagt;
        assert.ok(!gesagt.includes("{"), `kein roher Platzhalter im gesprochenen Text: ${gesagt}`);
        assert.equal(gesagt, erwartet);
        ohneEnglisch(gesagt, "eroeffnung_gesagt");
        vorspannGenutzt(inhalt);
        assert.equal((await gespeicherteBegruessungen(srv, "ja")).length, 1, "in texte_erzeugt steht eine Zeile fuer (begruessung, ja)");
      });
    });
  }
});

describe("Eine Uebersetzung mit Frage vor dem KI-Satz wird nicht gespeichert, der Anruf laeuft mit englischen festen Saetzen", () => {
  it("pt, Satz 1 fragt: es wird gewaehlt, der Gespraechsstart kommt mit dem englischen Dritt-Satz, fuer pt ist nichts gespeichert", { timeout: ZEITGRENZE_MS }, async () => {
    await mitServer({ uebersetzer: { abweichend: { kopf: "Olá, aqui fala o Hermes, tem um minuto?" } } }, async ({ srv }) => {
      const inhalt = await anrufInhalt(srv, { language: "pt", grund: GRUND_PT });
      assert.ok(wahlenAn(srv) >= 1, "der Anruf wurde gewaehlt");
      assert.equal(inhalt.dynamic_variables.eroeffnung_gesagt, EN_DRITT_SATZ_PT_ANLASS);
      vorspannGenutzt(inhalt);
      assert.deepEqual(await gespeicherteBegruessungen(srv, "pt"), [], "die unbrauchbare Uebersetzung wird nicht gespeichert");
    });
  });
});
