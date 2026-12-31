import assert from "node:assert/strict";
import { test } from "node:test";

import { reportSystematicOutage, runOutageRecoverySweep } from "../../src/anrufe/eingang.ts";
import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { makePgStore, neueHermesDatenbank } from "../pg-helpers.js";
import { knoten, liestUeber, mitschreibenderRunner, zugriffeDerAbfragen } from "./abfrageplan.js";
import { markeSaeen } from "./ausfall-speicher.js";
import {
  indizesSindAngelegt,
  keineGleichwertigenIndizes,
  kundenIndizes,
  migrationEinmalEingetragen,
} from "./kunden-indizes.js";
import { EINGANG_URL, fangeVorfaelle } from "./vorfall-fang.js";

const ZEITGRENZE_MS = 180_000;
const KUNDE = "k-viele-anrufe";
const ANRUFE_KUNDE = 10_000;
const ANRUFE_LETZTE_STUNDE = 5;
const AKTIVE_ANRUFE = 3;
const ANDERE_KUNDEN = 19;
const ANRUFE_ANDERE = 1_000;
const NEUESTE_ANZAHL = 20;
const STUNDE_MS = 3_600_000;
const HOECHSTENS_GELESEN = 100;
const JETZT = "2026-12-22T12:00:00.000Z";

const KUNDEN_SAEEN = [
  `INSERT INTO tenant (id, status) VALUES ('${KUNDE}', 'active')`,
  `INSERT INTO tenant (id, status) SELECT 'k-anderer-' || n, 'active' FROM generate_series(1, ${ANDERE_KUNDEN}) AS n`,
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     SELECT 'kv-' || n, '${KUNDE}', 'kv-strom-' || n, 'outbound',
       CASE WHEN n <= ${AKTIVE_ANRUFE} THEN 'active' ELSE 'completed' END,
       to_char(($1::timestamptz - CASE WHEN n <= ${ANRUFE_LETZTE_STUNDE} THEN make_interval(mins => n) ELSE make_interval(hours => 3, secs => n) END)
         AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
     FROM generate_series(1, ${ANRUFE_KUNDE}) AS n`,
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     SELECT 'ka-' || k || '-' || n, 'k-anderer-' || k, 'ka-strom-' || k || '-' || n,
       CASE WHEN n % 2 = 0 THEN 'outbound' ELSE 'inbound' END, 'completed',
       to_char(($1::timestamptz - make_interval(mins => n)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
     FROM generate_series(1, ${ANDERE_KUNDEN}) AS k, generate_series(1, ${ANRUFE_ANDERE}) AS n`,
  `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at)
     SELECT id, tenant_id, 'agent', 'Guten Tag', started_at FROM call WHERE id LIKE 'k%'`,
  "ANALYZE",
];

const ANRUFENDE_INDEX_SQL = `SELECT x.indrelid::regclass::text AS tabelle, x.indisvalid AS gueltig,
    (SELECT string_agg(a.attname, ', ' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = x.indexrelid) AS spalten
  FROM pg_index x WHERE x.indexrelid = to_regclass('public.call_tenant_ended_at_idx')`;

test(
  "Kriterium 1: auf einer leeren Datenbank legt Hermes die zwölf Indizes je Kunde und den auf Kunde und Anrufende gültig an und trägt die Migration einmal ein",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const db = await neueHermesDatenbank();
    const abfrage = (text, werte) => db.query(text, werte);
    indizesSindAngelegt(await kundenIndizes(abfrage));
    assert.deepEqual((await abfrage(ANRUFENDE_INDEX_SQL)).rows, [{ tabelle: "call", gueltig: true, spalten: "tenant_id, ended_at" }]);
    await migrationEinmalEingetragen(abfrage);
    await keineGleichwertigenIndizes(abfrage);
  },
);

test(
  "Kriterium 2: bei großem Bestand lesen Stundenlimit, laufende Anrufe, neueste Anrufe und Transkript eines Kunden über ihren Index",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const db = await neueHermesDatenbank();
    const jetzt = JETZT;
    for (const text of KUNDEN_SAEEN) await db.query(text, text.includes("$1") ? [jetzt] : []);
    const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
    const store = makePgStore(runner);
    await store.init();

    const vorEinerStunde = new Date(Date.parse(jetzt) - STUNDE_MS).toISOString();
    const stundenlimit = await gesendeteAbfragen(() => store.countOutboundCallsSince(vorEinerStunde, { tenantId: KUNDE }));
    assert.equal(stundenlimit.ergebnis, ANRUFE_LETZTE_STUNDE, "das Stundenlimit zählt wie bisher");
    liestUeber(await zugriffeDerAbfragen(db, stundenlimit.abfragen, "call"), "call_tenant_started_at_idx", "Stundenlimit");

    const laufende = await gesendeteAbfragen(() => store.activeCallsForSql(KUNDE));
    assert.equal(laufende.ergebnis.length, AKTIVE_ANRUFE, "die laufenden Anrufe des Kunden");
    liestUeber(await zugriffeDerAbfragen(db, laufende.abfragen, "call"), "call_tenant_aktiv_idx", "laufende Anrufe");

    const neueste = await gesendeteAbfragen(() => store.anrufeFuerAnsicht(KUNDE, { hoechstens: NEUESTE_ANZAHL }));
    assert.equal(neueste.ergebnis.calls.length, NEUESTE_ANZAHL, "die neuesten Anrufe des Kunden");
    liestUeber(await zugriffeDerAbfragen(db, neueste.abfragen, "call"), "call_tenant_seq_idx", "neueste Anrufe");

    const transkript = await gesendeteAbfragen(() => store.leseCallAusDatenbank("kv-4711"));
    assert.equal(transkript.ergebnis.transcript.length, 1, "das Transkript des Anrufs");
    liestUeber(
      await zugriffeDerAbfragen(db, transkript.abfragen, "transcript_segment"),
      "transcript_segment_call_idx",
      "Transkript eines Anrufs",
    );
  },
);

const LESER = "k-leser";
const NEBEN_KUNDEN = 19;
const ANRUFE_JE_KUNDE = 500;
const NUMMERN_JE_KUNDE = 100;
const OFFENE_MINUTEN = 5;
const LESER_ANRUF = `kn-${LESER}-4`;

const BESTAND_JE_KUNDE_SAEEN = [
  `INSERT INTO tenant (id, status) SELECT 'k-neben-' || n, 'active' FROM generate_series(1, ${NEBEN_KUNDEN}) AS n`,
  `INSERT INTO tenant (id, status) VALUES ('${LESER}', 'active')`,
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at)
     SELECT 'kn-' || k.id || '-' || n, k.id, 'kn-strom-' || k.id || '-' || n, 'outbound', 'completed',
       to_char(($1::timestamptz - make_interval(hours => 3, secs => n)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
       CASE WHEN n <= ${OFFENE_MINUTEN} THEN to_char(($1::timestamptz - make_interval(mins => 10)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
       CASE WHEN n <= ${OFFENE_MINUTEN} THEN to_char(($1::timestamptz - make_interval(mins => 5)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
     FROM tenant k, generate_series(1, ${ANRUFE_JE_KUNDE}) AS n WHERE k.id LIKE 'k-%'`,
  `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at)
     SELECT id, tenant_id, 'agent', 'Guten Tag', started_at FROM call WHERE id LIKE 'k%'`,
  `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at)
     SELECT 'punkt-' || id, tenant_id, id, 'Rückruf', 'task', false, started_at FROM call WHERE id LIKE 'k%'`,
  `INSERT INTO notification (id, tenant_id, title, body, call_id, at)
     SELECT 'meldung-' || id, tenant_id, 'Anruf beendet', 'Zusammenfassung', id, started_at FROM call WHERE id LIKE 'k%'`,
  `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
     SELECT 'nutzung-' || id, tenant_id, id, 'call_minutes', 2, 10, started_at FROM call WHERE id LIKE 'k%'`,
  `INSERT INTO number (id, tenant_id, e164, provider, status, country)
     SELECT 'nummer-' || k.id || '-' || n, k.id, '+4930' || lpad((row_number() OVER ())::text, 8, '0'), 'telnyx', 'active', 'DE'
     FROM tenant k, generate_series(1, ${NUMMERN_JE_KUNDE}) AS n WHERE k.id LIKE 'k-%'`,
  "ANALYZE",
];

test(
  "Kriterium 3 des Issues: jeder weitere Index je Kunde trägt einen echten Leseweg, der über ihn statt über die ganze Tabelle liest",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const db = await neueHermesDatenbank();
    const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
    const store = makePgStore(runner);
    await store.init();
    for (const text of BESTAND_JE_KUNDE_SAEEN) await db.query(text, text.includes("$1") ? [JETZT] : []);

    const laden = await gesendeteAbfragen(() => store.ensureTenant(LESER));
    assert.equal(laden.ergebnis, true, "Hermes lädt den Kunden aus der Datenbank");

    const nummern = await gesendeteAbfragen(() => store.nummernbildVon(LESER));
    assert.equal(nummern.ergebnis.numbers.length, NUMMERN_JE_KUNDE, "das Nummernbild nennt jede Nummer des Kunden");
    liestUeber(await zugriffeDerAbfragen(db, nummern.abfragen, "number"), "number_tenant_idx", "Nummern eines Kunden");

    const ausfuhr = await gesendeteAbfragen(() => store.exportTenantDataGelesen(LESER));
    assert.equal(ausfuhr.ergebnis.calls.length, ANRUFE_JE_KUNDE, "die Ausfuhr nennt jeden Anruf des Kunden");
    liestUeber(
      await zugriffeDerAbfragen(db, ausfuhr.abfragen, "transcript_segment"),
      "transcript_segment_tenant_idx",
      "Transkripte eines Kunden",
    );
    assert.equal(ausfuhr.ergebnis.actionItems.length, ANRUFE_JE_KUNDE, "die Ausfuhr nennt jede Aufgabe des Kunden");
    liestUeber(await zugriffeDerAbfragen(db, ausfuhr.abfragen, "action_item"), "action_item_tenant_seq_idx", "Aufgaben eines Kunden");
    assert.equal(ausfuhr.ergebnis.notifications.length, ANRUFE_JE_KUNDE, "die Ausfuhr nennt jede Meldung des Kunden");
    liestUeber(
      await zugriffeDerAbfragen(db, ausfuhr.abfragen, "notification"),
      "notification_tenant_seq_idx",
      "Meldungen eines Kunden",
    );

    const punkte = await gesendeteAbfragen(() => store.addActionItem(LESER_ANRUF, "Rückruf"));
    assert.equal(punkte.ergebnis.duplicate, true, "die vorhandene Aufgabe des Anrufs wird wiedererkannt");
    liestUeber(await zugriffeDerAbfragen(db, punkte.abfragen, "action_item"), "action_item_call_idx", "Aufgaben eines Anrufs");

    const vorEinerStunde = new Date(Date.parse(JETZT) - STUNDE_MS).toISOString();
    const offene = await gesendeteAbfragen(() => store.offeneSprachminuten(vorEinerStunde));
    assert.equal(offene.ergebnis.length, (NEBEN_KUNDEN + 1) * OFFENE_MINUTEN, "die offenen Sprachminuten aller Kunden");
    liestUeber(await zugriffeDerAbfragen(db, offene.abfragen, "usage_event"), "usage_event_call_idx", "Nutzungsereignis je offenem Anruf");
  },
);

const LAUFENDE_DES_LESERS = 5;
const LESER_ANRUFE_LAUFEN_SQL = `UPDATE call SET status = 'active' WHERE id IN (SELECT 'kn-${LESER}-' || n FROM generate_series(1, ${LAUFENDE_DES_LESERS}) AS n)`;

const IST_LESEND = /^\s*(SELECT|WITH)\b/i;
const STELLT_DEN_KUNDEN_EIN = /set_config/i;

function gelesenJeTabelle(plan) {
  return knoten(plan)
    .filter((eintrag) => eintrag["Relation Name"] !== undefined)
    .map((eintrag) => {
      const jeDurchlauf = eintrag["Actual Rows"] + (eintrag["Rows Removed by Filter"] ?? 0) + (eintrag["Rows Removed by Index Recheck"] ?? 0);
      return { tabelle: eintrag["Relation Name"], zeilen: jeDurchlauf * eintrag["Actual Loops"] };
    });
}

async function lesungenNachmessen(db, abfragen) {
  const lesungen = [];
  for (const { text, werte } of abfragen) {
    if (!IST_LESEND.test(text) || STELLT_DEN_KUNDEN_EIN.test(text)) {
      await db.query(text, werte);
      continue;
    }
    const { rows } = await db.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${text}`, werte);
    const [{ Plan: plan }] = rows[0]["QUERY PLAN"];
    lesungen.push(...gelesenJeTabelle(plan));
  }
  return lesungen;
}

function liestHoechstens(lesungen, tabelle, hoechstens) {
  const zugriffe = lesungen.filter((lesung) => lesung.tabelle === tabelle);
  assert.ok(zugriffe.length > 0, `${tabelle} wird gelesen`);
  const summe = zugriffe.reduce((bisher, { zeilen }) => bisher + zeilen, 0);
  assert.ok(summe <= hoechstens, `${tabelle}: ${summe} Zeilen gelesen, erlaubt sind ${hoechstens}`);
}

for (const { ansicht, optionen, anrufe, grenzen } of [
  {
    ansicht: "Kontostand mit allen 500 Anrufen",
    optionen: {},
    anrufe: ANRUFE_JE_KUNDE,
    grenzen: { call: 500, transcript_segment: 100, action_item: 500, notification: 500 },
  },
  {
    ansicht: "Anrufliste mit den neuesten 20 Anrufen",
    optionen: { hoechstens: NEUESTE_ANZAHL },
    anrufe: NEUESTE_ANZAHL,
    grenzen: { call: 100, transcript_segment: 100, action_item: 20, notification: 500 },
  },
]) {
  test(
    `${ansicht}: Bei 20 Kunden mit je 500 Anrufen liest die Datenbank nur die Zeilen dieses Kunden und keine Aufgabe mehrfach`,
    { timeout: ZEITGRENZE_MS },
    async () => {
      const db = await neueHermesDatenbank();
      const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
      const store = makePgStore(runner);
      await store.init();
      for (const text of BESTAND_JE_KUNDE_SAEEN) await db.query(text, text.includes("$1") ? [JETZT] : []);
      await db.query(LESER_ANRUFE_LAUFEN_SQL);

      const { ergebnis, abfragen } = await gesendeteAbfragen(() => store.anrufeFuerAnsicht(LESER, optionen));
      assert.deepEqual(
        { anrufe: ergebnis.calls.length, aufgaben: ergebnis.actionItems.length, meldungen: ergebnis.notifications.length },
        { anrufe, aufgaben: anrufe, meldungen: anrufe },
      );
      const lesungen = await lesungenNachmessen(db, abfragen);
      for (const [tabelle, hoechstens] of Object.entries(grenzen)) liestHoechstens(lesungen, tabelle, hoechstens);
    },
  );
}

const GEMELDETER_GRUND = "not-placed:invite-503";
const NEUER_GRUND = "not-placed:invite-403";
const WAECHTER_KUNDEN = 5;
const ALTE_ANRUFE_JE_KUNDE = 2_000;
const WAECHTER_CONFIG = {
  billing: {
    outageAlertWindowMs: STUNDE_MS,
    outageAlertMinFailures: WAECHTER_KUNDEN + 1,
    outageAlertMinAttempts: 20,
    outageAlertFailSharePercent: 20,
    outageAlertDebounceMs: 6 * STUNDE_MS,
    outageAlertRetryMs: STUNDE_MS / 4,
    betterstackAlertUrl: EINGANG_URL,
  },
};
const VIELE_ALTE_ANRUFE_SAEEN = [
  `INSERT INTO tenant (id, status) SELECT 'k-waechter-' || k, 'active' FROM generate_series(1, ${WAECHTER_KUNDEN}) AS k`,
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, failure_reason, started_at, ended_at)
     SELECT 'kw-' || k || '-' || n, 'k-waechter-' || k, 'kw-strom-' || k || '-' || n, 'outbound', 'failed', '${NEUER_GRUND}', zeit.punkt, zeit.punkt
     FROM generate_series(1, ${WAECHTER_KUNDEN}) AS k, generate_series(0, ${ALTE_ANRUFE_JE_KUNDE}) AS n,
       LATERAL (SELECT to_char(($1::timestamptz - make_interval(hours => 2 * n)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS punkt) AS zeit
     ORDER BY n DESC, k`,
  "ANALYZE",
];

test(
  "Ausfall-Wächter bei 10.000 alten Anrufen: am Anrufende und im stündlichen Lauf liest die Datenbank nur die Anrufe des Zeitfensters",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    t.mock.method(console, "warn", () => {});
    const vorfaelle = fangeVorfaelle();
    const db = await neueHermesDatenbank();
    const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
    const store = makePgStore(runner);
    await store.init();
    for (const text of VIELE_ALTE_ANRUFE_SAEEN) await db.query(text, text.includes("$1") ? [JETZT] : []);
    await markeSaeen(db, { code: GEMELDETER_GRUND, firstSeenAt: JETZT, lastAttemptAt: JETZT, reportedAt: JETZT, deliveredChannels: "better-stack" });

    const nowMs = Date.parse(JETZT);
    const call = { id: "kw-1-0", tenantId: "k-waechter-1", direction: "outbound", failureReason: NEUER_GRUND, startedAt: JETZT, endedAt: JETZT };
    const gemeinsam = { store, config: WAECHTER_CONFIG, audit: () => {} };
    for (const lesen of [
      () => reportSystematicOutage({ ...gemeinsam, call }),
      () => runOutageRecoverySweep({ ...gemeinsam, nowMs }),
    ]) {
      const { abfragen } = await gesendeteAbfragen(lesen);
      liestHoechstens(await lesungenNachmessen(db, abfragen), "call", HOECHSTENS_GELESEN);
    }
    assert.deepEqual(vorfaelle, [], "unter der Schwelle und ohne Erfolg geht keine Meldung raus");
  },
);

const AUFGEHOBENE_ZEILEN = 10_000;
const FAELLIGE_ZEILEN = 5;
const AUFBEWAHREN_TAGE = 30;
const BELEGE_TAGE = 7;
const VOR_TAGEN = (tage) => `to_char(($1::timestamptz - make_interval(hours => 24 * (${tage}))) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const ALTER_TAGE = `CASE WHEN n <= ${FAELLIGE_ZEILEN} THEN 40 ELSE 10 + n % 19 END`;
const AUFBEWAHRUNG_SAEEN = [
  "INSERT INTO tenant (id, status) SELECT 'k-frist-' || k, 'active' FROM generate_series(0, 19) AS k",
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, result)
     SELECT 'kf-' || n, 'k-frist-' || n % 20, 'kf-strom-' || n, 'outbound', 'completed', ${VOR_TAGEN(ALTER_TAGE)}, ${VOR_TAGEN(ALTER_TAGE)},
       CASE WHEN n > ${AUFGEHOBENE_ZEILEN - FAELLIGE_ZEILEN} THEN '{"outcome": "ok", "evidence": ["Zitat"]}'::jsonb ELSE '{"outcome": "ok"}'::jsonb END
     FROM generate_series(1, ${AUFGEHOBENE_ZEILEN}) AS n`,
  `INSERT INTO action_item (id, tenant_id, text, type, done, created_at)
     SELECT 'kf-punkt-' || n, 'k-frist-' || n % 20, 'Rückruf', 'todo', false, ${VOR_TAGEN(ALTER_TAGE)} FROM generate_series(1, ${AUFGEHOBENE_ZEILEN}) AS n`,
  `INSERT INTO notification (id, tenant_id, title, body, at)
     SELECT 'kf-meldung-' || n, 'k-frist-' || n % 20, 'Anruf beendet', 'Bitte ansehen', ${VOR_TAGEN(ALTER_TAGE)} FROM generate_series(1, ${AUFGEHOBENE_ZEILEN}) AS n`,
  "ANALYZE",
];

test(
  "Aufbewahrung bei großem Bestand: sind von 10.000 Anrufen, Aufgaben und Meldungen nur je fünf fällig, löscht der Lauf genau diese und liest keine Tabelle ganz",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const db = await neueHermesDatenbank();
    const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
    const store = makePgStore(runner);
    await store.init();
    const jetzt = new Date(jetztMs()).toISOString();
    for (const text of AUFBEWAHRUNG_SAEEN) await db.query(text, text.includes("$1") ? [jetzt] : []);

    const { ergebnis, abfragen } = await gesendeteAbfragen(() => store.pruneOldData(AUFBEWAHREN_TAGE, BELEGE_TAGE));
    assert.deepEqual(ergebnis, { calls: 5, actionItems: 5, notifications: 5, resultEvidence: 5 });

    const lesungen = await lesungenNachmessen(db, abfragen);
    for (const tabelle of ["call", "action_item", "notification"]) liestHoechstens(lesungen, tabelle, HOECHSTENS_GELESEN);
  },
);
