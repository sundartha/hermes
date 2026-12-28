import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { metrikenVon, startEmpfaenger, wert } from "../gemeinsam/otlp-empfaenger.js";
import { makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const KENNZAHL = "hermes.cost.collect_failed";

const iso = (sekunden) => new Date(sekunden * 1000).toISOString();
const ABGEHOBEN_S = nowSeconds() - 300;
const ABGEHOBEN = iso(ABGEHOBEN_S);
const AUFGELEGT_NACH_90_S = iso(ABGEHOBEN_S + 90);

const anruf = (name, extra = {}) => seedCall({ id: `call_9957_${name}`, provider: "telnyx", maxDurationS: 1_800, ...extra });
const ZWEI_BEINE = anruf("zwei_beine");
const ZWEIMAL = anruf("zweimal");
const LAUFEND = anruf("laufend", {
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  callControlId: "cc_angerufener",
  startedAt: ABGEHOBEN,
  answeredAt: ABGEHOBEN,
});
const OHNE_BETRAG = anruf("ohne_betrag");
const SCHREIBEN_GESTOERT = anruf("schreiben_gestoert");
const LESEN_GESTOERT = anruf("lesen_gestoert");
const KOSTENLOS = anruf("kostenlos");
const UNBEKANNT = "call_9957_unbekannt";

const KOSTEN_SQL = `SELECT bein, tenant_id, kosten_mikro_usd::float8 AS kosten
  FROM anruf_telnyx_kosten WHERE call_id = $1 ORDER BY bein`;
const ANRUF_SQL = `SELECT status, ended_at, el_call_control_id,
    (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS minuten
  FROM call c WHERE id = $1`;
const ABGEHOBEN_VERMERKEN = `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, callee_id, abgehoben, expires_at)
  VALUES ($1, $2, 'tok_9957', 'Guten Tag', $3, true, now() + interval '1 hour')`;
const STOERUNG_FUNKTION = `CREATE FUNCTION test_telnyx_stoerung() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'test: Schreiben gestoert'; END $$`;
const STOERUNG_AN = `CREATE TRIGGER test_telnyx_stoerung BEFORE INSERT ON anruf_telnyx_kosten FOR EACH ROW
  WHEN (NEW.call_id = '${SCHREIBEN_GESTOERT.id}') EXECUTE FUNCTION test_telnyx_stoerung()`;
const STOERUNG_AUS = "DROP TRIGGER test_telnyx_stoerung ON anruf_telnyx_kosten";
const ANRUFE_UNLESBAR = "ALTER TABLE anruf_schluessel RENAME TO anruf_schluessel_versteckt";
const ANRUFE_LESBAR = "ALTER TABLE anruf_schluessel_versteckt RENAME TO anruf_schluessel";

const umgebung = {};

before(async () => {
  umgebung.signer = makeTelnyxSigner();
  umgebung.empfaenger = await startEmpfaenger();
  umgebung.srv = await starteHermesAufPglite({
    seed: seedState({ calls: [ZWEI_BEINE, ZWEIMAL, LAUFEND, OHNE_BETRAG, SCHREIBEN_GESTOERT, LESEN_GESTOERT, KOSTENLOS] }),
    env: {
      SKIP_TWILIO_SIGNATURE_CHECK: "false",
      TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
      METRIKEN_OTLP_URL: umgebung.empfaenger.url,
      METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
      METRIKEN_INTERVALL_MS: "50",
    },
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.empfaenger?.stop();
}, GRENZE);

function signiert(callId, data, { elBein = false, gesendetUm = nowSeconds() } = {}) {
  const rumpf = JSON.stringify({ data });
  const zeitstempel = String(gesendetUm);
  return {
    pfad: `/voice/vorspann?callId=${callId}${elBein ? "&bein=el" : ""}`,
    optionen: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "telnyx-timestamp": zeitstempel,
        "telnyx-signature-ed25519": umgebung.signer.sign(zeitstempel, rumpf),
      },
      body: rumpf,
    },
  };
}

const kostenmeldung = (callId, { bein, betrag }, optionen) =>
  signiert(
    callId,
    {
      id: `evt-kosten-${callId}-${bein}`,
      event_type: "call.cost",
      payload: { call_control_id: bein, status: "success", total_cost: betrag, cost_parts: [{ call_part: "sip-trunking", cost: betrag, currency: "USD" }] },
    },
    optionen,
  );

const aufgelegt = (callId, bein) =>
  signiert(callId, { id: `evt-ende-${callId}`, event_type: "call.hangup", occurred_at: AUFGELEGT_NACH_90_S, payload: { call_control_id: bein } });

const stelleZu = async ({ pfad, optionen }) => (await abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, optionen)).status;
const kostenAm = async (callId) => (await umgebung.srv.sql(KOSTEN_SQL, [callId])).rows;
const anrufstand = async (callId) => {
  const { rows } = await umgebung.srv.sql(ANRUF_SQL, [callId]);
  return rows[0];
};
const zeile = (bein, kosten) => ({ bein, tenant_id: BOOTSTRAP_TENANT_ID, kosten });

function fehlendeTelnyxKosten(export_) {
  const punkte = metrikenVon(export_).flatMap(({ name, sum }) => (name === KENNZAHL ? sum.dataPoints : []));
  const telnyx = punkte.filter(({ attributes }) => attributes.some(({ key, value }) => key === "quelle" && value.stringValue === "telnyx"));
  return telnyx.length > 0 ? { anzahl: wert(telnyx) } : null;
}

async function gezaehlteFehlende(t) {
  const { srv, empfaenger } = umgebung;
  const nachLaufendemExport = empfaenger.exporte.length + 1;
  const naechsterStand = () => {
    const neue = empfaenger.exporte.slice(nachLaufendemExport);
    return neue.map(fehlendeTelnyxKosten).find(Boolean);
  };
  const stand = await srv.warteBis(t, naechsterStand, [empfaenger.ereignisse]);
  return stand.anzahl;
}

test("Meldet Telnyx die Kosten beider Leitungen eines ausgehenden Anrufs, stehen beide Beträge mit dem Kunden am Anruf", GRENZE, async () => {
  assert.equal(await stelleZu(kostenmeldung(ZWEI_BEINE.id, { bein: "cc_a", betrag: "0.0421" })), HTTP_OK);
  assert.equal(await stelleZu(kostenmeldung(ZWEI_BEINE.id, { bein: "cc_b", betrag: "0.0012" }, { elBein: true })), HTTP_OK);

  assert.deepEqual(await kostenAm(ZWEI_BEINE.id), [zeile("cc_a", 42_100), zeile("cc_b", 1_200)], "zusammen 43.300 Mikro-USD");
});

test("Schickt Telnyx dieselbe Kostenmeldung später noch einmal, zählt der Betrag einmal", GRENZE, async () => {
  const jetzt = nowSeconds();
  const kosten = { bein: "cc_a", betrag: "0.0421" };
  assert.equal(await stelleZu(kostenmeldung(ZWEIMAL.id, kosten, { gesendetUm: jetzt - 1 })), HTTP_OK);
  assert.equal(await stelleZu(kostenmeldung(ZWEIMAL.id, kosten, { gesendetUm: jetzt })), HTTP_OK, "auch die Wiederholung wird angenommen");

  assert.deepEqual(await kostenAm(ZWEIMAL.id), [zeile("cc_a", 42_100)]);
});

test("Eine Kostenmeldung während des Gesprächs lässt den Anruf unberührt, erst das Auflegen beendet und bucht ihn", GRENZE, async () => {
  await umgebung.srv.sql(ABGEHOBEN_VERMERKEN, [LAUFEND.id, BOOTSTRAP_TENANT_ID, "cc_angerufener"]);

  assert.equal(await stelleZu(kostenmeldung(LAUFEND.id, { bein: "cc_elevenlabs", betrag: "0.0012" }, { elBein: true })), HTTP_OK);
  assert.deepEqual(
    await anrufstand(LAUFEND.id),
    { status: "active", ended_at: null, el_call_control_id: null, minuten: 0 },
    "die Kostenmeldung beendet nichts, bucht nichts und trägt keine Leitung ein",
  );

  assert.equal(await stelleZu(aufgelegt(LAUFEND.id, "cc_angerufener")), HTTP_OK);
  assert.deepEqual(
    await anrufstand(LAUFEND.id),
    { status: "completed", ended_at: AUFGELEGT_NACH_90_S, el_call_control_id: null, minuten: 2 },
    "das Auflegen nach 90 Sekunden beendet den Anruf und bucht zwei Minuten",
  );
});

test("Meldet Telnyx Kosten ohne Betrag, steht nichts am Anruf und die Kennzahl zählt einmal fehlende Telnyx-Kosten", GRENZE, async (t) => {
  const vorher = await gezaehlteFehlende(t);

  assert.equal(await stelleZu(kostenmeldung(OHNE_BETRAG.id, { bein: "cc_a", betrag: null })), HTTP_OK);

  assert.equal((await gezaehlteFehlende(t)) - vorher, 1, `${KENNZAHL}{quelle="telnyx"} steigt um 1`);
  assert.deepEqual(await kostenAm(OHNE_BETRAG.id), []);
});

test("Kann Hermes die Kosten nicht speichern, bekommt Telnyx einen Fehler, und die Wiederholung derselben Zustellung speichert sie", GRENZE, async () => {
  const { srv } = umgebung;
  const zustellung = kostenmeldung(SCHREIBEN_GESTOERT.id, { bein: "cc_a", betrag: "0.0421" });
  await srv.sql(STOERUNG_FUNKTION);
  await srv.sql(STOERUNG_AN);
  assert.equal(await stelleZu(zustellung), HTTP_NICHT_ERREICHBAR);
  await srv.sql(STOERUNG_AUS);

  assert.equal(await stelleZu(zustellung), HTTP_OK);
  assert.deepEqual(await kostenAm(SCHREIBEN_GESTOERT.id), [zeile("cc_a", 42_100)]);
});

test("Kann Hermes den Anruf zur Kostenmeldung nicht lesen, bekommt Telnyx einen Fehler, und die Wiederholung derselben Zustellung speichert die Kosten", GRENZE, async () => {
  const { srv } = umgebung;
  const zustellung = kostenmeldung(LESEN_GESTOERT.id, { bein: "cc_a", betrag: "0.0421" });
  await srv.sql(ANRUFE_UNLESBAR);
  try {
    assert.equal(await stelleZu(zustellung), HTTP_NICHT_ERREICHBAR);
  } finally {
    await srv.sql(ANRUFE_LESBAR);
  }

  assert.equal(await stelleZu(zustellung), HTTP_OK);
  assert.deepEqual(await kostenAm(LESEN_GESTOERT.id), [zeile("cc_a", 42_100)]);
});

test("Eine Kostenmeldung zu einem unbekannten Anruf nimmt Hermes an, speichert nichts und zählt sie nicht als fehlend", GRENZE, async (t) => {
  const vorher = await gezaehlteFehlende(t);

  assert.equal(await stelleZu(kostenmeldung(UNBEKANNT, { bein: "cc_a", betrag: "0.0421" })), HTTP_OK);

  assert.equal((await gezaehlteFehlende(t)) - vorher, 0, `${KENNZAHL}{quelle="telnyx"} bleibt gleich`);
  assert.deepEqual(await kostenAm(UNBEKANNT), []);
});

test("Meldet Telnyx den Betrag 0, steht 0 am Anruf und gilt nicht als fehlend", GRENZE, async (t) => {
  const vorher = await gezaehlteFehlende(t);

  assert.equal(await stelleZu(kostenmeldung(KOSTENLOS.id, { bein: "cc_a", betrag: "0" })), HTTP_OK);

  assert.equal((await gezaehlteFehlende(t)) - vorher, 0, `${KENNZAHL}{quelle="telnyx"} bleibt gleich`);
  assert.deepEqual(await kostenAm(KOSTENLOS.id), [zeile("cc_a", 0)]);
});
