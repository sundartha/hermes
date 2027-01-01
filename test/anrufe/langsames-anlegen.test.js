import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { halteDatenbankAn, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { OWNER_TEST_NUMBER, postTelnyxIncoming, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 60_000 };
const KEINE_ANTWORT_NACH_MS = 15_000;
const HTTP_OK = 200;
const ANRUFER = "+12025557001";
const ANGERUFENER = "+4930000000002";
const STOERUNGSANSAGE = LOCALES.en.turnErrorSpeech;
const NUMMERNSUCHE = sucheUeberAlleKunden("number");
const SPEICHERN_BESTAETIGEN = { tabelle: "call", bei: "INSERT" };
const ANRUF_SCHREIBEN = /^\s*INSERT INTO call\b/;
const ZAEHLEN_IN_DER_NUTZUNG = /^\s*INSERT INTO usage\b/;
const SCHREIBEN_NACH_DEM_SPEICHERN = /^\s*(INSERT INTO usage|UPDATE call)\b/;

const BETREIBER = { id: BOOTSTRAP_TENANT_ID, nummer: OWNER_TEST_NUMBER.e164 };
const SCHREIBEN_HAENGT = { id: "t_schreiben_haengt", nummer: "+12025553301" };
const SPAET_BESTAETIGT = { id: "t_spaet_bestaetigt", nummer: "+12025553302" };
const DANACH_HAENGT = { id: "t_danach_haengt", nummer: "+12025553303" };
const LANGSAM = { id: "t_anlegen_langsam", nummer: "+12025553304" };
const ZAEHLEN_HAENGT = { id: "t_zaehlen_haengt", nummer: "+12025553305" };
const KUNDEN = [SCHREIBEN_HAENGT, SPAET_BESTAETIGT, DANACH_HAENGT, LANGSAM, ZAEHLEN_HAENGT];
const KUNDEN_IDS = KUNDEN.map(({ id }) => id);

const umgebung = {};

before(async () => {
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannMandantenUmgebung([...KUNDEN_IDS, BETREIBER.id]),
      MULTI_TENANT: "true",
      ELEVENLABS_AGENT_ID: "agent_langsames_anlegen",
      ELEVENLABS_OUTBOUND_ENABLED: "false",
      FAKE_ORIGINATE: "true",
      PRECALL_BRIEFING_ENABLED: "false",
      ALLOWED_COUNTRY_CODES: "+49,+1",
    },
    seed: seedState({
      tenants: [
        { id: BETREIBER.id, status: "active", ownerName: "Jonas Beispiel" },
        ...KUNDEN_IDS.map((id) => ({ id, status: "active", idpSubject: `sub-${id}`, kycLevel: "card", ownerName: "Eve Example", country: "US", ...kontingentSaat() })),
      ],
      numbers: [BETREIBER, ...KUNDEN].map(({ id, nummer }) => vorspannSeedNummer({ tenantId: id, nummer })),
      profiles: { [ZAEHLEN_HAENGT.id]: { maxCallsPerHour: null } },
    }),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [KUNDEN_IDS] }],
  });
  await umgebung.srv.uhr.anhalten();
}, { timeout: 120_000 });

after(() => umgebung.srv?.stop());

async function rufeAn({ id, nummer }, wievielter = 1) {
  const antwort = await postTelnyxIncoming(umgebung.srv, { callSid: `CA_${id}_${wievielter}`, from: ANRUFER, to: nummer });
  return { status: antwort.status, texml: await antwort.text() };
}

async function laesstAnrufen({ id }) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": id },
    body: JSON.stringify({ to: ANGERUFENER, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
  });
  return { status: antwort.status, body: await antwort.json() };
}

beforeEach((t) => {
  t.after(() => umgebung.srv.stoeren.aufheben());
});

async function antwortWaehrendDieDatenbankHaengt(anruf, wer = "der Anrufer") {
  const keineAntwort = once(AbortSignal.timeout(KEINE_ANTWORT_NACH_MS), "abort").then(() =>
    assert.fail(`${wer} soll eine Antwort bekommen, solange die Datenbank noch hängt, bekommen: keine`),
  );
  return Promise.race([anruf, keineAntwort]);
}

const offeneSchreibvorgaengeAbwarten = () => umgebung.srv.leseSpeicher();

async function datenbankHaengtBei(t, anweisung) {
  const { stoeren, warteBis } = umgebung.srv;
  await stoeren.haengend(anweisung);
  return {
    erreicht: () => warteBis(t, async () => (await stoeren.gehalten()) > 0),
    antwortetWieder: async () => {
      await stoeren.aufheben();
      await offeneSchreibvorgaengeAbwarten();
    },
  };
}

async function zeilenVon({ id }, abfrage) {
  const { rows } = await umgebung.srv.sql(abfrage, [id]);
  return rows;
}

const anrufeVon = (kunde) => zeilenVon(kunde, "SELECT status, from_e164, to_e164 FROM call WHERE tenant_id = $1 ORDER BY seq");
const leitungsplaetzeVon = (kunde) => zeilenVon(kunde, "SELECT call_id FROM leitungsplatz WHERE tenant_id = $1");

async function gezaehlteAnrufeVon(kunde) {
  const [{ anzahl }] = await zeilenVon(kunde, "SELECT COALESCE(sum(calls), 0)::int AS anzahl FROM usage WHERE tenant_id = $1");
  return anzahl;
}

function hoertStoerungsansage({ status, texml }) {
  assert.equal(status, HTTP_OK);
  assert.ok(texml.includes(STOERUNGSANSAGE), `der Anrufer soll „${STOERUNGSANSAGE}“ hören, bekommen:\n${texml}`);
  assert.match(texml, /<Hangup\/>/);
}

function wirdAngenommen({ status, texml }) {
  assert.equal(status, HTTP_OK);
  assert.match(texml, /<Dial\b/, `erwartet wird die Annahme, bekommen:\n${texml}`);
}

for (const { wer, kunde } of [
  { wer: "Dauert bei einem Kunden", kunde: SCHREIBEN_HAENGT },
  { wer: "Dauert beim Betreiber, für den keine Minutengrenze gilt,", kunde: BETREIBER },
]) {
  test(`${wer} die Nummernsuche 10 Sekunden und hängt danach das Schreiben des Anrufs 3,5 Sekunden, hört der Anrufer die Störungsansage, und auch nach der Störung bleiben weder Anruf noch Leitungsplatz`, GRENZE, async (t) => {
    const suche = await halteDatenbankAn(t, umgebung.srv, NUMMERNSUCHE);
    const anruf = rufeAn(kunde);
    await suche.erreicht(t);
    await umgebung.srv.uhr.vorstellen(10_000);
    const schreiben = await datenbankHaengtBei(t, ANRUF_SCHREIBEN);
    await suche.freigeben();
    await schreiben.erreicht();
    await umgebung.srv.uhr.vorstellen(3_500);

    hoertStoerungsansage(await antwortWaehrendDieDatenbankHaengt(anruf));
    await schreiben.antwortetWieder();
    assert.deepEqual(await anrufeVon(kunde), []);
    assert.deepEqual(await leitungsplaetzeVon(kunde), []);
  });
}

test("Bestätigt die Datenbank das Speichern des Anrufs erst nach 13,5 Sekunden, hört der Anrufer die Störungsansage, der Anruf steht als gescheitert da, belegt keinen Leitungsplatz und zählt nicht, und der nächste Anruf wird angenommen", GRENZE, async (t) => {
  const { srv } = umgebung;
  const bestaetigung = await halteDatenbankAn(t, srv, SPEICHERN_BESTAETIGEN);
  const anruf = rufeAn(SPAET_BESTAETIGT);
  await bestaetigung.erreicht(t);
  await srv.uhr.vorstellen(13_500);

  hoertStoerungsansage(await antwortWaehrendDieDatenbankHaengt(anruf));
  await bestaetigung.beheben();
  await offeneSchreibvorgaengeAbwarten();
  const gescheitert = { status: "failed", from_e164: ANRUFER, to_e164: SPAET_BESTAETIGT.nummer };
  assert.deepEqual(await anrufeVon(SPAET_BESTAETIGT), [gescheitert]);
  assert.deepEqual(await leitungsplaetzeVon(SPAET_BESTAETIGT), []);
  assert.equal(await gezaehlteAnrufeVon(SPAET_BESTAETIGT), 0);

  wirdAngenommen(await rufeAn(SPAET_BESTAETIGT, 2));
  assert.deepEqual(await anrufeVon(SPAET_BESTAETIGT), [gescheitert, { ...gescheitert, status: "active" }]);
});

test("Hängt die Datenbank direkt nach dem Speichern des Anrufs, wird er trotzdem angenommen und zählt nach der Störung genau einmal in der Nutzung", GRENZE, async (t) => {
  const danach = await datenbankHaengtBei(t, SCHREIBEN_NACH_DEM_SPEICHERN);

  wirdAngenommen(await antwortWaehrendDieDatenbankHaengt(rufeAn(DANACH_HAENGT)));
  await danach.erreicht();
  await danach.antwortetWieder();

  await umgebung.srv.warteBis(t, async () => (await gezaehlteAnrufeVon(DANACH_HAENGT)) > 0);
  assert.equal(await gezaehlteAnrufeVon(DANACH_HAENGT), 1);
  assert.deepEqual(await anrufeVon(DANACH_HAENGT), [{ status: "active", from_e164: ANRUFER, to_e164: DANACH_HAENGT.nummer }]);
});

test("Hängt bei einem ausgehenden Anruf nur das Zählen in der Nutzung, startet der Anruf für den Kunden trotzdem und zählt nach der Störung genau einmal", GRENZE, async (t) => {
  const zaehlen = await datenbankHaengtBei(t, ZAEHLEN_IN_DER_NUTZUNG);

  const { status, body } = await antwortWaehrendDieDatenbankHaengt(laesstAnrufen(ZAEHLEN_HAENGT), "der Kunde");
  assert.equal(status, HTTP_OK, JSON.stringify(body));
  await zaehlen.erreicht();
  await zaehlen.antwortetWieder();

  await umgebung.srv.warteBis(t, async () => (await gezaehlteAnrufeVon(ZAEHLEN_HAENGT)) > 0);
  assert.equal(await gezaehlteAnrufeVon(ZAEHLEN_HAENGT), 1);
});

test("Dauert das Schreiben des Anrufs 3 Sekunden, wird er angenommen", GRENZE, async (t) => {
  const schreiben = await datenbankHaengtBei(t, ANRUF_SCHREIBEN);
  const anruf = rufeAn(LANGSAM);
  await schreiben.erreicht();
  await umgebung.srv.uhr.vorstellen(3_000);
  await umgebung.srv.stoeren.aufheben();

  wirdAngenommen(await anruf);
  assert.deepEqual(await anrufeVon(LANGSAM), [{ status: "active", from_e164: ANRUFER, to_e164: LANGSAM.nummer }]);
});
