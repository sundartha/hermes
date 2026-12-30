import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { TELNYX_TEST_SIGNATURE_HEADERS } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { gespraech, starteElAttrappe } from "./elevenlabs-gespraeche-attrappe.js";
import { ersterKostenstand } from "./fehlende-kosten.js";

const GRENZE = { timeout: 180_000 };
const HTTP_OK = 200;
const MINUTE_MS = 60_000;

const ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    answered_at, ended_at, max_duration_s, provider, call_control_id, el_call_control_id, elevenlabs_conversation_id)
  VALUES ($1, $2, 'tok_' || $1, 'outbound', $3, '+15005550006', '+14155550100', 'Termin vereinbaren', $4, $5, $6, 600, 'telnyx', $7, $8, $9)`;
const GESAMT_LESEN = "SELECT telnyx_mikro_usd::float8 AS telnyx, vollstaendig FROM anruf_kosten_gesamt WHERE call_id = $1";
const ELEVENLABS_LESEN = "SELECT elevenlabs_mikro_usd::float8 AS elevenlabs FROM anruf_kosten WHERE call_id = $1";
const STOERUNG_FUNKTION = `CREATE FUNCTION test_vermerk_stoerung() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'test: Schreiben gestoert'; END $$`;
const anrufUnveraenderbar = (id) =>
  `CREATE TRIGGER test_vermerk_stoerung BEFORE UPDATE ON call FOR EACH ROW WHEN (NEW.id = '${id}') EXECUTE FUNCTION test_vermerk_stoerung()`;
const ANRUF_WIEDER_AENDERBAR = "DROP TRIGGER test_vermerk_stoerung ON call";

const umgebung = { jetztMs: Date.parse("2026-03-02T10:00:00.000Z") };

const vorMinuten = (minuten) => new Date(umgebung.jetztMs - minuten * MINUTE_MS).toISOString();
const uhrStellen = () => umgebung.srv.uhr.stellen(vorMinuten(0));

async function minutenVergehen(minuten) {
  umgebung.jetztMs += minuten * MINUTE_MS;
  await uhrStellen();
}

before(async () => {
  umgebung.elevenlabs = await starteElAttrappe();
  umgebung.empfaenger = await startEmpfaenger();
  umgebung.srv = await starteHermesAufPglite({
    env: {
      ELEVENLABS_API_BASE: umgebung.elevenlabs.url,
      METRIKEN_OTLP_URL: umgebung.empfaenger.url,
      METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
      METRIKEN_INTERVALL_MS: "50",
      ...MINUTENTAKT_AUF_SIGNAL,
    },
  });
  await uhrStellen();
  await umgebung.srv.sql(STOERUNG_FUNKTION);
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.empfaenger?.stop();
  await umgebung.elevenlabs?.close();
}, GRENZE);

const BEENDETER_ANRUF = Object.freeze({ status: "completed", angenommen: true, endeVorMinuten: 0, angerufener: null, elevenlabsLeitung: null, gespraechId: null });

function anruf(id, angaben = {}) {
  const { status, angenommen, endeVorMinuten, angerufener, elevenlabsLeitung, gespraechId } = { ...BEENDETER_ANRUF, ...angaben };
  const beginn = vorMinuten(endeVorMinuten + 2);
  const ende = status === "active" ? null : vorMinuten(endeVorMinuten);
  return umgebung.srv.sql(ANRUF_ANLEGEN, [id, BOOTSTRAP_TENANT_ID, status, beginn, angenommen ? beginn : null, ende, angerufener, elevenlabsLeitung, gespraechId]);
}

async function telnyxMeldet(callId, leitung, betrag) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { ...TELNYX_TEST_SIGNATURE_HEADERS, "content-type": "application/json" },
    body: JSON.stringify({
      data: {
        id: `evt_${leitung}`,
        event_type: "call.cost",
        payload: { call_control_id: leitung, status: "success", total_cost: betrag, cost_parts: [{ call_part: "sip-trunking", cost: betrag, currency: "USD" }] },
      },
    }),
  });
  assert.equal(antwort.status, HTTP_OK, "Voraussetzung: Hermes nimmt die Kostenmeldung an");
}

async function beginneLauf() {
  const zuletztBeendet = `call_zeuge_${randomUUID()}`;
  await anruf(zuletztBeendet, { angenommen: false, endeVorMinuten: 2 });
  starteMinutenlauf(umgebung.srv);
  return zuletztBeendet;
}

async function elevenlabsKosten(callId) {
  const { rows } = await umgebung.srv.sql(ELEVENLABS_LESEN, [callId]);
  return rows[0]?.elevenlabs;
}

const bisLaufFertig = (t, zuletztBeendet) => umgebung.srv.warteBis(t, async () => (await elevenlabsKosten(zuletztBeendet)) === 0);
const einLauf = async (t) => bisLaufFertig(t, await beginneLauf());

async function gezaehlt(t) {
  const { srv, empfaenger } = umgebung;
  const danachErfasste = exporteAbJetzt(empfaenger);
  const naechsterStand = () => ersterKostenstand(danachErfasste());
  const { telnyx, speicher } = await srv.warteBis(t, naechsterStand, [empfaenger.ereignisse]);
  return { telnyx, speicher };
}

async function neuGezaehlt(t, ablauf) {
  const vorher = await gezaehlt(t);
  await ablauf();
  const nachher = await gezaehlt(t);
  return { telnyx: nachher.telnyx - vorher.telnyx, speicher: nachher.speicher - vorher.speicher };
}

test("Meldet Telnyx zu einem angenommenen Anruf keine Kosten, zählt Hermes das 60 Minuten nach dem Ende einmal, danach nie wieder, auch nicht nach einem Neustart", GRENZE, async (t) => {
  await anruf("call_tf_ohne_meldung");

  await minutenVergehen(59);
  const nach59Minuten = await neuGezaehlt(t, () => einLauf(t));
  await minutenVergehen(1);
  const nach60Minuten = await neuGezaehlt(t, () => einLauf(t));
  await minutenVergehen(1);
  const nach61Minuten = await neuGezaehlt(t, () => einLauf(t));
  umgebung.srv = await umgebung.srv.neustart();
  await uhrStellen();
  const nachNeustart = await neuGezaehlt(t, () => einLauf(t));

  assert.deepEqual(
    { nach59Minuten, nach60Minuten, nach61Minuten, nachNeustart },
    {
      nach59Minuten: { telnyx: 0, speicher: 0 },
      nach60Minuten: { telnyx: 1, speicher: 0 },
      nach61Minuten: { telnyx: 0, speicher: 0 },
      nachNeustart: { telnyx: 0, speicher: 0 },
    },
  );
});

test("Zwei Stunden nach dem Ende zählt nur ein angenommener Anruf, bei dem mindestens ein Telnyx-Betrag fehlt", GRENZE, async (t) => {
  const zweiStundenHer = { endeVorMinuten: 120 };
  const zweiLeitungen = (id) => ({ ...zweiStundenHer, angerufener: `cc_${id}`, elevenlabsLeitung: `el_${id}` });
  const lagen = {
    "keine Leitung gemeldet": () => anruf("call_tf_keine", zweiLeitungen("keine")),
    "eine von zwei Leitungen gemeldet": async () => {
      await anruf("call_tf_eine", zweiLeitungen("eine"));
      await telnyxMeldet("call_tf_eine", "cc_eine", "0.0421");
    },
    "beide Leitungen gemeldet": async () => {
      await anruf("call_tf_beide", zweiLeitungen("beide"));
      await telnyxMeldet("call_tf_beide", "cc_beide", "0.0421");
      await telnyxMeldet("call_tf_beide", "el_beide", "0.0012");
    },
    "Betrag 0 gemeldet": async () => {
      await anruf("call_tf_null", { ...zweiStundenHer, angerufener: "cc_null" });
      await telnyxMeldet("call_tf_null", "cc_null", "0");
    },
    "nicht angenommen": () => anruf("call_tf_nicht_angenommen", { ...zweiStundenHer, angenommen: false }),
    "läuft noch": () => anruf("call_tf_laeuft", { ...zweiStundenHer, status: "active" }),
    "seit 73 Stunden beendet": () => anruf("call_tf_alt", { endeVorMinuten: 73 * 60 }),
  };

  t.after(() => umgebung.srv.sql("DELETE FROM call WHERE id = 'call_tf_laeuft'"));
  const jeLage = {};
  for (const [lage, herstellen] of Object.entries(lagen)) {
    await herstellen();
    const { telnyx } = await neuGezaehlt(t, () => einLauf(t));
    jeLage[lage] = telnyx;
  }

  assert.deepEqual(jeLage, {
    "keine Leitung gemeldet": 1,
    "eine von zwei Leitungen gemeldet": 1,
    "beide Leitungen gemeldet": 0,
    "Betrag 0 gemeldet": 0,
    "nicht angenommen": 0,
    "läuft noch": 0,
    "seit 73 Stunden beendet": 0,
  });
});

test("Meldet Telnyx einen unbrauchbaren Betrag, zählt Hermes das sofort und eine Stunde nach dem Ende nicht noch einmal", GRENZE, async (t) => {
  await anruf("call_tf_unbrauchbar", { angerufener: "cc_unbrauchbar" });

  const beiDerMeldung = await neuGezaehlt(t, () => telnyxMeldet("call_tf_unbrauchbar", "cc_unbrauchbar", null));
  await minutenVergehen(60);
  const nachEinerStunde = await neuGezaehlt(t, () => einLauf(t));

  assert.deepEqual({ beiDerMeldung, nachEinerStunde }, { beiDerMeldung: { telnyx: 1, speicher: 0 }, nachEinerStunde: { telnyx: 0, speicher: 0 } });
});

test("Kommt der Telnyx-Betrag erst, nachdem Hermes ihn als fehlend gezählt hat, steht er am Anruf und die Summe ist vollständig", GRENZE, async (t) => {
  await anruf("call_tf_spaet", { endeVorMinuten: 60, angerufener: "cc_spaet" });
  const vorDemBetrag = await neuGezaehlt(t, () => einLauf(t));

  await telnyxMeldet("call_tf_spaet", "cc_spaet", "0.0421");

  const { rows } = await umgebung.srv.sql(GESAMT_LESEN, ["call_tf_spaet"]);
  assert.deepEqual({ vorDemBetrag, amAnruf: rows[0] }, { vorDemBetrag: { telnyx: 1, speicher: 0 }, amAnruf: { telnyx: 42_100, vollstaendig: true } });
});

test("Kann Hermes am Anruf nicht vermerken, dass der Telnyx-Betrag fehlt, zählt es einen Speicherfehler, legt den ElevenLabs-Betrag trotzdem ab und zählt Telnyx, sobald der Vermerk gelingt", GRENZE, async (t) => {
  umgebung.elevenlabs.antworte("conv_tf_gestoert", gespraech(0.12));
  await anruf("call_tf_gestoert", { endeVorMinuten: 60, gespraechId: "conv_tf_gestoert" });

  await umgebung.srv.sql(anrufUnveraenderbar("call_tf_gestoert"));
  const gestoert = await neuGezaehlt(t, () => einLauf(t));
  const elevenlabsMikroUsd = await elevenlabsKosten("call_tf_gestoert");
  await umgebung.srv.sql(ANRUF_WIEDER_AENDERBAR);
  const wiederSchreibbar = await neuGezaehlt(t, () => einLauf(t));
  const danach = await neuGezaehlt(t, () => einLauf(t));

  assert.deepEqual(
    { gestoert, elevenlabsMikroUsd, wiederSchreibbar, danach },
    {
      gestoert: { telnyx: 0, speicher: 1 },
      elevenlabsMikroUsd: 120_000,
      wiederSchreibbar: { telnyx: 1, speicher: 0 },
      danach: { telnyx: 0, speicher: 0 },
    },
  );
});

test("Kann Hermes die Telnyx-Beträge nicht lesen, zählt es einen Speicherfehler und legt den ElevenLabs-Betrag trotzdem ab", GRENZE, async (t) => {
  umgebung.elevenlabs.antworte("conv_tf_unlesbar", gespraech(0.12));
  await anruf("call_tf_unlesbar", { endeVorMinuten: 5, gespraechId: "conv_tf_unlesbar" });

  await umgebung.srv.sql("REVOKE SELECT ON anruf_telnyx_kosten FROM hermes_system_leser");
  const unlesbar = await neuGezaehlt(t, () => einLauf(t));
  await umgebung.srv.sql("GRANT SELECT ON anruf_telnyx_kosten TO hermes_system_leser");

  assert.deepEqual(
    { unlesbar, elevenlabsMikroUsd: await elevenlabsKosten("call_tf_unlesbar") },
    { unlesbar: { telnyx: 0, speicher: 1 }, elevenlabsMikroUsd: 120_000 },
  );
});

test("Antwortet ElevenLabs nicht, zählt Hermes den fehlenden Telnyx-Betrag trotzdem", GRENZE, async (t) => {
  umgebung.elevenlabs.antworte("conv_tf_haengt", gespraech(0.12));
  const antworten = umgebung.elevenlabs.halte("conv_tf_haengt");
  t.after(antworten);
  await anruf("call_tf_haengt", { endeVorMinuten: 60, gespraechId: "conv_tf_haengt" });

  let zuletztBeendet;
  const waehrendElevenLabsHaengt = await neuGezaehlt(t, async () => {
    zuletztBeendet = await beginneLauf();
    await umgebung.srv.warteBis(t, () => umgebung.elevenlabs.wartende("conv_tf_haengt") === 1, [umgebung.elevenlabs.ereignisse]);
  });
  antworten();
  await bisLaufFertig(t, zuletztBeendet);

  assert.deepEqual(waehrendElevenLabsHaengt, { telnyx: 1, speicher: 0 });
});
