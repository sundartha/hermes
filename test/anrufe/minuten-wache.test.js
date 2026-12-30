import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { OWNER_TEST_FIRST_NAME, OWNER_TEST_NUMBER, nowSeconds, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbankMitNutzungsereignissen } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { halteDatenbankAn } from "../gemeinsam/datenbank-stoerung.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const SEKUNDEN_JE_TAG = 86_400;
const MINUTEN_WACHE_TAKT_S = 15;
const LAST_ZUSCHLAG_S = 5;
const LESEFRIST_MS = 3_000;
const KURZER_ANRUF_LAEUFT_SEIT_S = 1;
const ENDGRUND_MINUTEN_ERSCHOEPFT = "budget-exhausted";

const KUNDE = "t_minuten_wache_7975";
const KUNDE_OHNE_PERIODE = "t_minuten_wache_ohne_periode_7975";
const GEBUCHTE_MINUTEN_LESEN = { tabelle: "usage_event", bei: "lesen", wenn: `gelesen.tenant_id = '${KUNDE}' AND gelesen.kind = 'voice_minute'` };
const KUNDENNUMMER = "+4915110017975";
const ANRUFER = "+4915199917975";
const KONTINGENT_STARTER = 30;
const GEBUCHT_FUER_ZWEI_RESTMINUTEN = 28;
const PERIODE_SEIT_TAGEN = 5;
const GEBUCHT_VOR_SEKUNDEN = 60;
const FREMDER_ANRUF_LAEUFT_SEIT_S = 150;
const BETREIBER_ANRUF_LAEUFT_SEIT_S = 6_000;
const OHNE_PERIODE_LAEUFT_SEIT_S = 10;
const HOECHSTDAUER_DES_FREMDEN_ANRUFS_S = 1_800;
const HOECHSTDAUER_DES_BETREIBERS_S = 7_200;

const periodenbeginn = () => Math.floor(Date.parse(isoVor(PERIODE_SEIT_TAGEN * SEKUNDEN_JE_TAG)) / MS_JE_SEKUNDE);

function saat() {
  const stand = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME },
      {
        id: KUNDE,
        status: "active",
        idpSubject: "sub-minuten-wache-7975",
        ownerName: "Kunde Minuten-Wache",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: periodenbeginn(),
      },
      {
        id: KUNDE_OHNE_PERIODE,
        status: "active",
        idpSubject: "sub-minuten-wache-ohne-periode-7975",
        ownerName: "Kunde ohne Periode",
        kycLevel: "card",
        stripePlanSlug: "starter",
      },
    ],
    numbers: [
      vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDENNUMMER, id: "num_kunde_wache_7975" }),
      vorspannSeedNummer({ tenantId: BOOTSTRAP_TENANT_ID, nummer: OWNER_TEST_NUMBER.e164, id: "num_owner_wache_7975" }),
    ],
    profiles: { [KUNDE]: { maxCallsPerHour: null } },
  });
  stand.usageEvents = [
    {
      id: `ue_${KUNDE}_vorab`,
      tenantId: KUNDE,
      callId: null,
      kind: USAGE_EVENT_KIND.VOICE_MINUTE,
      quantity: GEBUCHT_FUER_ZWEI_RESTMINUTEN,
      costCents: 0,
      occurredAt: isoVor(GEBUCHT_VOR_SEKUNDEN),
      stripeMeterSent: false,
    },
  ];
  return stand;
}

const umgebung = {};

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "7975-h4" }),
    ...vorspannMandantenUmgebung([KUNDE, BOOTSTRAP_TENANT_ID]),
    MULTI_TENANT: "true",
    MINUTEN_STARTER: String(KONTINGENT_STARTER),
    FRISTEN_TAKT_MS: "40",
  };
  umgebung.srv = await starteHermesAufTestdatenbankMitNutzungsereignissen({ env, seed: saat() });
  await umgebung.srv.sql("UPDATE tenant SET abo_zustand = $2 WHERE id = ANY($1)", [[KUNDE, KUNDE_OHNE_PERIODE], "aktiv"]);
}, GRENZE);

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
}, GRENZE);

const ANRUFZEILE_SQL = `SELECT c.status, c.failure_reason, c.ended_at,
    CASE WHEN f.faellig_um > c.answered_at::timestamptz THEN f.faellig_um END AS geld_geprueft_bis
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'geld' WHERE c.id = $1`;

async function anrufzeile(callId) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(ANRUFZEILE_SQL, [callId]);
  return zeile;
}

const fristZeit = (zeile) => (zeile.geld_geprueft_bis ? new Date(zeile.geld_geprueft_bis).toISOString() : null);

function ruftAn(to) {
  const body = new URLSearchParams({ CallSid: `CA-7975-h4-${to.slice(-4)}`, From: ANRUFER, To: to }).toString();
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/incoming`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, body) },
    body,
  });
}

async function eingehenderAnruf(to) {
  const antwort = await ruftAn(to);
  assert.equal(antwort.status, HTTP_OK);
  const texml = await antwort.text();
  assert.match(texml, /<Dial\b/, `Vorbedingung: der Anruf wird angenommen: ${texml}`);
  const { rows } = await umgebung.srv.sql("SELECT id FROM call WHERE direction = 'inbound' AND to_e164 = $1", [to]);
  assert.equal(rows.length, 1, "Vorbedingung: genau ein eingehender Anruf angelegt");
  return rows[0].id;
}

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'inbound', 'active', $4, $4, $5)`;

async function anrufLaeuftInAnderemProzess({ id, tenantId, seitSekunden, hoechstdauerS = HOECHSTDAUER_DES_FREMDEN_ANRUFS_S }) {
  await umgebung.srv.sql(LAUFENDER_ANRUF_SQL, [id, tenantId, `token-${id}`, isoVor(seitSekunden), hoechstdauerS]);
  return id;
}

const wacheHatGeprueft = (t, callId) =>
  umgebung.srv.warteBis(t, async () => {
    const zeile = await anrufzeile(callId);
    return zeile.status !== "active" || zeile.geld_geprueft_bis ? zeile : null;
  });

function vonDerWacheBeendet(zeile, warum) {
  assert.notEqual(zeile.status, "active", `${warum}: die Minuten-Wache beendet den Anruf, statt die naechste Pruefung einzutragen`);
  assert.equal(zeile.failure_reason, ENDGRUND_MINUTEN_ERSCHOEPFT, `${warum}: der Anruf endet mit dem Grund der Minuten-Wache`);
}

test(
  "SG-33 Zwei Prozesse: verbraucht ein Anruf eines anderen Prozesses die Restminuten, beendet die Minuten-Wache den laufenden Anruf dieses Prozesses binnen 15 s",
  GRENZE,
  async (t) => {
    const hier = await eingehenderAnruf(KUNDENNUMMER);
    const erstePruefung = fristZeit(await umgebung.srv.warteBis(t, async () => {
      const zeile = await anrufzeile(hier);
      return zeile.geld_geprueft_bis ? zeile : null;
    }));
    assert.equal((await anrufzeile(hier)).status, "active", "Vorbedingung: mit 2 Restminuten laeuft der angenommene Anruf");

    const {
      rows: [{ jetzt: verbrauchtAb }],
    } = await umgebung.srv.sql("SELECT now() AS jetzt");
    await anrufLaeuftInAnderemProzess({ id: "call_fremd_7975_h4", tenantId: KUNDE, seitSekunden: FREMDER_ANRUF_LAEUFT_SEIT_S });
    const ende = await umgebung.srv.warteBis(t, async () => {
      const zeile = await anrufzeile(hier);
      return zeile.status !== "active" || fristZeit(zeile) !== erstePruefung ? zeile : null;
    });

    vonDerWacheBeendet(ende, "2 Restminuten, der Anruf im anderen Prozess laeuft seit 150 s");
    const nachSekunden = (Date.parse(new Date(ende.ended_at).toISOString()) - Date.parse(new Date(verbrauchtAb).toISOString())) / MS_JE_SEKUNDE;
    assert.ok(
      nachSekunden <= MINUTEN_WACHE_TAKT_S + LAST_ZUSCHLAG_S,
      `die Minuten-Wache beendet binnen ${MINUTEN_WACHE_TAKT_S} s, nachdem die Restsekunden 0 erreichen, gebraucht: ${nachSekunden} s`,
    );
  },
);

test("Minuten-Wache: der Anruf eines anderen Prozesses ueber den Restminuten des Kunden wird beendet, auch ohne Anruf in diesem Prozess", GRENZE, async (t) => {
  const fremd = await anrufLaeuftInAnderemProzess({ id: "call_fremd_allein_7975_h4", tenantId: KUNDE, seitSekunden: FREMDER_ANRUF_LAEUFT_SEIT_S });

  vonDerWacheBeendet(await wacheHatGeprueft(t, fremd), "2 Restminuten, der Anruf laeuft seit 150 s");
});

const ZWEI_LAUFENDE_ANRUFE_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s, minutenfaktor)
  VALUES ('call_erster', $1, 'token_erster', 'outbound', 'active', $2, $2, $3, $4), ('call_zweiter', $1, 'token_zweiter', 'outbound', 'active', $2, $2, $3, $5)`;

const zweiAnrufeLaufenSeit30Sekunden = (ersterFaktor, zweiterFaktor) =>
  umgebung.srv.sql(ZWEI_LAUFENDE_ANRUFE_SQL, [KUNDE, isoVor(30), HOECHSTDAUER_DES_FREMDEN_ANRUFS_S, ersterFaktor, zweiterFaktor]);

const beideGeprueft = async (t) => {
  const zeilen = [await wacheHatGeprueft(t, "call_erster"), await wacheHatGeprueft(t, "call_zweiter")];
  return zeilen.map(({ status, failure_reason: grund }) => ({ laeuft: status === "active", grund }));
};

test("Minuten-Wache: bei 2 Restminuten verbrauchen zwei Anrufe seit 30 s mit Faktor 3 und 1 zusammen 120 s, Hermes beendet beide", GRENZE, async (t) => {
  await zweiAnrufeLaufenSeit30Sekunden(3, 1);

  assert.deepEqual(await beideGeprueft(t), [
    { laeuft: false, grund: ENDGRUND_MINUTEN_ERSCHOEPFT },
    { laeuft: false, grund: ENDGRUND_MINUTEN_ERSCHOEPFT },
  ]);
});

test("Minuten-Wache: bei 2 Restminuten verbrauchen zwei Anrufe seit 30 s mit Faktor 1 zusammen 60 s, beide laufen weiter", GRENZE, async (t) => {
  await zweiAnrufeLaufenSeit30Sekunden(1, 1);

  assert.deepEqual(await beideGeprueft(t), [
    { laeuft: true, grund: null },
    { laeuft: true, grund: null },
  ]);
});

test("Minuten-Wache fail-closed: ohne Periode in der Kopie hat der Kunde 0 Restminuten, sein laufender Anruf wird beendet", GRENZE, async (t) => {
  const ohnePeriode = await anrufLaeuftInAnderemProzess({ id: "call_ohne_periode_7975_h4", tenantId: KUNDE_OHNE_PERIODE, seitSekunden: OHNE_PERIODE_LAEUFT_SEIT_S });

  vonDerWacheBeendet(await wacheHatGeprueft(t, ohnePeriode), "ohne Periodenbeginn");
});

test("Minuten-Wache: einen Anruf des Betreiber-Mandanten beendet sie nie, auch ohne Abo und Restminuten", GRENZE, async (t) => {
  const betreiber = await anrufLaeuftInAnderemProzess({
    id: "call_betreiber_7975_h4",
    tenantId: BOOTSTRAP_TENANT_ID,
    seitSekunden: BETREIBER_ANRUF_LAEUFT_SEIT_S,
    hoechstdauerS: HOECHSTDAUER_DES_BETREIBERS_S,
  });
  const erster = await anrufLaeuftInAnderemProzess({ id: "call_kunde_erster_7975_h4", tenantId: KUNDE, seitSekunden: FREMDER_ANRUF_LAEUFT_SEIT_S });
  vonDerWacheBeendet(await wacheHatGeprueft(t, erster), "Vorbedingung: der Kundenanruf ueber den Restminuten");
  const zweiter = await anrufLaeuftInAnderemProzess({ id: "call_kunde_zweiter_7975_h4", tenantId: KUNDE, seitSekunden: FREMDER_ANRUF_LAEUFT_SEIT_S });
  vonDerWacheBeendet(await wacheHatGeprueft(t, zweiter), "Vorbedingung: eine spaetere Runde der Wache ist gelaufen");

  const zeile = await anrufzeile(betreiber);
  assert.equal(zeile.status, "active", "der Betreiber-Mandant ist von Restminuten ausgenommen, die Minuten-Wache beendet seinen Anruf nicht");
  assert.equal(zeile.failure_reason, null);
});

async function anrufMitVerzoegertemLesen(t, verzoegerungMs) {
  await umgebung.srv.uhr.anhalten();
  const lesen = await halteDatenbankAn(t, umgebung.srv, GEBUCHTE_MINUTEN_LESEN);
  const anruf = await anrufLaeuftInAnderemProzess({ id: "call_lesen_haengt_7975_h4", tenantId: KUNDE, seitSekunden: KURZER_ANRUF_LAEUFT_SEIT_S });
  await lesen.erreicht(t);
  await umgebung.srv.uhr.vorstellen(verzoegerungMs);
  await lesen.beheben();
  return wacheHatGeprueft(t, anruf);
}

test("Minuten-Wache: kommen die gebuchten Minuten kurz vor Ablauf von 3 s aus der Datenbank, laeuft der Anruf mit Restminuten weiter", GRENZE, async (t) => {
  const zeile = await anrufMitVerzoegertemLesen(t, LESEFRIST_MS - 1);
  assert.equal(zeile.status, "active", "die Antwort kam vor Ablauf der Lesefrist, und der Kunde hat noch Restminuten");
});

test("Minuten-Wache: kommen die gebuchten Minuten nicht binnen 3 s aus der Datenbank, beendet sie den Anruf", GRENZE, async (t) => {
  const zeile = await anrufMitVerzoegertemLesen(t, LESEFRIST_MS);
  vonDerWacheBeendet(zeile, "die Datenbank nannte die Restminuten nicht binnen 3 s");
});

async function texmlMitVerzoegertemLesen(t, verzoegerungMs) {
  await umgebung.srv.uhr.anhalten();
  const lesen = await halteDatenbankAn(t, umgebung.srv, GEBUCHTE_MINUTEN_LESEN);
  const gerufen = ruftAn(KUNDENNUMMER);
  await lesen.erreicht(t);
  await umgebung.srv.uhr.vorstellen(verzoegerungMs);
  await lesen.beheben();
  const antwort = await gerufen;
  assert.equal(antwort.status, HTTP_OK);
  return antwort.text();
}

async function angelegteAnrufe() {
  const { rows } = await umgebung.srv.sql("SELECT direction, status FROM call WHERE tenant_id = $1", [KUNDE]);
  return rows.map(({ direction, status }) => ({ direction, status }));
}

test("Eingehender Anruf: dauert das Lesen der gebuchten Minuten 4 s, nimmt Hermes ihn an", GRENZE, async (t) => {
  const texml = await texmlMitVerzoegertemLesen(t, 4_000);

  assert.match(texml, /<Dial\b/, `der Kunde hat 2 Restminuten, bekommen:\n${texml}`);
  assert.deepEqual(await angelegteAnrufe(), [{ direction: "inbound", status: "active" }]);
});

test("Eingehender Anruf: sind die gebuchten Minuten 13,5 s nach Eintreffen nicht gelesen, hört der Anrufer die Störungsansage, und es entsteht kein Anruf", GRENZE, async (t) => {
  const texml = await texmlMitVerzoegertemLesen(t, 13_500);

  assert.ok(texml.includes(LOCALES.en.turnErrorSpeech), `der Anrufer soll „${LOCALES.en.turnErrorSpeech}“ hören, bekommen:\n${texml}`);
  assert.match(texml, /<Hangup\/>/);
  assert.deepEqual(await angelegteAnrufe(), []);
});
