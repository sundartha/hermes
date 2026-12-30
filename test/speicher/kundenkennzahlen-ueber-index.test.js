import assert from "node:assert/strict";
import { mock, test } from "node:test";
import pg from "pg";

import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { liestUeber, zugriffeDerAbfragen } from "../gemeinsam/abfrageplan.js";
import { SYSTEM_LESER } from "../gemeinsam/system-leser.js";

const ZEITGRENZE = { timeout: 180_000 };
const LAUF = "kundenkennzahlen";
const BEGINN_JE_KUNDE = "call_tenant_started_at_idx";
const ANRUFE_AUS_100_TAGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
  SELECT 'anruf-' || n, 'kunde-' || (n % 1999), 'strom-' || n, 'outbound', 'completed',
    to_char(timestamp '2027-01-13 09:00:00' - (n % 100) * interval '1 day', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"')
  FROM generate_series(1, 20000) AS n`;

const ZWANZIG_NEUE_KUNDEN_IM_JANUAR = `INSERT INTO kundenmail (tenant_id, abo_kennung, anlass, sprache, vertragsschluss_at, angelegt_at, freigegeben_at, zustellung_ab)
  SELECT 'bucht-' || n, 'sub-' || n, 'vertrag', 'de', beginn, beginn, beginn, beginn
  FROM generate_series(0, 19) AS n, (VALUES (timestamptz '2027-01-12 10:00:00Z')) AS januar(beginn)`;
const BUCHUNGEN_IM_FEBRUAR = `INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at)
  SELECT 'beleg-' || n, 'bucht-' || (n % 1999), 'voice_minute', 2, 0, '2027-02-10T10:00:00.000Z' FROM generate_series(1, 20000) AS n`;

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "", ohneStartanruf: true });

async function abfragenWaehrend(arbeit) {
  const gesendet = [];
  const { connect } = pg.Pool.prototype;
  const verbinden = mock.method(pg.Pool.prototype, "connect", async function verbinde() {
    const verbindung = await connect.call(this);
    return {
      query(text, werte) {
        gesendet.push({ text, werte });
        return verbindung.query(text, werte);
      },
      release: (fehler) => verbindung.release(fehler),
    };
  });
  await arbeit().finally(() => verbinden.mock.restore());
  return gesendet;
}

test("Bei 20.000 Anrufen findet Hermes die Anrufe der Woche und die noch offenen über den Index auf ihrem Beginn, erneute Anrufe desselben Kunden auch über Kunde und Beginn, ohne alle Anrufe zu lesen", ZEITGRENZE, async () => {
  const { halteLauftakteAn, offeneArbeitAbwarten, starteGeplantenLauf } = await import("../../src/utils/eingang.ts");
  const { jetztMs, steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
  const { db } = laufendesHermes();
  await offeneArbeitAbwarten();
  await halteLauftakteAn();
  await db.exec("RESET ROLE");
  await db.query("INSERT INTO tenant (id, status) SELECT 'kunde-' || n, 'active' FROM generate_series(0, 1998) AS n");
  await db.query(ANRUFE_AUS_100_TAGEN);
  await db.query("ANALYZE call");
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse("2027-01-20T10:00:00.000Z") - jetztMs() });

  const gesendet = await abfragenWaehrend(() => starteGeplantenLauf(LAUF));

  const anrufabfragen = gesendet.filter(({ text }) => /\bcall\b/.test(text));
  const zugriffe = await db.transaction(async (transaktion) => {
    await transaktion.query(`SET LOCAL ROLE ${SYSTEM_LESER}`);
    return zugriffeDerAbfragen(transaktion, anrufabfragen, "call");
  });
  const ohneErneuteAnrufe = zugriffe.filter(({ index }) => index !== BEGINN_JE_KUNDE);
  liestUeber(ohneErneuteAnrufe, "call_started_at_idx", "Anrufe der Woche und offene Anrufe");
});

test("Bei 20.000 Buchungen sucht Hermes die Gesprächsminuten nur bei den Kunden der Startmonate, ohne alle Buchungen zu lesen", ZEITGRENZE, async () => {
  const { halteLauftakteAn, offeneArbeitAbwarten, starteGeplantenLauf } = await import("../../src/utils/eingang.ts");
  const { jetztMs, steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
  const { db } = laufendesHermes();
  await offeneArbeitAbwarten();
  await halteLauftakteAn();
  await db.exec("RESET ROLE");
  await db.query("INSERT INTO tenant (id, status) SELECT 'bucht-' || n, 'active' FROM generate_series(0, 1998) AS n");
  await db.query(ZWANZIG_NEUE_KUNDEN_IM_JANUAR);
  await db.query(BUCHUNGEN_IM_FEBRUAR);
  await db.exec("ANALYZE usage_event; ANALYZE kundenmail; ANALYZE tenant");
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse("2027-03-03T10:00:00.000Z") - jetztMs() });

  const gesendet = await abfragenWaehrend(() => starteGeplantenLauf(LAUF));

  const buchungsabfragen = gesendet.filter(({ text }) => /\busage_event\b/.test(text));
  const zugriffe = await db.transaction(async (transaktion) => {
    await transaktion.query(`SET LOCAL ROLE ${SYSTEM_LESER}`);
    return zugriffeDerAbfragen(transaktion, buchungsabfragen, "usage_event");
  });
  assert.ok(zugriffe.length > 0, "Der Lauf hat keine Buchungen gelesen, der Anteil der Kunden, die noch telefonieren, fehlt");
  assert.deepEqual(zugriffe.filter(({ index }) => index === null), [], "Zugriffe, die alle Buchungen lesen");
});
