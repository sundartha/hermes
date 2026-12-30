import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { initBindungsKoerper } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { halteDatenbankAn, stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { exporteAbJetzt, metrikenVon, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, postTelnyxIncoming, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const AGENT_ID = "agent_langsame_suche";
const ANRUFER = "+12025557001";
const NUMMERNSUCHE = sucheUeberAlleKunden("number");
const DUBLETTENPRUEFUNG = sucheUeberAlleKunden("call");
const GEBUCHTE_MINUTEN = { tabelle: "usage_event", bei: "lesen" };
const STOERUNGSANSAGE = LOCALES.en.turnErrorSpeech;

const LANGSAM = { id: "t_suche_langsam", nummer: "+12025553101" };
const HAENGT = { id: "t_suche_haengt", nummer: "+12025553102" };
const GESTOERT = { id: "t_suche_gestoert", nummer: "+12025553103" };
const IM_GESPRAECH = { id: "t_suche_gespraech", nummer: "+12025553104" };
const BEIDES_LANGSAM = { id: "t_beides_langsam", nummer: "+12025553105" };
const BEIDES_ZU_LANGSAM = { id: "t_beides_zu_langsam", nummer: "+12025553106" };
const MINUTEN_GESTOERT = { id: "t_minuten_gestoert", nummer: "+12025553107" };
const PRUEFUNG_GESTOERT = { id: "t_pruefung_gestoert", nummer: "+12025553108" };
const KUNDEN = [LANGSAM, HAENGT, GESTOERT, IM_GESPRAECH, BEIDES_LANGSAM, BEIDES_ZU_LANGSAM, MINUTEN_GESTOERT, PRUEFUNG_GESTOERT];
const KUNDEN_IDS = KUNDEN.map(({ id }) => id);

const umgebung = {};

before(async () => {
  umgebung.empfaenger = await startEmpfaenger();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannMandantenUmgebung(KUNDEN_IDS),
      MULTI_TENANT: "true",
      ELEVENLABS_AGENT_ID: AGENT_ID,
      METRIKEN_OTLP_URL: umgebung.empfaenger.url,
      METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
      METRIKEN_INTERVALL_MS: "50",
    },
    seed: seedState({
      tenants: KUNDEN_IDS.map((id) => ({
        id,
        status: "active",
        idpSubject: `sub-${id}`,
        kycLevel: "card",
        ownerName: "Eve Example",
        country: "US",
        ...kontingentSaat(),
      })),
      numbers: KUNDEN.map(({ id, nummer }) => vorspannSeedNummer({ tenantId: id, nummer })),
    }),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [KUNDEN_IDS] }],
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.empfaenger?.stop();
});

async function rufeAn({ id, nummer }) {
  const antwort = await postTelnyxIncoming(umgebung.srv, { callSid: `CA_${id}`, from: ANRUFER, to: nummer });
  return { status: antwort.status, texml: await antwort.text() };
}

async function rufeAnWaehrendDieSucheDauert(t, kunde, dauerMs) {
  await umgebung.srv.uhr.anhalten();
  const suche = await halteDatenbankAn(t, umgebung.srv, NUMMERNSUCHE);
  const anruf = rufeAn(kunde);
  await suche.erreicht(t);
  await umgebung.srv.uhr.vorstellen(dauerMs);
  return { anruf, datenbankAntwortet: suche.beheben };
}

async function rufeAnWaehrendSucheUndMinutenDauern(t, kunde, { sucheMs, minutenMs }) {
  const minuten = await halteDatenbankAn(t, umgebung.srv, GEBUCHTE_MINUTEN);
  const { anruf, datenbankAntwortet } = await rufeAnWaehrendDieSucheDauert(t, kunde, sucheMs);
  await datenbankAntwortet();
  await minuten.erreicht(t);
  await umgebung.srv.uhr.vorstellen(minutenMs);
  return { anruf, datenbankAntwortet: minuten.beheben };
}

async function anruflisteVon({ id }) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/state`, { headers: { "X-Internal-Identity": `sub-${id}` } });
  assert.equal(antwort.status, HTTP_OK);
  const { calls } = await antwort.json();
  return calls.map(({ direction, from, to }) => ({ direction, from, to }));
}

async function abgelehnteAnrufe(t) {
  const danachErfasste = exporteAbJetzt(umgebung.empfaenger);
  const export_ = await umgebung.srv.warteBis(t, () => danachErfasste().at(0), [umgebung.empfaenger.ereignisse]);
  const zaehler = metrikenVon(export_).find(({ name }) => name === "hermes.call.denied");
  const punkte = zaehler?.sum.dataPoints ?? [];
  return Object.fromEntries(
    punkte.map(({ attributes, asInt, asDouble }) => [attributes.find(({ key }) => key === "grund").value.stringValue, Number(asInt ?? asDouble)]),
  );
}

function hoertStoerungsansage({ status, texml }) {
  assert.equal(status, HTTP_OK);
  assert.ok(texml.includes(STOERUNGSANSAGE), `der Anrufer soll „${STOERUNGSANSAGE}“ hören, bekommen:\n${texml}`);
  assert.match(texml, /<Hangup\/>/);
}

test("Dauert die Suche nach der angerufenen Nummer 3 Sekunden, nimmt Hermes den Anruf an, und er steht in der Anrufliste des Kunden", GRENZE, async (t) => {
  const { anruf, datenbankAntwortet } = await rufeAnWaehrendDieSucheDauert(t, LANGSAM, 3_000);
  await datenbankAntwortet();

  const { status, texml } = await anruf;
  assert.equal(status, HTTP_OK);
  assert.match(texml, /<Dial\b/, `erwartet wird die Annahme, bekommen:\n${texml}`);
  assert.deepEqual(await anruflisteVon(LANGSAM), [{ direction: "inbound", from: ANRUFER, to: LANGSAM.nummer }]);
});

test("Antwortet die Nummernsuche 13,5 Sekunden lang nicht, hört der Anrufer die Störungsansage, es entsteht kein Anruf, und er zählt als technische Störung", GRENZE, async (t) => {
  const vorher = await abgelehnteAnrufe(t);

  const { anruf, datenbankAntwortet } = await rufeAnWaehrendDieSucheDauert(t, HAENGT, 13_500);
  hoertStoerungsansage(await anruf);
  await datenbankAntwortet();

  assert.deepEqual(await anruflisteVon(HAENGT), []);
  assert.deepEqual(await abgelehnteAnrufe(t), { ...vorher, technische_stoerung: (vorher.technische_stoerung ?? 0) + 1 });
});

test("Scheitert die Nummernsuche an der Datenbank, hört der Anrufer die Störungsansage, es entsteht kein Anruf, und er zählt als technische Störung", GRENZE, async (t) => {
  const vorher = await abgelehnteAnrufe(t);
  const { beheben } = await stoereDatenbank(t, umgebung.srv.sql, NUMMERNSUCHE);

  hoertStoerungsansage(await rufeAn(GESTOERT));
  await beheben();

  assert.deepEqual(await anruflisteVon(GESTOERT), []);
  assert.deepEqual(await abgelehnteAnrufe(t), { ...vorher, technische_stoerung: (vorher.technische_stoerung ?? 0) + 1 });
});

test("Dauert die Nummernsuche 3 Sekunden und danach das Lesen der Restminuten 4 Sekunden, nimmt Hermes den Anruf an, und er steht in der Anrufliste des Kunden", GRENZE, async (t) => {
  const { anruf, datenbankAntwortet } = await rufeAnWaehrendSucheUndMinutenDauern(t, BEIDES_LANGSAM, { sucheMs: 3_000, minutenMs: 4_000 });
  await datenbankAntwortet();

  const { status, texml } = await anruf;
  assert.equal(status, HTTP_OK);
  assert.match(texml, /<Dial\b/, `erwartet wird die Annahme, bekommen:\n${texml}`);
  assert.deepEqual(await anruflisteVon(BEIDES_LANGSAM), [{ direction: "inbound", from: ANRUFER, to: BEIDES_LANGSAM.nummer }]);
});

test("Sind Nummernsuche und Restminuten zusammen nach 13,5 Sekunden nicht gelesen, hört der Anrufer die Störungsansage, es entsteht kein Anruf, und er zählt als technische Störung statt als aufgebrauchte Minuten", GRENZE, async (t) => {
  const vorher = await abgelehnteAnrufe(t);

  const { anruf, datenbankAntwortet } = await rufeAnWaehrendSucheUndMinutenDauern(t, BEIDES_ZU_LANGSAM, { sucheMs: 10_000, minutenMs: 3_500 });
  await datenbankAntwortet();
  hoertStoerungsansage(await anruf);

  assert.deepEqual(await anruflisteVon(BEIDES_ZU_LANGSAM), []);
  assert.deepEqual(await abgelehnteAnrufe(t), { ...vorher, technische_stoerung: (vorher.technische_stoerung ?? 0) + 1 });
});

test("Scheitert das Lesen der Restminuten an der Datenbank, zählt der Anruf als technische Störung statt als aufgebrauchte Minuten", GRENZE, async (t) => {
  const vorher = await abgelehnteAnrufe(t);
  const { beheben } = await stoereDatenbank(t, umgebung.srv.sql, GEBUCHTE_MINUTEN);

  await rufeAn(MINUTEN_GESTOERT);
  await beheben();

  assert.deepEqual(await abgelehnteAnrufe(t), { ...vorher, technische_stoerung: (vorher.technische_stoerung ?? 0) + 1 });
});

test("Scheitert die Prüfung auf eine doppelte Meldung an der Datenbank, hört der Anrufer die Störungsansage, es entsteht kein Anruf, und er zählt als technische Störung", GRENZE, async (t) => {
  const vorher = await abgelehnteAnrufe(t);
  const { beheben } = await stoereDatenbank(t, umgebung.srv.sql, DUBLETTENPRUEFUNG);

  hoertStoerungsansage(await rufeAn(PRUEFUNG_GESTOERT));
  await beheben();

  assert.deepEqual(await anruflisteVon(PRUEFUNG_GESTOERT), []);
  assert.deepEqual(await abgelehnteAnrufe(t), { ...vorher, technische_stoerung: (vorher.technische_stoerung ?? 0) + 1 });
});

test("Ist die Nummernsuche gestört, während ElevenLabs das Gespräch eines angenommenen Anrufs startet, bekommt ElevenLabs trotzdem die Gesprächsdaten", GRENZE, async (t) => {
  const { texml } = await rufeAn(IM_GESPRAECH);
  assert.match(texml, /<Dial\b/, `Vorbedingung: der Anruf ist angenommen, bekommen:\n${texml}`);
  const { rows } = await umgebung.srv.sql("SELECT stream_token FROM call WHERE to_e164 = $1", [IM_GESPRAECH.nummer]);
  const { zurueckziehen } = await stoereDatenbank(t, umgebung.srv.sql, NUMMERNSUCHE);

  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/webhooks/elevenlabs/init`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hermes-init-token": EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({
      ...initBindungsKoerper({ bindung: rows[0].stream_token, agentId: AGENT_ID, conversationId: "conv_langsame_suche" }),
      called_number: IM_GESPRAECH.nummer,
    }),
  });
  const text = await antwort.text();
  await zurueckziehen();

  assert.equal(antwort.status, HTTP_OK, text);
  const { conversation_config_override: gespraech } = JSON.parse(text);
  assert.equal(gespraech.agent.first_message, LOCALES.en.inboundEroeffnung("Eve Example"));
});
