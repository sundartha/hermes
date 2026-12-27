import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { fuegeBestandszeileEin } from "../gemeinsam/pglite-bestand.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, seedState, seedWithTelnyxNumber } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { neueAnrufNummer } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const NS_JE_MS = 1_000_000;
const MS_JE_S = 1000;
const RUNDUNG_S = 0.001;
const GEWAEHLT_VOR_S = 100;
const ANGENOMMEN_VOR_S = 90;
const WARTEZEIT_S = GEWAEHLT_VOR_S - ANGENOMMEN_VOR_S;
const EIGENE_NUMMER = "+4915255555555";
const BEENDET = "hermes.call.ended";
const DAUER = "hermes.call.duration";
const ANNAHMEZEIT = "hermes.call.answer_time";
const TRANSKRIPT_SQL = "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, 'caller', $3, $4)";
const ENDE_GLEICH_ANNAHME_FUNKTION_SQL = `CREATE FUNCTION ende_gleich_annahme() RETURNS trigger AS $$ BEGIN
  IF NEW.ended_at IS NOT NULL THEN NEW.ended_at := NEW.answered_at; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql`;
const ENDE_GLEICH_ANNAHME_TRIGGER_SQL =
  "CREATE TRIGGER ende_gleich_annahme BEFORE UPDATE ON call FOR EACH ROW WHEN (NEW.id = 'mess_null') EXECUTE FUNCTION ende_gleich_annahme()";

const umgebung = {};
let nummer = 0;

before(async () => {
  umgebung.empfaenger = await startEmpfaenger();
  const bestand = seedState(seedWithTelnyxNumber());
  umgebung.srv = await starteHermesAufPglite({
    seed: { ...bestand, settings: { ...bestand.settings, allowSummaries: false } },
    env: {
      ALLOWED_COUNTRY_CODES: "+49",
      FAKE_ORIGINATE: "true",
      ELEVENLABS_OUTBOUND_ENABLED: "false",
      PRECALL_BRIEFING_ENABLED: "false",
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

const metrikenIn = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const punkteVon = (metrik) => (metrik.sum ?? metrik.histogram ?? metrik.gauge).dataPoints;
const merkmaleVon = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));
const gemessenUmMs = (export_) => Math.max(...metrikenIn(export_).flatMap(punkteVon).map((p) => Number(p.timeUnixNano) / NS_JE_MS));

async function exportAbJetzt(t) {
  const { srv, empfaenger } = umgebung;
  const jetztMs = Date.parse(isoVor(0));
  return srv.warteBis(t, () => empfaenger.exporte.find((e) => gemessenUmMs(e) > jetztMs), [empfaenger.ereignisse]);
}

function reihen(export_, name) {
  const punkte = metrikenIn(export_).filter((m) => m.name === name).flatMap(punkteVon);
  return punkte.map((p) => ({ merkmale: merkmaleVon(p), anzahl: Number(p.count ?? p.asInt ?? p.asDouble), summe: p.sum }));
}

function zuwachs(vorher, nachher, name) {
  const alt = new Map(reihen(vorher, name).map((r) => [JSON.stringify(r.merkmale), r]));
  return reihen(nachher, name)
    .map(({ merkmale, anzahl, summe }) => {
      const davor = alt.get(JSON.stringify(merkmale)) ?? { anzahl: 0, summe: 0 };
      return { merkmale, anzahl: anzahl - davor.anzahl, summe: summe - davor.summe };
    })
    .filter(({ anzahl }) => anzahl !== 0);
}

const anzahlen = (reihe) => reihe.map(({ merkmale, anzahl }) => ({ ...merkmale, anzahl }));

async function legeAnrufAn(id, felder) {
  const gegenstelle = neueAnrufNummer((nummer += 1));
  const eingehend = felder.direction === "inbound";
  const jetztMs = Date.parse(isoVor(0));
  const werte = {
    id,
    tenantId: BOOTSTRAP_TENANT_ID,
    twilioSid: `CA${id}`,
    streamToken: `token-${id}`,
    from: eingehend ? gegenstelle : EIGENE_NUMMER,
    to: eingehend ? EIGENE_NUMMER : gegenstelle,
    status: "active",
    startedAt: isoVor(GEWAEHLT_VOR_S, jetztMs),
    answeredAt: isoVor(ANGENOMMEN_VOR_S, jetztMs),
    maxDurationS: 600,
    ...felder,
  };
  await fuegeBestandszeileEin({ query: umgebung.srv.sql }, "calls", { werte, pfad: id });
  return gegenstelle;
}

async function meldeEnde(id, meldung) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `CA${id}`, ...meldung }),
  });
  assert.equal(antwort.status, HTTP_OK);
  await umgebung.srv.hintergrund.abwarten();
}

async function messeAnruf(t, id, { felder, meldungen = [{ CallStatus: "completed" }] }) {
  const vorher = await exportAbJetzt(t);
  await legeAnrufAn(id, felder);
  for (const meldung of meldungen) await meldeEnde(id, meldung);
  const nachher = await exportAbJetzt(t);
  const [anruf] = (await umgebung.srv.sql("SELECT answered_at, ended_at FROM call WHERE id = $1", [id])).rows;
  return {
    beendet: anzahlen(zuwachs(vorher, nachher, BEENDET)),
    dauer: zuwachs(vorher, nachher, DAUER),
    annahmezeit: zuwachs(vorher, nachher, ANNAHMEZEIT),
    gespraechS: (Date.parse(anruf.ended_at) - Date.parse(anruf.answered_at)) / MS_JE_S,
  };
}

function pruefeEinenWert(reihe, direction, sekunden) {
  assert.deepEqual(anzahlen(reihe), [{ direction, anzahl: 1 }]);
  assert.ok(Math.abs(reihe[0].summe - sekunden) < RUNDUNG_S, `gemessen ${reihe[0].summe} s, erwartet ${sekunden} s`);
}

for (const [direction, art] of [["outbound", "ausgehender"], ["inbound", "eingehender"]]) {
  test(`Ein angenommener ${art} Anruf zählt beim Ende einmal als completed, mit Gesprächsdauer und Zeit bis zur Annahme`, GRENZE, async (t) => {
    const gemessen = await messeAnruf(t, `mess_${direction}`, { felder: { direction } });
    assert.deepEqual(gemessen.beendet, [{ direction, ergebnis: "completed", grund: "keiner", anzahl: 1 }]);
    assert.ok(gemessen.gespraechS >= ANGENOMMEN_VOR_S, "das Gespräch endet erst mit der Meldung");
    pruefeEinenWert(gemessen.dauer, direction, gemessen.gespraechS);
    pruefeEinenWert(gemessen.annahmezeit, direction, WARTEZEIT_S);
  });
}

test("Dauer und Annahmezeit gehen in Sekunden an die Auswertung", GRENZE, async (t) => {
  await messeAnruf(t, "mess_einheit", { felder: { direction: "outbound" } });
  const metriken = metrikenIn(await exportAbJetzt(t));
  for (const name of [DAUER, ANNAHMEZEIT]) assert.equal(metriken.find((m) => m.name === name).unit, "s", name);
});

test("Ein nie angenommener Anruf zählt nur als beendet (failed, no-answer), ohne Dauer und Annahmezeit", GRENZE, async (t) => {
  const gemessen = await messeAnruf(t, "mess_niemand", {
    felder: { direction: "outbound", answeredAt: null },
    meldungen: [{ CallStatus: "no-answer" }],
  });
  assert.deepEqual(gemessen.beendet, [{ direction: "outbound", ergebnis: "failed", grund: "no-answer", anzahl: 1 }]);
  assert.deepEqual(gemessen.dauer, []);
  assert.deepEqual(gemessen.annahmezeit, []);
});

test("Meldet Telnyx das Ende zweimal, zählt der Anruf einmal", GRENZE, async (t) => {
  const ende = { CallStatus: "completed" };
  const gemessen = await messeAnruf(t, "mess_zweimal", { felder: { direction: "outbound" }, meldungen: [ende, ende] });
  assert.deepEqual(gemessen.beendet, [{ direction: "outbound", ergebnis: "completed", grund: "keiner", anzahl: 1 }]);
  pruefeEinenWert(gemessen.dauer, "outbound", gemessen.gespraechS);
  pruefeEinenWert(gemessen.annahmezeit, "outbound", WARTEZEIT_S);
});

test("Liegt die Annahme nach dem Ende, zählt der Anruf als beendet, ohne Dauer", GRENZE, async (t) => {
  const gemessen = await messeAnruf(t, "mess_annahme_spaet", { felder: { direction: "outbound", answeredAt: isoVor(-60) } });
  assert.equal(gemessen.beendet[0]?.anzahl, 1);
  assert.deepEqual(gemessen.dauer, []);
});

test("Liegt die Annahme vor dem Start, zählt der Anruf als beendet, ohne Annahmezeit", GRENZE, async (t) => {
  const gemessen = await messeAnruf(t, "mess_annahme_frueh", { felder: { direction: "outbound", startedAt: isoVor(80) } });
  assert.equal(gemessen.beendet[0]?.anzahl, 1);
  assert.deepEqual(gemessen.annahmezeit, []);
});

test("Eine Dauer und eine Annahmezeit von 0 Sekunden werden als 0 gemessen, nicht weggelassen", GRENZE, async (t) => {
  await umgebung.srv.sql(ENDE_GLEICH_ANNAHME_FUNKTION_SQL);
  await umgebung.srv.sql(ENDE_GLEICH_ANNAHME_TRIGGER_SQL);
  const zugleich = isoVor(ANGENOMMEN_VOR_S);
  const gemessen = await messeAnruf(t, "mess_null", { felder: { direction: "outbound", startedAt: zugleich, answeredAt: zugleich } });
  pruefeEinenWert(gemessen.dauer, "outbound", 0);
  pruefeEinenWert(gemessen.annahmezeit, "outbound", 0);
});

test("Unbekannte Gründe zählen als sonstig oder failed, und kein Messwert enthält Nummer, Kennung oder Gesprächstext", GRENZE, async (t) => {
  const { srv, empfaenger } = umgebung;
  const vorher = await exportAbJetzt(t);
  const ziel = await legeAnrufAn("mess_freitext", {
    direction: "outbound",
    answeredAt: null,
    goal: "Zahnarzttermin verschieben",
    failureReason: `Teilnehmer ${EIGENE_NUMMER} nicht erreichbar`,
  });
  const anrufer = await legeAnrufAn("mess_sip", { direction: "inbound", answeredAt: null });
  const gespraech = await legeAnrufAn("mess_gespraech", { direction: "inbound" });
  await srv.sql(TRANSKRIPT_SQL, ["mess_gespraech", BOOTSTRAP_TENANT_ID, "Meine Diagnose ist geheim", isoVor(ANGENOMMEN_VOR_S)]);
  await meldeEnde("mess_freitext", { CallStatus: "busy" });
  await meldeEnde("mess_sip", { CallStatus: "failed", SipHangupCause: "sip-999", HangupCause: "xyz" });
  await meldeEnde("mess_gespraech", { CallStatus: "completed" });
  const nachher = await exportAbJetzt(t);
  const gruende = zuwachs(vorher, nachher, BEENDET).map(({ merkmale, anzahl }) => `${merkmale.direction} ${merkmale.ergebnis} ${merkmale.grund} ${anzahl}`);
  assert.deepEqual(gruende.sort(), ["inbound completed keiner 1", "inbound failed failed 1", "outbound failed sonstig 1"]);
  const exportiert = JSON.stringify(empfaenger.exporte);
  const vertraulich = [ziel, anrufer, gespraech, EIGENE_NUMMER].map((e164) => e164.slice(1));
  for (const verboten of [...vertraulich, "mess_", BOOTSTRAP_TENANT_ID, "sip-999", "nicht erreichbar", "Zahnarzttermin", "Diagnose"])
    assert.ok(!exportiert.includes(verboten), `Ein Messwert enthält ${verboten}`);
});
