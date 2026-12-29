import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { messwerte, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 120_000 };
const ANRUFE_HEUTE = "hermes.today.calls";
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

const { speicher, db } = await oeffneFassadeAufPglite();
await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active'), ($2, 'active')", [KUNDE_A, KUNDE_B]);

function stelleUhrAuf(zeitpunkt) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
}

async function legeAnrufAn({ id, kunde = KUNDE_A, richtung = "outbound", beginn, abgehoben = null, ende = null, status = ende === null ? "active" : "completed", grund = null, nummer = null, zusammenfassung = null }) {
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at, failure_reason, to_e164, summary)
     VALUES ($1, $2, $1, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [id, kunde, richtung, status, beginn, abgehoben, ende, grund, nummer, zusammenfassung],
  );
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
