import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, neueHermesDatenbank, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import {
  indizesSindAngelegt,
  keineGleichwertigenIndizes,
  kundenIndizes,
  migrationEinmalEingetragen,
} from "./kunden-indizes.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const KUNDE = "k-viele-anrufe";
const ANRUFE_KUNDE = 10_000;
const ANRUFE_LETZTE_STUNDE = 5;
const AKTIVE_ANRUFE = 3;
const ANDERE_KUNDEN = 19;
const ANRUFE_ANDERE = 1_000;
const NEUESTE_ANZAHL = 20;
const STUNDE_MS = 3_600_000;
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

function mitschreibenderRunner(db) {
  let abfragen = null;
  const client = {
    query: (text, werte) => {
      abfragen?.push({ text, werte });
      return db.query(text, werte);
    },
    exec: (sql) => db.exec(sql),
  };
  async function gesendeteAbfragen(lesen) {
    const gesendet = [];
    abfragen = gesendet;
    try {
      return { ergebnis: await lesen(), abfragen: gesendet };
    } finally {
      abfragen = null;
    }
  }
  return { runner: { withClient: (fn) => fn(client) }, gesendeteAbfragen };
}

function knoten(plan) {
  return [plan, ...(plan.Plans ?? []).flatMap(knoten)];
}

function zugriffeAuf(plan, tabelle) {
  return knoten(plan)
    .filter((eintrag) => eintrag["Relation Name"] === tabelle)
    .flatMap((eintrag) => {
      if (eintrag["Node Type"] !== "Bitmap Heap Scan") {
        return [{ art: eintrag["Node Type"], index: eintrag["Index Name"] ?? null }];
      }
      return knoten(eintrag)
        .filter((kind) => kind["Node Type"] === "Bitmap Index Scan")
        .map((kind) => ({ art: kind["Node Type"], index: kind["Index Name"] }));
    });
}

async function zugriffeDerAbfragen(db, abfragen, tabelle) {
  const zugriffe = [];
  for (const { text, werte } of abfragen) {
    if (!/^\s*(SELECT|WITH)\b/i.test(text) || /set_config/i.test(text)) {
      await db.query(text, werte);
      continue;
    }
    const { rows } = await db.query(`EXPLAIN (FORMAT JSON) ${text}`, werte);
    const [{ Plan: plan }] = rows[0]["QUERY PLAN"];
    zugriffe.push(...zugriffeAuf(plan, tabelle));
  }
  return zugriffe;
}

function liestUeber(zugriffe, index, leseweg) {
  assert.ok(zugriffe.length > 0, `${leseweg}: die gesendeten Abfragen lesen die Tabelle`);
  assert.deepEqual(
    zugriffe,
    zugriffe.map(({ art }) => ({ art: ["Index Scan", "Index Only Scan", "Bitmap Index Scan"].includes(art) ? art : "Index Scan", index })),
    `${leseweg}: jeder Zugriff läuft über ${index} statt über die ganze Tabelle`,
  );
}

test(
  "Kriterium 1: auf einer leeren Datenbank legt Hermes die zwölf Indizes je Kunde gültig an und trägt die Migration einmal ein",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const db = await neueHermesDatenbank();
    const abfrage = (text, werte) => db.query(text, werte);
    indizesSindAngelegt(await kundenIndizes(abfrage));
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

    const neueste = await gesendeteAbfragen(() => store.exportTenantDataGelesen(KUNDE, { anrufe: NEUESTE_ANZAHL }));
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

test(
  "Kriterium 3: startet Hermes ein zweites Mal auf derselben Datenbank, bleibt jeder Index einmal und gültig und die Migration einmal eingetragen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const erster = await starteHermesAufPglite();
    const zweiter = await erster.neustart();
    t.after(() => zweiter.stop());
    assert.equal((await abrufMitFrist(`${zweiter.localUrl}/healthz`)).status, HTTP_OK);
    const abfrage = (text, werte) => zweiter.sql(text, werte);
    indizesSindAngelegt(await kundenIndizes(abfrage));
    await migrationEinmalEingetragen(abfrage);
  },
);
