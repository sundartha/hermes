import assert from "node:assert/strict";
import { test } from "node:test";

import { flushAnfang } from "../../src/utils/pg-pool.ts";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

const EINGABE_GROSS = 650_000;
const EINGABE_KLEIN = 1_000;
const TOKENS = tokensOf(EINGABE_GROSS, 0);
const KLEIN = tokensOf(EINGABE_KLEIN, 0);
const FLUSH_FRIST = flushAnfang()[1].text;
const NUTZUNG_ZEILE = "SELECT input_tokens, cost_eur, calls FROM usage WHERE tenant_id = $1";
const BUCHUNG_VERLOREN = `[nutzung] buchung verloren mandant=${BOOTSTRAP_TENANT_ID}`;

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

  await a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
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

  await a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);

  assert.equal((await b.usageOf(BOOTSTRAP_TENANT_ID)).costCents, 60);
  assert.equal((await b.usageOf(BOOTSTRAP_TENANT_ID)).inputTokens, EINGABE_GROSS);
});

test("Nutzung direkt: Instanz B ueberschreibt beim Speichern die Buchung von Instanz A nicht", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await zweiteInstanz(runner);
  const b = await zweiteInstanz(runner);

  await a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES);
  await a.save();
  await b.trackUsage(BOOTSTRAP_TENANT_ID, KLEIN, PRICES);
  await b.save();

  const gespeichert = await zeile(db);
  assert.equal(Number(gespeichert.input_tokens), EINGABE_GROSS + EINGABE_KLEIN);
});

test("Nutzung direkt: ein Speichern nach einer direkten Buchung schreibt die Nutzungszeile nicht noch einmal", async () => {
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
  await a.trackUsage(BOOTSTRAP_TENANT_ID, KLEIN, PRICES);
  await a.save();
  await a.save();

  assert.equal(schreiben.length, 0, "die Buchung steht schon in der Datenbank, das Speichern schreibt sie nicht zurueck");
});

function mitFehlerBei(runner, muster) {
  const lage = { verbleibend: 0 };
  const laeufer = {
    withClient: (fn) =>
      runner.withClient((echt) =>
        fn({
          query: (text, params) => {
            if (muster.test(text) && lage.verbleibend > 0) {
              lage.verbleibend -= 1;
              throw new Error("Nutzung abgelehnt");
            }
            return echt.query(text, params);
          },
          exec: echt.exec,
        }),
      ),
  };
  return { laeufer, lage };
}

test("Nutzung direkt: ein neuer Mandant bekommt seine Nutzungszeile erst mit der ersten Buchung, und zwar genau eine", async () => {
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
  const zeilenVon = async () => (await db.query("SELECT input_tokens FROM usage WHERE tenant_id = $1", ["t_nutzung_neu"])).rows;

  await a.save();
  await a.save();

  assert.deepEqual(anlegen.filter((kennung) => kennung === "t_nutzung_neu"), [], "das Speichern des Bestands legt keine Nutzungszeile an");
  assert.deepEqual(await zeilenVon(), []);
  assert.equal((await a.usageOf("t_nutzung_neu")).inputTokens, 0, "ohne Zeile liest der Mandant eine leere Nutzung");

  await a.trackUsage("t_nutzung_neu", TOKENS, PRICES);
  await a.trackUsage("t_nutzung_neu", KLEIN, PRICES);

  const zeilen = await zeilenVon();
  assert.equal(zeilen.length, 1, "zwei Buchungen nacheinander ergeben genau eine Zeile");
  assert.equal(Number(zeilen[0].input_tokens), EINGABE_GROSS + EINGABE_KLEIN);
});

test("Nutzung direkt: scheitert das Schreiben, lehnt der Speicher die Buchung ab, meldet selbst nichts, und die naechste Buchung zaehlt", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { db, runner } = await makePgTestStore();
  const { laeufer, lage } = mitFehlerBei(runner, /^\s*INSERT INTO usage\b/);
  const a = await zweiteInstanz(laeufer);

  lage.verbleibend = 1;
  await assert.rejects(a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES), "der Speicher lehnt die gescheiterte Buchung ab, der Ausloeser protokolliert");
  assert.equal(Number((await zeile(db))?.input_tokens ?? 0), 0);
  assert.deepEqual(meldungen.filter((meldung) => meldung.startsWith(BUCHUNG_VERLOREN)), [], "den Verlust protokolliert der Ausloeser, nicht der Speicher");

  await a.trackUsage(BOOTSTRAP_TENANT_ID, KLEIN, PRICES);
  assert.equal(Number((await zeile(db)).input_tokens), EINGABE_KLEIN);
});

test("Nutzung direkt: ist die Datenbank fuer das Schreiben nicht erreichbar, lehnt der Speicher die Buchung ab und meldet selbst nichts", async (t) => {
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

  verbleibend = 1;
  await assert.rejects(a.trackUsage(BOOTSTRAP_TENANT_ID, TOKENS, PRICES), /Leitung weg/);

  assert.deepEqual(meldungen.filter((meldung) => meldung.startsWith(BUCHUNG_VERLOREN)), [], "den Verlust protokolliert der Ausloeser, nicht der Speicher");
  await a.trackUsage(BOOTSTRAP_TENANT_ID, KLEIN, PRICES);
  assert.equal(Number((await zeile(db)).input_tokens), EINGABE_KLEIN);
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
