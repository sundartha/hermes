import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { messwerte, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 120_000 };
const ANRUFE_HEUTE = "hermes.today.calls";
const GESPRAECHSDAUER_HEUTE = "hermes.today.talk_time";
const RUECKFRAGEN_HEUTE = "hermes.today.consults";
const KOSTEN_HEUTE = "hermes.today.cost_usd";
const LANGES_INTERVALL_MS = 60_000;
const KUNDE_A = "kunde-a";
const KUNDE_B = "kunde-b";
const RICHTUNGEN = ["inbound", "outbound"];
const ERGEBNISSE = [
  "angenommen",
  "laufend",
  "no-answer",
  "busy",
  "canceled",
  "failed",
  "not-placed",
  "unreachable",
  "result-unknown",
  "at-capacity",
  "sonstige",
];
const ALLE_REIHEN_NULL = Object.fromEntries(RICHTUNGEN.flatMap((richtung) => ERGEBNISSE.map((ergebnis) => [`${richtung} ${ergebnis}`, 0])));

const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active'), ($2, 'active')", [KUNDE_A, KUNDE_B]);

function stelleUhrAuf(zeitpunkt) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
}

const ANRUF_OHNE_BESONDERHEIT = {
  kunde: KUNDE_A,
  richtung: "outbound",
  abgehoben: null,
  ende: null,
  grund: null,
  nummer: null,
  zusammenfassung: null,
  rueckfragen: null,
};

async function legeAnrufAn(angaben) {
  const { id, kunde, richtung, beginn, abgehoben, ende, grund, nummer, zusammenfassung, rueckfragen, status = ende === null ? "active" : "completed" } = { ...ANRUF_OHNE_BESONDERHEIT, ...angaben };
  const consults = rueckfragen && JSON.stringify(rueckfragen.map((question) => ({ question })));
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at, failure_reason, to_e164, summary, consults)
     VALUES ($1, $2, $1, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
    [id, kunde, richtung, status, beginn, abgehoben, ende, grund, nummer, zusammenfassung, consults],
  );
}

async function legeKostenAn({ id, kunde, elevenlabs, telnyx, ki, suche }) {
  await db.query("INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd) VALUES ($1, $2, $3)", [id, kunde, elevenlabs]);
  for (const [stelle, mikroUsd] of telnyx.entries()) {
    await db.query("INSERT INTO anruf_telnyx_kosten (call_id, bein, tenant_id, kosten_mikro_usd) VALUES ($1, $2, $3, $4)", [id, `leitung-${stelle}`, kunde, mikroUsd]);
  }
  for (const [stelle, mikroUsd] of ki.entries()) {
    await db.query(
      `INSERT INTO anruf_ki_kosten (id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, kosten_mikro_usd)
       VALUES ($1, $2, $3, 'zusammenfassung', 'modell', 1000, 0, 0, 500, $4)`,
      [`${id}-ki-${stelle}`, kunde, id, mikroUsd],
    );
  }
  await db.query("INSERT INTO anruf_suche_kosten (id, tenant_id, call_id, kosten_mikro_usd) VALUES ($1, $2, $3, $4)", [`${id}-suche`, kunde, id, suche]);
}

async function starteServerMessung(t) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    token: TOKEN,
    intervallMs: LANGES_INTERVALL_MS,
    tagessummen: speicher.tagessummen,
  });
  t.after(async () => {
    await telemetrie.stoppe();
    await empfaenger.stop();
  });
  return async () => {
    await telemetrie.spuele();
    return empfaenger.exporte.at(-1);
  };
}

const merkmale = (punkt) => Object.fromEntries(punkt.attributes.map(({ key, value }) => [key, value.stringValue]));

function anrufeHeute(export_) {
  const punkte = messwerte(export_)[ANRUFE_HEUTE]?.punkte ?? [];
  return Object.fromEntries(
    punkte.map((punkt) => {
      const { direction, ergebnis } = merkmale(punkt);
      return [`${direction} ${ergebnis}`, Number(punkt.asDouble ?? punkt.asInt)];
    }),
  );
}

function jeRichtung(export_, name) {
  const punkte = messwerte(export_)[name]?.punkte ?? [];
  return Object.fromEntries(punkte.map((punkt) => [merkmale(punkt).direction, Number(punkt.asDouble ?? punkt.asInt)]));
}

const rueckfragenHeute = (export_) => messwerte(export_)[RUECKFRAGEN_HEUTE]?.punkte.map((punkt) => Number(punkt.asDouble ?? punkt.asInt));

const gezaehlt = (export_) => Object.fromEntries(Object.entries(anrufeHeute(export_)).filter(([, anzahl]) => anzahl !== 0));

test("Wird ein ausgehender Anruf abgehoben und beendet, steht er im nächsten Export als angenommen", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-01T10:00:00.000Z");
  const naechsterExport = await starteServerMessung(t);
  const { id } = speicher.createCall({ direction: "outbound", from: "+4930555000441", to: "+4915112340041", goal: "Termin", tenantId: KUNDE_A, provider: "telnyx" });
  await speicher.persistCall(id);
  assert.deepEqual(gezaehlt(await naechsterExport()), { "outbound laufend": 1 }, "vor dem Ende");

  await speicher.markAnswered(id);
  await speicher.endCallRecord(id);

  assert.deepEqual(gezaehlt(await naechsterExport()), { "outbound angenommen": 1 }, "nach dem Ende");
});

test("Jeder Anruf des Tages steht unter seiner Richtung und seinem eigenen Grund", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-02T12:00:00.000Z");
  const beginn = "2027-03-02T09:00:00.000Z";
  const ende = "2027-03-02T09:05:00.000Z";
  await legeAnrufAn({ id: "nicht-gewaehlt", beginn, ende, grund: "not-placed:start-401" });
  await legeAnrufAn({ id: "nicht-erreichbar", beginn, ende, grund: "unreachable:invite-404" });
  await legeAnrufAn({ id: "ausgelastet", beginn, ende, grund: "at-capacity:queue-timeout" });
  await legeAnrufAn({ id: "vom-kunden-abgebrochen", beginn, ende, status: "cancelled" });
  await legeAnrufAn({ id: "eingehend", richtung: "inbound", beginn, abgehoben: "2027-03-02T09:01:00.000Z", ende });
  const naechsterExport = await starteServerMessung(t);

  assert.deepEqual(gezaehlt(await naechsterExport()), {
    "outbound not-placed": 1,
    "outbound unreachable": 1,
    "outbound at-capacity": 1,
    "outbound canceled": 1,
    "inbound angenommen": 1,
  });
});

test("Haben zwei Kunden je einen angenommenen Anruf, zeigt jeder von zwei Servern 2 angenommene Anrufe", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-03T12:00:00.000Z");
  const zeiten = { beginn: "2027-03-03T09:00:00.000Z", abgehoben: "2027-03-03T09:01:00.000Z", ende: "2027-03-03T09:05:00.000Z" };
  await legeAnrufAn({ id: "anruf-kunde-a", kunde: KUNDE_A, ...zeiten });
  await legeAnrufAn({ id: "anruf-kunde-b", kunde: KUNDE_B, ...zeiten });
  const exportVonServer1 = await starteServerMessung(t);
  const exportVonServer2 = await starteServerMessung(t);

  assert.deepEqual(gezaehlt(await exportVonServer1()), { "outbound angenommen": 2 }, "Server 1");
  assert.deepEqual(gezaehlt(await exportVonServer2()), { "outbound angenommen": 2 }, "Server 2");
});

test("Um Mitternacht (UTC) beginnen alle Anrufzahlen des Tages bei null", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-04T23:59:30.000Z");
  await legeAnrufAn({ id: "kurz-vor-mitternacht", beginn: "2027-03-04T23:59:00.000Z", abgehoben: "2027-03-04T23:59:10.000Z", ende: "2027-03-04T23:59:20.000Z" });
  const naechsterExport = await starteServerMessung(t);
  assert.deepEqual(gezaehlt(await naechsterExport()), { "outbound angenommen": 1 }, "um 23:59:30 Uhr");

  stelleUhrAuf("2027-03-05T00:01:00.000Z");

  assert.deepEqual(anrufeHeute(await naechsterExport()), ALLE_REIHEN_NULL, "um 00:01 Uhr");
});

test("Der Tag beginnt um 00:00 UTC, auch wenn die Datenbank auf Berliner Zeit steht", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-06T12:00:00.000Z");
  await db.exec("SET TIME ZONE 'Europe/Berlin'");
  t.after(() => db.exec("RESET TIME ZONE"));
  await legeAnrufAn({ id: "letzter-von-gestern", richtung: "inbound", beginn: "2027-03-05T23:59:59.999Z", abgehoben: "2027-03-06T00:00:05.000Z", ende: "2027-03-06T00:01:00.000Z" });
  await legeAnrufAn({ id: "erster-von-heute", beginn: "2027-03-06T00:00:00.000Z", abgehoben: "2027-03-06T00:00:05.000Z", ende: "2027-03-06T00:01:00.000Z" });
  const naechsterExport = await starteServerMessung(t);

  assert.deepEqual(gezaehlt(await naechsterExport()), { "outbound angenommen": 1 });
});

test("Werden die Anrufe eines Kunden gelöscht, fällt die Zahl im nächsten Export auf 0", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-07T12:00:00.000Z");
  await legeAnrufAn({ id: "wird-geloescht", beginn: "2027-03-07T09:00:00.000Z", abgehoben: "2027-03-07T09:01:00.000Z", ende: "2027-03-07T09:05:00.000Z" });
  const naechsterExport = await starteServerMessung(t);
  assert.equal(anrufeHeute(await naechsterExport())["outbound angenommen"], 1, "vor dem Löschen");

  await db.query("DELETE FROM call WHERE id = 'wird-geloescht'");

  assert.equal(anrufeHeute(await naechsterExport())["outbound angenommen"], 0, "nach dem Löschen");
});

test("Der Export nennt weder Kunde noch Anruf, Nummer, Zusammenfassung oder unbekannten Grund", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-08T12:00:00.000Z");
  await legeAnrufAn({
    id: "geheimer-anruf",
    beginn: "2027-03-08T09:00:00.000Z",
    ende: "2027-03-08T09:05:00.000Z",
    grund: "xyz",
    nummer: "+4915100000001",
    zusammenfassung: "Guten Tag, hier ist Hermes.",
  });
  const naechsterExport = await starteServerMessung(t);

  const export_ = await naechsterExport();

  assert.deepEqual(gezaehlt(export_), { "outbound sonstige": 1 });
  assert.deepEqual(Object.keys(anrufeHeute(export_)).toSorted(), Object.keys(ALLE_REIHEN_NULL).toSorted(), "nur Reihen aus der festen Menge");
  const namen = messwerte(export_)[ANRUFE_HEUTE].punkte.flatMap((punkt) => Object.keys(merkmale(punkt)));
  assert.deepEqual([...new Set(namen)].toSorted(), ["direction", "ergebnis"], "Merkmale");
  const text = JSON.stringify(export_);
  const gefunden = [KUNDE_A, "geheimer-anruf", "4915100000001", "Guten Tag", "xyz"].filter((geheim) => text.includes(geheim));
  assert.deepEqual(gefunden, [], "Kundendaten im Export");
});

test("Ein ausgehendes Gespräch von 10:00:00 bis 10:02:30 Uhr steht mit 150 Sekunden Gesprächsdauer im nächsten Export, eingehend bleibt es bei 0", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-09T12:00:00.000Z");
  await legeAnrufAn({ id: "150-sekunden", beginn: "2027-03-09T09:59:50.000Z", abgehoben: "2027-03-09T10:00:00.000Z", ende: "2027-03-09T10:02:30.000Z" });
  const naechsterExport = await starteServerMessung(t);

  assert.deepEqual(jeRichtung(await naechsterExport(), GESPRAECHSDAUER_HEUTE), { inbound: 0, outbound: 150 }, "Sekunden je Richtung");
});

test("Die Gesprächsdauer des Tages zählt die beendeten Gespräche aller Kunden, aber weder laufende noch nicht angenommene Anrufe", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-10T12:00:00.000Z");
  const beginn = "2027-03-10T10:00:00.000Z";
  await legeAnrufAn({ id: "60-sekunden", kunde: KUNDE_A, beginn, abgehoben: "2027-03-10T10:00:10.000Z", ende: "2027-03-10T10:01:10.000Z" });
  await legeAnrufAn({ id: "45-sekunden", kunde: KUNDE_B, beginn, abgehoben: "2027-03-10T10:00:10.000Z", ende: "2027-03-10T10:00:55.000Z" });
  await legeAnrufAn({ id: "eingehend-20-sekunden", richtung: "inbound", beginn, abgehoben: beginn, ende: "2027-03-10T10:00:20.000Z" });
  await legeAnrufAn({ id: "laeuft-noch", beginn, abgehoben: "2027-03-10T10:00:10.000Z" });
  await legeAnrufAn({ id: "ohne-antwort", beginn, ende: "2027-03-10T10:00:30.000Z", grund: "no-answer" });
  const naechsterExport = await starteServerMessung(t);

  assert.deepEqual(jeRichtung(await naechsterExport(), GESPRAECHSDAUER_HEUTE), { inbound: 20, outbound: 105 }, "Sekunden je Richtung");
});

test("Ein Anruf mit unlesbarem Zeitstempel zählt mit 0 Sekunden, und die übrigen Tageszahlen kommen trotzdem an", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-11T12:00:00.000Z");
  const beginn = "2027-03-11T10:00:00.000Z";
  await legeAnrufAn({ id: "abheben-unlesbar", beginn, abgehoben: "unlesbar", ende: "2027-03-11T10:05:00.000Z" });
  await legeAnrufAn({ id: "ende-unlesbar", beginn, abgehoben: "2027-03-11T10:00:10.000Z", ende: "unlesbar" });
  await legeAnrufAn({ id: "lesbar", beginn, abgehoben: "2027-03-11T10:00:10.000Z", ende: "2027-03-11T10:01:10.000Z" });
  const naechsterExport = await starteServerMessung(t);

  const export_ = await naechsterExport();

  assert.deepEqual(jeRichtung(export_, GESPRAECHSDAUER_HEUTE), { inbound: 0, outbound: 60 }, "Sekunden je Richtung");
  assert.deepEqual(gezaehlt(export_), { "outbound angenommen": 3 }, "Anrufe");
});

test("Liegt das gespeicherte Ende eines Anrufs vor dem Abheben, zählt er mit 0 Sekunden und verkürzt die Gesprächsdauer der anderen nicht", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-18T12:00:00.000Z");
  const beginn = "2027-03-18T10:00:00.000Z";
  await legeAnrufAn({ id: "ende-vor-abheben", beginn, abgehoben: "2027-03-18T10:00:30.000Z", ende: "2027-03-18T10:00:10.000Z" });
  await legeAnrufAn({ id: "eine-minute", beginn, abgehoben: "2027-03-18T10:00:10.000Z", ende: "2027-03-18T10:01:10.000Z" });
  const naechsterExport = await starteServerMessung(t);

  assert.deepEqual(jeRichtung(await naechsterExport(), GESPRAECHSDAUER_HEUTE), { inbound: 0, outbound: 60 }, "Sekunden je Richtung");
});

test("Drei Rückfragen in einem Anruf und eine bei einem anderen Kunden ergeben 4 Rückfragen des Tages", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-12T12:00:00.000Z");
  const beginn = "2027-03-12T10:00:00.000Z";
  await legeAnrufAn({ id: "drei-rueckfragen", kunde: KUNDE_A, beginn, rueckfragen: ["Welcher Tag?", "Welche Uhrzeit?", "Wie viele Personen?"] });
  await legeAnrufAn({ id: "eine-rueckfrage", kunde: KUNDE_B, richtung: "inbound", beginn, rueckfragen: ["Welcher Name?"] });
  await legeAnrufAn({ id: "ohne-rueckfrage", beginn });
  const naechsterExport = await starteServerMessung(t);

  assert.deepEqual(rueckfragenHeute(await naechsterExport()), [4]);
});

test("Kosten zwei ausgehende Anrufe verschiedener Kunden 0,40 und 0,15 USD aus ElevenLabs, Telnyx, KI und Suche, stehen 0,55 USD im nächsten Export", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-13T12:00:00.000Z");
  const beginn = "2027-03-13T10:00:00.000Z";
  await legeAnrufAn({ id: "40-cent", kunde: KUNDE_A, beginn });
  await legeKostenAn({ id: "40-cent", kunde: KUNDE_A, elevenlabs: 200_000, telnyx: [90_000, 10_000], ki: [40_000, 10_000], suche: 50_000 });
  await legeAnrufAn({ id: "15-cent", kunde: KUNDE_B, beginn });
  await legeKostenAn({ id: "15-cent", kunde: KUNDE_B, elevenlabs: 100_000, telnyx: [30_000], ki: [15_000], suche: 5_000 });
  const naechsterExport = await starteServerMessung(t);

  assert.deepEqual(jeRichtung(await naechsterExport(), KOSTEN_HEUTE), { inbound: 0, outbound: 0.55 }, "USD je Richtung");
});

test("Ein Anruf mit mehreren Kostenbelegen zählt mit Anzahl, Dauer und Rückfragen nur einmal", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-14T12:00:00.000Z");
  await legeAnrufAn({
    id: "sechs-belege",
    beginn: "2027-03-14T10:00:00.000Z",
    abgehoben: "2027-03-14T10:00:00.000Z",
    ende: "2027-03-14T10:01:00.000Z",
    rueckfragen: ["Welcher Tag?", "Welche Uhrzeit?"],
  });
  await legeKostenAn({ id: "sechs-belege", kunde: KUNDE_A, elevenlabs: 100_000, telnyx: [20_000, 10_000], ki: [5_000, 5_000], suche: 10_000 });
  const naechsterExport = await starteServerMessung(t);

  const export_ = await naechsterExport();

  assert.deepEqual(gezaehlt(export_), { "outbound angenommen": 1 }, "Anrufe");
  assert.deepEqual(jeRichtung(export_, GESPRAECHSDAUER_HEUTE), { inbound: 0, outbound: 60 }, "Sekunden je Richtung");
  assert.deepEqual(rueckfragenHeute(export_), [2], "Rückfragen");
});

test("Um Mitternacht (UTC) beginnen Gesprächsdauer, Rückfragen und Kosten des Tages bei null", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-15T23:59:30.000Z");
  await legeAnrufAn({
    id: "gespraech-vor-mitternacht",
    beginn: "2027-03-15T23:58:00.000Z",
    abgehoben: "2027-03-15T23:58:00.000Z",
    ende: "2027-03-15T23:59:00.000Z",
    rueckfragen: ["Welcher Tag?"],
  });
  await legeKostenAn({ id: "gespraech-vor-mitternacht", kunde: KUNDE_A, elevenlabs: 100_000, telnyx: [100_000], ki: [30_000], suche: 20_000 });
  const naechsterExport = await starteServerMessung(t);
  const tageswerte = (export_) => ({
    sekunden: jeRichtung(export_, GESPRAECHSDAUER_HEUTE),
    rueckfragen: rueckfragenHeute(export_),
    usd: jeRichtung(export_, KOSTEN_HEUTE),
  });
  assert.deepEqual(
    tageswerte(await naechsterExport()),
    { sekunden: { inbound: 0, outbound: 60 }, rueckfragen: [1], usd: { inbound: 0, outbound: 0.25 } },
    "um 23:59:30 Uhr",
  );

  stelleUhrAuf("2027-03-16T00:01:00.000Z");

  assert.deepEqual(
    tageswerte(await naechsterExport()),
    { sekunden: { inbound: 0, outbound: 0 }, rueckfragen: [0], usd: { inbound: 0, outbound: 0 } },
    "um 00:01 Uhr",
  );
});

test("Gesprächsdauer und Kosten nennen im Export nur die Richtung, Rückfragen gar kein Merkmal, und der Text einer Rückfrage bleibt in der Datenbank", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-03-17T12:00:00.000Z");
  await legeAnrufAn({ id: "vertrauliche-rueckfrage", beginn: "2027-03-17T10:00:00.000Z", rueckfragen: ["Ist Frau Beispiel krank?"] });
  const naechsterExport = await starteServerMessung(t);

  const export_ = await naechsterExport();

  const merkmalnamen = (name) => messwerte(export_)[name]?.punkte.map((punkt) => Object.keys(merkmale(punkt)));
  assert.deepEqual(
    { dauer: merkmalnamen(GESPRAECHSDAUER_HEUTE), rueckfragen: merkmalnamen(RUECKFRAGEN_HEUTE), kosten: merkmalnamen(KOSTEN_HEUTE) },
    { dauer: [["direction"], ["direction"]], rueckfragen: [[]], kosten: [["direction"], ["direction"]] },
    "Merkmale je Messwert",
  );
  assert.equal(JSON.stringify(export_).includes("Frau Beispiel"), false, "Text der Rückfrage im Export");
});

test("Ohne eingerichtete Telemetrie liest Hermes die Tageszahlen nicht aus der Datenbank", async () => {
  let gelesen = false;
  const telemetrie = await starteTelemetrie({
    tagessummen: async () => {
      gelesen = true;
      return [];
    },
  });

  await telemetrie.spuele();

  assert.deepEqual({ aktiv: telemetrie.aktiv, gelesen }, { aktiv: false, gelesen: false });
});
