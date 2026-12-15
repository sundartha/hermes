import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import {
  BASE_ENV,
  ROOT,
  OWNER_TEST_NUMBER,
  externalIp,
  mcpPost,
  readToolResult,
  startIdp,
  toolCall,
  assertReauthChallenge,
} from "../helpers.js";
import { SPION_MARKE } from "../_import-spion-store.mjs";
import { POOL_OFFEN_MARKE, POOL_ZU_MARKE } from "../helpers/pool-spion.mjs";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  REVIEWER_SEED_CALLS,
  applyReviewerSeed,
  countSeedCallsInsideCostWindow,
  reviewerSeedEndedAtIso,
} from "../../scripts/lib/reviewer-demo-seed.mjs";
import { config } from "../../src/config.ts";
import { kostenBuchBericht } from "../../src/billing/kosten-deckung.ts";
import {
  PROVIDER_COST_RECORD_WINDOW_MS,
  costTruingCoveragePercent,
} from "../../src/billing/cost-truing.ts";
import { MS_PER_HOUR, MS_PER_MINUTE } from "../../src/utils/timer.ts";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { seedeMandant, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";

const SCRIPT = "scripts/seed-reviewer-demo.mjs";
const UNERREICHBARE_DATENBANK = "postgres://127.0.0.1:1/unerreichbar";
const SPION = "./test/_import-spion-store.mjs";
const POOL_SPION = "./test/helpers/pool-spion.mjs";
const POOL_NIE_GESCHLOSSEN = "new (require('pg').Pool)({ connectionString: process.argv[1] });";
const REVIEWER_TENANT = "tenant_reviewer_test";
const REVIEWER_SUB = "reviewer-sub-test";
const REVIEWER_DID = "+12025550111";
const FREMD_TENANT = "tenant_fremd_test";
const FREMD_SUB = "fremd-sub-test";
const FREMD_DID = "+12025550122";
const FREMD_ITEM_TEXT = "Call the other tenant's landlord back about the heating.";
const EXIT_OK = 0;
const EXIT_ABORT = 1;
const SEED_CALL_COUNT = REVIEWER_SEED_CALLS.length;
const SEED_ITEM_TEXTS = REVIEWER_SEED_CALLS.flatMap((entry) => entry.actionItems);
const SEED_SUMMARIES = new Set(REVIEWER_SEED_CALLS.map((entry) => entry.summary));
const ANRUF_SCHLUESSEL = "anruf_schluessel";
const CHANGEABLE_KEYS = new Set(["call", "action_item", ANRUF_SCHLUESSEL]);

function reviewerStoreState() {
  const state = ops.makeDefaultState();
  ops.registerTenant(state, BOOTSTRAP_TENANT_ID, { firstName: "Owner" });
  ops.seedBootstrapNumber(
    state,
    OWNER_TEST_NUMBER.e164,
    BOOTSTRAP_TENANT_ID,
    OWNER_TEST_NUMBER.provider,
  );
  ops.registerTenant(state, REVIEWER_TENANT, { firstName: "Reviewer", idpSubject: REVIEWER_SUB });
  ops.setKycLevel(state, REVIEWER_TENANT, "card");
  ops.seedBootstrapNumber(state, REVIEWER_DID, REVIEWER_TENANT, OWNER_TEST_NUMBER.provider);
  ops.usageFor(state, REVIEWER_TENANT);
  return state;
}

function verwaltungsAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

const TABELLEN_SQL = `SELECT table_name FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`;

const zeilenText = (zeile) => JSON.stringify(zeile);

async function abbild(sql) {
  const stand = {};
  for (const { table_name: tabelle } of (await sql(TABELLEN_SQL)).rows) {
    const { rows } = await sql(`SELECT * FROM "${tabelle}"`);
    stand[tabelle] = rows
      .map((zeile) => JSON.parse(zeilenText(zeile)))
      .sort((links, rechts) => zeilenText(links).localeCompare(zeilenText(rechts)));
  }
  return stand;
}

function assertAbbildGefuellt(stand) {
  assert.ok(
    stand.tenant?.some((zeile) => zeile.id === REVIEWER_TENANT),
    "Abbild enthaelt den gesaeten Mandanten",
  );
  assert.ok(
    stand.number?.some((zeile) => zeile.tenant_id === REVIEWER_TENANT),
    "Abbild enthaelt die Nummer des gesaeten Mandanten",
  );
  assert.ok(
    stand.usage?.some((zeile) => zeile.tenant_id === REVIEWER_TENANT),
    "Abbild enthaelt den Zaehler des gesaeten Mandanten",
  );
  assert.ok(
    stand.profile?.some((zeile) => zeile.tenant_id === REVIEWER_TENANT),
    "Abbild enthaelt das Profil des gesaeten Mandanten",
  );
}

async function mitReviewerDatenbank(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return undefined;
  await (await starteHermesAufEchtemPostgres(db.adresse)).stop();
  const verwaltung = new pg.Client({ connectionString: verwaltungsAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  try {
    await seedeMandant(sql, { id: REVIEWER_TENANT, sub: REVIEWER_SUB, e164: REVIEWER_DID });
    await sql("INSERT INTO usage (tenant_id) VALUES ($1)", [REVIEWER_TENANT]);
    return await lauf({ db, sql });
  } finally {
    await verwaltung.end();
  }
}

function runSeed(adresse, args) {
  const datenOrdner = fs.mkdtempSync(path.join(os.tmpdir(), "reviewer-seed-"));
  const res = spawnSync(process.execPath, ["--import", SPION, "--import", POOL_SPION, SCRIPT, ...args], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...pgSpeicherUmgebung(adresse), DATA_DIR: datenOrdner }),
    encoding: "utf8",
  });
  const datenOrdnerLeer = fs.readdirSync(datenOrdner).length === 0;
  fs.rmSync(datenOrdner, { recursive: true, force: true });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr, datenOrdnerLeer };
}

function assertPoolGeschlossen(run) {
  assert.ok(
    !run.stderr.includes(POOL_OFFEN_MARKE),
    "Seed-Skript schliesst seinen Datenbank-Pool selbst, bevor der Prozess endet",
  );
  assert.match(
    run.stderr,
    new RegExp(`${POOL_ZU_MARKE} [1-9]`),
    "Seed-Skript hat einen Pool angelegt und ihn geschlossen",
  );
}

function poolSpionOhneEnde(adresse) {
  return spawnSync(
    process.execPath,
    ["--import", POOL_SPION, "-e", POOL_NIE_GESCHLOSSEN, adresse],
    { cwd: ROOT, env: kindUmgebung({ ...BASE_ENV }), encoding: "utf8" },
  );
}

function changedProtectedKeys(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter(
    (key) => !CHANGEABLE_KEYS.has(key) && !isDeepStrictEqual(before[key], after[key]),
  );
}

const zaehlerVon = (stand) => stand.usage.find((zeile) => zeile.tenant_id === REVIEWER_TENANT);

function withoutSeedCallCounter(before, after) {
  const bucketBefore = zaehlerVon(before);
  const bucketAfter = zaehlerVon(after);
  assert.equal(
    Number(bucketAfter.calls),
    Number(bucketBefore.calls) + SEED_CALL_COUNT,
    "Anruf-Zaehler + Seed-Anrufe",
  );
  const usage = after.usage.map((zeile) =>
    zeile === bucketAfter ? { ...bucketAfter, calls: bucketBefore.calls } : zeile,
  );
  return { ...after, usage };
}

async function assertUntouched(sql, run, before) {
  assertAbbildGefuellt(before);
  assert.deepEqual(await abbild(sql), before, "Datenbank unveraendert");
  assert.ok(!run.stderr.includes(SPION_MARKE), "Store nie geladen");
}

test("Reviewer-Seed: ohne Argumente Trockenlauf, nichts geschrieben, Store nie geladen", (t) =>
  mitReviewerDatenbank(t, async ({ db, sql }) => {
    const before = await abbild(sql);
    const run = runSeed(db.adresse, []);
    assert.equal(run.code, EXIT_OK, run.stderr);
    assert.match(run.stdout, /Trockenlauf/);
    await assertUntouched(sql, run, before);
    const control = runSeed(db.adresse, [
      "--apply",
      "--tenant",
      REVIEWER_TENANT,
      "--dienst-gestoppt",
    ]);
    assert.equal(control.code, EXIT_OK, control.stderr);
    assert.ok(control.stderr.includes(SPION_MARKE), "Spion erkennt einen Store-Import");
    assertPoolGeschlossen(control);
    const offen = poolSpionOhneEnde(db.adresse);
    assert.ok(
      offen.stderr.includes(`${POOL_OFFEN_MARKE} 1`),
      `Pool-Spion erkennt einen nie geschlossenen Pool: ${offen.stderr}`,
    );
  }));

test("Reviewer-Seed: --tenant ohne --apply bleibt Trockenlauf", (t) =>
  mitReviewerDatenbank(t, async ({ db, sql }) => {
    const before = await abbild(sql);
    const run = runSeed(db.adresse, ["--tenant", REVIEWER_TENANT]);
    assert.equal(run.code, EXIT_OK, run.stderr);
    assert.match(run.stdout, /Trockenlauf/);
    await assertUntouched(sql, run, before);
  }));

test("Reviewer-Seed: --apply ohne --tenant bricht ab, ohne Store-Import", (t) =>
  mitReviewerDatenbank(t, async ({ db, sql }) => {
    const before = await abbild(sql);
    const run = runSeed(db.adresse, ["--apply"]);
    assert.equal(run.code, EXIT_ABORT);
    await assertUntouched(sql, run, before);
  }));

test("Reviewer-Seed: unbekannter Mandant und Betreiber-Mandant brechen ab, nichts geschrieben", (t) =>
  mitReviewerDatenbank(t, async ({ db, sql }) => {
    for (const tenant of ["tenant_gibt_es_nicht", BOOTSTRAP_TENANT_ID]) {
      const before = await abbild(sql);
      assertAbbildGefuellt(before);
      const run = runSeed(db.adresse, ["--apply", "--tenant", tenant, "--dienst-gestoppt"]);
      assert.equal(run.code, EXIT_ABORT, `${tenant}: Abbruch erwartet`);
      assert.deepEqual(await abbild(sql), before, `${tenant}: Datenbank unveraendert`);
      assert.match(run.stderr, /Abbruch/);
    }
  }));

test("Reviewer-Seed: pg ohne --dienst-gestoppt bricht vor jedem Store-Import ab", (t) =>
  mitReviewerDatenbank(t, async ({ db, sql }) => {
    const before = await abbild(sql);
    const run = runSeed(db.adresse, ["--apply", "--tenant", REVIEWER_TENANT]);
    assert.equal(run.code, EXIT_ABORT);
    assert.match(run.stderr, /--dienst-gestoppt/);
    await assertUntouched(sql, run, before);
  }));

test("Reviewer-Seed: pg mit --dienst-gestoppt laedt die Store-Fassade nie (keine Migration)", (t) =>
  mitReviewerDatenbank(t, async ({ sql }) => {
    const before = await abbild(sql);
    const run = runSeed(UNERREICHBARE_DATENBANK, [
      "--apply",
      "--tenant",
      REVIEWER_TENANT,
      "--dienst-gestoppt",
    ]);
    assert.equal(run.code, EXIT_ABORT);
    assert.match(run.stderr, /\[seed-reviewer-demo\] Abbruch: /);
    assert.ok(!run.stderr.includes("[store] FATAL"), "kein Boot-Pfad der Fassade");
    assert.ok(run.datenOrdnerLeer, "im Datenverzeichnis entsteht keine Speicherdatei");
    await assertUntouched(sql, run, before);
  }));

test("Reviewer-Seed: Diff-Pruefer meldet eine Aenderung an einem geschuetzten Schluessel", (t) =>
  mitReviewerDatenbank(t, async ({ sql }) => {
    const before = await abbild(sql);
    assertAbbildGefuellt(before);
    await sql(`UPDATE profile SET data = data || '{"unrestricted": true}' WHERE tenant_id = $1`, [
      REVIEWER_TENANT,
    ]);
    await sql(
      `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at)
        VALUES ($1, $2, $1 || '_token', 'inbound', 'completed', $3, $3, 'egal', $4)`,
      ["egal", REVIEWER_TENANT, REVIEWER_DID, new Date().toISOString()],
    );
    assert.deepEqual(changedProtectedKeys(before, await abbild(sql)), ["profile"]);
  }));

function assertSeedCalls(calls) {
  assert.equal(calls.length, SEED_CALL_COUNT, "genau die Seed-Anrufe");
  for (const call of calls) {
    assert.equal(call.tenantId, REVIEWER_TENANT);
    assert.equal(call.direction, "inbound");
    assert.equal(call.status, "completed");
    assert.equal(call.answeredAt ?? null, null, "answeredAt nie gesetzt");
    assert.ok(
      Date.parse(call.endedAt) < Date.now() - PROVIDER_COST_RECORD_WINDOW_MS,
      "endedAt liegt vor dem Beleg-Fenster der Kosten-Ueberwachung",
    );
    assert.ok(SEED_SUMMARIES.has(call.summary), "summary = Seed-Text");
    assert.equal(call.costProfile ?? null, null, "kein costProfile");
  }
}

function assertSeedItems(items, seedCallIds) {
  assert.deepEqual(items.map((item) => item.text).sort(), [...SEED_ITEM_TEXTS].sort());
  for (const item of items) {
    assert.equal(item.done, false);
    assert.ok(seedCallIds.has(item.callId), "Item haengt an einem Seed-Anruf");
  }
}

async function callTool(url, token, aufruf) {
  const res = await mcpPost(`${url}/mcp`, token, aufruf);
  return readToolResult(res);
}

async function assertWireShowsSeed(url, token) {
  const calls = (await callTool(url, token, toolCall("list_calls", { language: "en" }))).structuredContent.calls;
  for (const summary of SEED_SUMMARIES) {
    const entry = calls.find((call) => call.summary === summary);
    assert.ok(entry, `list_calls zeigt: ${summary}`);
    assert.equal(entry.direction, "inbound");
    assert.equal(entry.status, "completed");
  }
  const itemsText = (await callTool(url, token, toolCall("list_action_items"))).content[0].text;
  for (const text of SEED_ITEM_TEXTS)
    assert.ok(itemsText.includes(text), `list_action_items zeigt: ${text}`);
  assert.ok(
    !itemsText.includes(FREMD_ITEM_TEXT),
    "list_action_items zeigt kein Action Item eines anderen Mandanten",
  );
}

const newEntries = (beforeList, afterList) => {
  const known = new Set(beforeList.map((entry) => entry.id));
  return afterList.filter((entry) => !known.has(entry.id));
};

const anrufAusZeile = (zeile) => ({
  id: zeile.id,
  tenantId: zeile.tenant_id,
  direction: zeile.direction,
  status: zeile.status,
  answeredAt: zeile.answered_at,
  endedAt: zeile.ended_at,
  summary: zeile.summary,
  costProfile: zeile.cost_profile,
});

const itemAusZeile = (zeile) => ({
  id: zeile.id,
  text: zeile.text,
  done: zeile.done,
  callId: zeile.call_id,
});

const ZAEHLUNG_SQL = `SELECT (SELECT count(*)::int FROM tenant) AS tenants,
  (SELECT count(*)::int FROM number) AS numbers`;

async function countOf(sql) {
  const [{ tenants, numbers }] = (await sql(ZAEHLUNG_SQL)).rows;
  return { tenants, numbers };
}

const SPALTEN_SQL = `SELECT column_name FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = $1 AND column_name <> 'seq'`;

const alsParameter = (wert) =>
  wert !== null && typeof wert === "object" && !(wert instanceof Date)
    ? JSON.stringify(wert)
    : wert;

async function kopiereZeile(sql, { tabelle, zeile, aenderung }) {
  const spalten = (await sql(SPALTEN_SQL, [tabelle])).rows.map((eintrag) => eintrag.column_name);
  const neu = { ...zeile, ...aenderung };
  const platzhalter = spalten.map((_, index) => `$${index + 1}`).join(", ");
  const namen = spalten.map((spalte) => `"${spalte}"`).join(", ");
  await sql(
    `INSERT INTO "${tabelle}" (${namen}) VALUES (${platzhalter})`,
    spalten.map((spalte) => alsParameter(neu[spalte])),
  );
}

const FREMDER_ANRUF_ID = "call_fremd_test";
const FREMDES_ITEM_ID = "item_fremd_test";
const FREMDER_STROM = "tok_fremd_test";
const ERSTER_ANRUF_SQL = "SELECT * FROM call WHERE tenant_id = $1 ORDER BY seq LIMIT 1";
const ERSTES_ITEM_SQL = "SELECT * FROM action_item WHERE call_id = $1 ORDER BY seq LIMIT 1";
const FREMDES_ITEM_SQL =
  "SELECT done FROM action_item WHERE id = $1 AND tenant_id = $2 AND call_id = $3";

async function seedeFremdenMandanten(sql) {
  await seedeMandant(sql, { id: FREMD_TENANT, sub: FREMD_SUB, e164: FREMD_DID });
  const [anruf] = (await sql(ERSTER_ANRUF_SQL, [REVIEWER_TENANT])).rows;
  await kopiereZeile(sql, {
    tabelle: "call",
    zeile: anruf,
    aenderung: { id: FREMDER_ANRUF_ID, tenant_id: FREMD_TENANT, stream_token: FREMDER_STROM },
  });
  const [item] = (await sql(ERSTES_ITEM_SQL, [anruf.id])).rows;
  await kopiereZeile(sql, {
    tabelle: "action_item",
    zeile: item,
    aenderung: {
      id: FREMDES_ITEM_ID,
      tenant_id: FREMD_TENANT,
      call_id: FREMDER_ANRUF_ID,
      text: FREMD_ITEM_TEXT,
    },
  });
  const { rows } = await sql(FREMDES_ITEM_SQL, [FREMDES_ITEM_ID, FREMD_TENANT, FREMDER_ANRUF_ID]);
  assert.deepEqual(rows, [{ done: false }], "fremdes Action Item steht offen in der Datenbank");
}

const SEED_LAUF = ["--apply", "--tenant", REVIEWER_TENANT, "--dienst-gestoppt"];

test("Reviewer-Seed: --apply schreibt nur Anrufe/Items, ist idempotent und erscheint ueber /mcp", (ctx) =>
  mitReviewerDatenbank(ctx, async ({ db, sql }) => {
    const before = await abbild(sql);

    await ctx.test("erster Lauf: nur calls/actionItems geaendert", async () => {
      assertAbbildGefuellt(before);
      const run = runSeed(db.adresse, SEED_LAUF);
      assert.equal(run.code, EXIT_OK, run.stderr);
      assert.match(run.stdout, /angelegt: 3 Anrufe, 4 Action Items/);
      assertPoolGeschlossen(run);
      assert.ok(!run.stdout.includes(REVIEWER_TENANT), "stdout nennt keine Mandanten-Kennung");
      const after = await abbild(sql);
      assert.deepEqual(changedProtectedKeys(before, withoutSeedCallCounter(before, after)), []);
      const newCalls = newEntries(before.call, after.call).map(anrufAusZeile);
      assertSeedCalls(newCalls);
      const seedCallIds = new Set(newCalls.map((call) => call.id));
      assertSeedItems(
        newEntries(before.action_item, after.action_item).map(itemAusZeile),
        seedCallIds,
      );
      assert.deepEqual(
        after[ANRUF_SCHLUESSEL].filter((zeile) => !seedCallIds.has(zeile.call_id)),
        before[ANRUF_SCHLUESSEL],
        "Anruf-Schluessel aendern sich nur fuer die Seed-Anrufe",
      );
    });

    await ctx.test("zweiter Lauf: nichts zu tun, Store unveraendert", async () => {
      const afterFirst = await abbild(sql);
      assertAbbildGefuellt(afterFirst);
      const run = runSeed(db.adresse, SEED_LAUF);
      assert.equal(run.code, EXIT_OK, run.stderr);
      assert.match(run.stdout, /nichts zu tun/);
      assertPoolGeschlossen(run);
      assert.deepEqual(await abbild(sql), afterFirst);
    });

    await ctx.test(
      "Draht HTTP /mcp (OAuth, Interface-IP): Daten sichtbar, kein Mandant, keine Nummer",
      { skip: externalIp() ? false : "keine Interface-IP" },
      async () => {
        await seedeFremdenMandanten(sql);
        const countsBefore = await countOf(sql);
        const idp = await startIdp();
        const srv = await starteHermesAufEchtemPostgres(db.adresse, {
          MCP_AUTH: "oauth",
          OAUTH_ISSUER_URL: idp.issuer,
          MULTI_TENANT: "true",
        });
        try {
          await assertWireShowsSeed(srv.externalUrl, await idp.sign({ sub: REVIEWER_SUB }));
          const fremd = await callTool(
            srv.externalUrl,
            await idp.sign({ sub: "unbekannt-sub" }),
            toolCall("list_calls", { language: "en" }),
          );
          assertReauthChallenge(fremd);
        } finally {
          await srv.stop();
          await idp.close();
        }
        assert.deepEqual(
          await countOf(sql),
          countsBefore,
          "kein Mandant angelegt, keine Nummer gekauft",
        );
      },
    );
  }));

const HOURS_PER_DAY = 24;
const PRUEFPUNKT_STUNDEN = 7;
const PRUEFPUNKT_TAGE = 2;
const SIEBEN_STUNDEN_MS = PRUEFPUNKT_STUNDEN * MS_PER_HOUR;
const ZWEI_TAGE_MS = PRUEFPUNKT_TAGE * HOURS_PER_DAY * MS_PER_HOUR;
const HERZSCHLAG_TAGE = 10;
const HERZSCHLAG_ZEHN_TAGE_H = HERZSCHLAG_TAGE * HOURS_PER_DAY;

function opsFassade(state) {
  return {
    tenantExists: (tenantId) => ops.tenantExists(state, tenantId),
    exportTenantData: (tenantId) => ops.exportTenantData(state, tenantId),
    createCall: (input) => ops.createCall(state, input),
    recordProviderCallResult: (callId, result) =>
      ops.recordProviderCallResult(state, callId, result).call,
    setCallEndedAt: (callId, status, endedAtIso) =>
      ops.setCallEndedAt(state, callId, status, endedAtIso).call,
    addActionItem: (callId, text, type) => ops.addActionItem(state, callId, text, type),
  };
}

const karenzMs = (billing) =>
  billing.costTruingDelayMinutes * MS_PER_MINUTE + billing.costTruingSweepIntervalMs;

function befundeJeZeitpunkt({ state, billing, seedMs }) {
  const versaetze = [0, karenzMs(billing) + MS_PER_MINUTE, SIEBEN_STUNDEN_MS, ZWEI_TAGE_MS];
  return versaetze.map((versatzMs) => ({
    versatzMs,
    codes: kostenBuchBericht({
      state,
      billing,
      nowMs: seedMs + versatzMs,
      deckungFensterMs: PROVIDER_COST_RECORD_WINDOW_MS,
    }).befunde.map((befund) => befund.code),
  }));
}

function geseedeterZustand({ billing, seedMs, endedAtIso }) {
  const state = reviewerStoreState();
  const ende =
    endedAtIso ??
    reviewerSeedEndedAtIso({
      nowMs: seedMs,
      belegFensterMs: PROVIDER_COST_RECORD_WINDOW_MS,
      heartbeatFensterH: billing.kostenHeartbeatFensterH,
    });
  applyReviewerSeed(opsFassade(state), REVIEWER_TENANT, ende);
  return state;
}

const mitBefund = (befunde) => befunde.filter((eintrag) => eintrag.codes.length > 0);

test("Reviewer-Seed: Kosten-Ueberwachung meldet nach dem Seed nichts, Quote unveraendert", async (ctx) => {
  const seedMs = Date.now();

  await ctx.test("Positiv-Kontrolle: endedAt=jetzt loest Buch-Befunde aus", () => {
    const billing = config.billing;
    const state = geseedeterZustand({
      billing,
      seedMs,
      endedAtIso: new Date(seedMs).toISOString(),
    });
    assert.ok(
      mitBefund(befundeJeZeitpunkt({ state, billing, seedMs })).length > 0,
      "die Pruefung erkennt den Alarm-Fall",
    );
  });

  await ctx.test("Standard-Konfiguration: sofort, nach Karenz, nach 7 h, nach 2 Tagen", () => {
    const billing = config.billing;
    const state = geseedeterZustand({ billing, seedMs });
    assert.deepEqual(mitBefund(befundeJeZeitpunkt({ state, billing, seedMs })), []);
  });

  await ctx.test("Herzschlag-Fenster laenger als das Beleg-Fenster", () => {
    const billing = { ...config.billing, kostenHeartbeatFensterH: HERZSCHLAG_ZEHN_TAGE_H };
    const state = geseedeterZustand({ billing, seedMs });
    assert.deepEqual(mitBefund(befundeJeZeitpunkt({ state, billing, seedMs })), []);
  });

  await ctx.test("Kosten-Nachtrags-Quote: vor und nach dem Seed gleich", () => {
    const billing = config.billing;
    const vorher = costTruingCoveragePercent(reviewerStoreState(), seedMs);
    const nachher = costTruingCoveragePercent(geseedeterZustand({ billing, seedMs }), seedMs);
    assert.equal(nachher, vorher);
  });
});

test("Reviewer-Seed: erneuter Lauf datiert nicht um, Zaehlung meldet vorhandene Anrufe im vergroesserten Fenster", () => {
  const seedMs = Date.now();
  const billing = config.billing;
  const state = geseedeterZustand({ billing, seedMs });
  const fassade = opsFassade(state);
  const endeHeute = (heartbeatFensterH) =>
    reviewerSeedEndedAtIso({
      nowMs: seedMs,
      belegFensterMs: PROVIDER_COST_RECORD_WINDOW_MS,
      heartbeatFensterH,
    });
  const endenVorher = state.calls.map((call) => call.endedAt);
  const endeGross = endeHeute(HERZSCHLAG_ZEHN_TAGE_H);

  assert.equal(
    countSeedCallsInsideCostWindow(
      fassade,
      REVIEWER_TENANT,
      endeHeute(billing.kostenHeartbeatFensterH),
    ),
    0,
  );
  assert.equal(
    countSeedCallsInsideCostWindow(fassade, REVIEWER_TENANT, endeGross),
    SEED_CALL_COUNT,
  );
  assert.deepEqual(applyReviewerSeed(fassade, REVIEWER_TENANT, endeGross), {
    callsCreated: 0,
    itemsCreated: 0,
  });
  assert.deepEqual(
    state.calls.map((call) => call.endedAt),
    endenVorher,
    "endedAt unveraendert",
  );
  assert.equal(
    countSeedCallsInsideCostWindow(fassade, REVIEWER_TENANT, endeGross),
    SEED_CALL_COUNT,
  );
});
