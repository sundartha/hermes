import assert from "node:assert/strict";
import { test } from "node:test";

import { flushAnfang } from "../../src/utils/pg-pool.ts";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore, nutzungAuffrischenVon } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const EINGABE_GROSS = 650_000;
const EINGABE_KLEIN = 1_000;
const TOKENS = tokensOf(EINGABE_GROSS, 0);
const KLEIN = tokensOf(EINGABE_KLEIN, 0);
const FLUSH_FRIST = flushAnfang()[1].text;
const NUTZUNG_ZEILE = "SELECT input_tokens, cost_eur, calls FROM usage WHERE tenant_id = $1";

function runnerOhneFlush(runner) {
  const client = {
    query: async (text, params) => {
      if (text === FLUSH_FRIST) throw new Error("Flush abgelehnt");
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  return { withClient: (fn) => fn(client) };
}

async function zweiteInstanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function zeile(db) {
  return (await db.query(NUTZUNG_ZEILE, [BOOTSTRAP_TENANT_ID])).rows[0];
}

test("Nutzung direkt: eine gebuchte Nutzung steht in der Datenbank, auch wenn das Speichern des Bestands scheitert", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  const a = makePgStore(runnerOhneFlush(runner));
  await a.init();

  a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
  await a.save();

  const gespeichert = await zeile(db);
  assert.equal(Number(gespeichert.input_tokens), EINGABE_GROSS);
  assert.equal(Number(gespeichert.cost_eur), 0.6);
});

test("Nutzung direkt: Instanz B liest die Nutzung von Instanz A ohne Neustart", async (t) => {
  t.mock.method(console, "error", () => {});
  const { runner } = await makePgTestStore();
  const a = await zweiteInstanz(runnerOhneFlush(runner));
  const b = await zweiteInstanz(runner);

  a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
  await a.save();
  assert.equal(await nutzungAuffrischenVon(b.load(), BOOTSTRAP_TENANT_ID), true);

  assert.equal(b.usageOf(BOOTSTRAP_TENANT_ID).costCents, 60);
  assert.equal(b.usageOf(BOOTSTRAP_TENANT_ID).inputTokens, EINGABE_GROSS);
});

test("Nutzung direkt: Instanz B ueberschreibt beim Speichern die Buchung von Instanz A nicht", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await zweiteInstanz(runner);
  const b = await zweiteInstanz(runner);

  a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
  await a.save();
  b.trackUsage(BOOTSTRAP_TENANT_ID, KLEIN, PRICES);
  await b.save();

  const gespeichert = await zeile(db);
  assert.equal(Number(gespeichert.input_tokens), EINGABE_GROSS + EINGABE_KLEIN);
});

test("Nutzung direkt: ein Speichern ohne neue Nutzung schreibt keine Nutzungszeile", async () => {
  const { runner } = await makePgTestStore();
  const schreiben = [];
  const mitschnitt = {
    withClient: (fn) =>
      runner.withClient((echt) =>
        fn({
          query: (text, params) => {
            if (/^\s*UPDATE usage\b/.test(text)) schreiben.push(params);
            return echt.query(text, params);
          },
          exec: echt.exec,
        }),
      ),
  };
  const a = await zweiteInstanz(mitschnitt);

  await a.save();
  a.trackUsage(BOOTSTRAP_TENANT_ID, KLEIN, PRICES);
  await a.save();
  await a.save();

  assert.equal(schreiben.length, 1);
});

test("Nutzung direkt: die Kostendecke sperrt nach der Buchung einer anderen Instanz", async () => {
  const { runner } = await makePgTestStore();
  const a = await zweiteInstanz(runner);
  const b = await zweiteInstanz(runner);
  a.setTenantBudget(BOOTSTRAP_TENANT_ID, { budgetCents: 50, hardCapCents: 50 });
  await a.save();

  assert.equal(b.budgetExceeded(BOOTSTRAP_TENANT_ID, PRICES), false);
  a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
  await a.save();
  await nutzungAuffrischenVon(b.load(), BOOTSTRAP_TENANT_ID);

  assert.equal(b.budgetExceeded(BOOTSTRAP_TENANT_ID, PRICES), true);
});

function mitFehlerBei(runner, muster, anzahl) {
  let verbleibend = anzahl;
  return {
    withClient: (fn) =>
      runner.withClient((echt) =>
        fn({
          query: (text, params) => {
            if (muster.test(text) && verbleibend > 0) {
              verbleibend -= 1;
              throw new Error("Nutzung abgelehnt");
            }
            return echt.query(text, params);
          },
          exec: echt.exec,
        }),
      ),
  };
}

test("Nutzung direkt: ein neuer Mandant bekommt seine Nutzungszeile genau einmal angelegt", async () => {
  const { db, runner } = await makePgTestStore();
  const anlegen = [];
  const mitschnitt = {
    withClient: (fn) =>
      runner.withClient((echt) =>
        fn({
          query: (text, params) => {
            if (/^\s*INSERT INTO usage\b/.test(text)) anlegen.push(params[0]);
            return echt.query(text, params);
          },
          exec: echt.exec,
        }),
      ),
  };
  const a = await zweiteInstanz(mitschnitt);
  a.load().tenants.push({ id: "t_nutzung_neu", status: "active" });

  await a.save();
  await a.save();

  assert.deepEqual(anlegen.filter((kennung) => kennung === "t_nutzung_neu"), ["t_nutzung_neu"]);
  const gespeichert = await db.query("SELECT calls FROM usage WHERE tenant_id = $1", ["t_nutzung_neu"]);
  assert.equal(gespeichert.rows.length, 1);
});

test("Nutzung direkt: scheitert das Schreiben, wird der Grund gemeldet und das naechste Speichern holt die Buchung nach", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { db, runner } = await makePgTestStore();
  const a = await zweiteInstanz(mitFehlerBei(runner, /^\s*UPDATE usage\b/, 2));

  a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
  await a.save();
  assert.equal(Number((await zeile(db)).input_tokens), 0);
  assert.deepEqual(
    meldungen,
    Array(2).fill(["[pg] Nutzung speichern fehlgeschlagen: Nutzung abgelehnt", "[pg] Flush fehlgeschlagen: Nutzung abgelehnt"]).flat(),
  );

  await a.save();
  assert.equal(Number((await zeile(db)).input_tokens), EINGABE_GROSS);
});

test("Nutzung direkt: ist die Datenbank fuer das Schreiben nicht erreichbar, wird der Grund gemeldet", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { db, runner } = await makePgTestStore();
  let verbleibend = 0;
  const a = await zweiteInstanz({
    withClient: (fn) => {
      if (verbleibend > 0) {
        verbleibend -= 1;
        return Promise.reject(new Error("Leitung weg"));
      }
      return runner.withClient(fn);
    },
  });

  a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
  verbleibend = 1;
  await a.save();

  assert.ok(meldungen.includes("[pg] Flush fehlgeschlagen: Leitung weg"));
  await a.save();
  assert.equal(Number((await zeile(db)).input_tokens), EINGABE_GROSS);
});

test("Nutzung direkt: scheitert nur das Schreiben der Nutzung, wirft drainFlushes, und eine Wiederholung gelingt", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  const a = await zweiteInstanz(mitFehlerBei(runner, /^\s*UPDATE usage\b/, 2));

  a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
  await a.save();
  await assert.rejects(() => a.drainFlushes(), /Nutzung abgelehnt/);
  assert.equal(Number((await zeile(db)).input_tokens), 0);

  await a.save();
  await a.drainFlushes();
  assert.equal(Number((await zeile(db)).input_tokens), EINGABE_GROSS);
});

test("Nutzung direkt: ein aus der Datenbank geladener Mandant ohne Nutzung bekommt beim Speichern keine Zeile angelegt", async () => {
  const { db, runner } = await makePgTestStore();
  await db.query("INSERT INTO tenant (id, status, country) VALUES ('t_ohne_nutzung', 'active', 'DE')");
  const anlegen = [];
  const mitschnitt = {
    withClient: (fn) =>
      runner.withClient((echt) =>
        fn({
          query: (text, params) => {
            if (/^\s*INSERT INTO usage\b/.test(text)) anlegen.push(params[0]);
            return echt.query(text, params);
          },
          exec: echt.exec,
        }),
      ),
  };
  const a = await zweiteInstanz(mitschnitt);

  await a.save();

  assert.deepEqual(anlegen.filter((kennung) => kennung === "t_ohne_nutzung"), []);
});
