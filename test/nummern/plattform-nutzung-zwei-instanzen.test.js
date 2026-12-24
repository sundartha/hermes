import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const E164 = "+15005550006";
const ZWEITE = "+15005550007";
const ZWECK = "outbound_ani";
const ANDERER_ZWECK = "alert_sms_sender";
const ABFRAGE = "SELECT e164, purpose, released_at IS NULL AS offen FROM platform_number_use ORDER BY e164";
const SAEEN_SQL = `INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id, provider_number_id, bound_at)
  VALUES ($1, $2, $3, 'telnyx', $4, $5, $6)`;

const runnerFuer = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});

async function neueInstanz(db) {
  const store = makePgStoreMitSperre(runnerFuer(db));
  await store.init();
  return store;
}

const binden = (store, e164, { purpose = ZWECK, note = null } = {}) =>
  store.plattformBindungenAbgleichen([{ purpose, e164, provider: "telnyx", tenantId: null, note }]);

const loesen = (store, purpose = ZWECK) => store.plattformBindungenAbgleichen([{ purpose, e164: null, provider: "telnyx" }]);

test("Eine Instanz, die vorher nie gelesen hat, loescht beim Abgleich eines anderen Zwecks die Bindung der anderen nicht", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  await binden(a, E164);
  assert.deepEqual((await db.query(ABFRAGE)).rows, [{ e164: E164, purpose: ZWECK, offen: true }]);
  await binden(b, ZWEITE, { purpose: ANDERER_ZWECK });
  assert.deepEqual((await db.query(ABFRAGE)).rows, [
    { e164: E164, purpose: ZWECK, offen: true },
    { e164: ZWEITE, purpose: ANDERER_ZWECK, offen: true },
  ]);
});

test("Eine neue Bindung und das Schliessen einer Bindung stehen sofort in der Datenbank", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  await binden(a, E164);
  await binden(a, ZWEITE, { purpose: ANDERER_ZWECK });
  assert.deepEqual((await db.query(ABFRAGE)).rows.map((zeile) => zeile.offen), [true, true]);
  await loesen(a);
  assert.deepEqual((await db.query(ABFRAGE)).rows.map((zeile) => [zeile.e164, zeile.offen]), [[E164, false], [ZWEITE, true]]);
});

const alsText = (wert) => (wert instanceof Date ? wert.toISOString() : wert);

const zeileAlsText = (zeile) => Object.fromEntries(Object.entries(zeile).map(([name, wert]) => [name, alsText(wert)]));

const kurzform = (text) => text.trim().split(/\s+/, 2).join(" ");

const aufzeichnenderRunner = (db, { ausfall = null, textZeiten = false } = {}) => {
  const aufgerufen = [];
  const query = async (text, werte) => {
    aufgerufen.push(kurzform(text));
    if (ausfall && text.includes(ausfall)) throw new Error("Schreiben fehlgeschlagen");
    const antwort = await db.query(text, werte);
    if (!textZeiten) return antwort;
    return { ...antwort, rows: antwort.rows.map(zeileAlsText) };
  };
  return { aufgerufen, runner: { withClient: (arbeit) => arbeit({ query, exec: (sql) => db.exec(sql) }) } };
};

test("Der Abgleich schreibt in einer Transaktion", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const { aufgerufen, runner } = aufzeichnenderRunner(db);
  const store = makePgStoreMitSperre(runner);
  await store.init();
  aufgerufen.length = 0;
  await binden(store, E164);
  assert.equal(aufgerufen[0], "BEGIN", aufgerufen.join("|"));
  assert.equal(aufgerufen.at(-1), "COMMIT", aufgerufen.join("|"));
  assert.equal(aufgerufen.filter((zeile) => zeile === "INSERT INTO").length, 1, aufgerufen.join("|"));
});

test("Scheitert das Schreiben einer Bindung, wird zurueckgerollt und der Fehler weitergegeben", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const { aufgerufen, runner } = aufzeichnenderRunner(db, { ausfall: "INSERT INTO platform_number_use" });
  const store = makePgStoreMitSperre(runner);
  await store.init();
  aufgerufen.length = 0;
  await assert.rejects(binden(store, E164), /Schreiben fehlgeschlagen/);
  assert.equal(aufgerufen[0], "BEGIN", aufgerufen.join("|"));
  assert.equal(aufgerufen.at(-1), "ROLLBACK", aufgerufen.join("|"));
  assert.deepEqual((await db.query(ABFRAGE)).rows, []);
});

test("Zeiten, die die Datenbank als Text liefert, bleiben beim Lesen und Schliessen unveraendert", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const { runner } = aufzeichnenderRunner(db, { textZeiten: true });
  const b = makePgStoreMitSperre(runner);
  await b.init();
  await db.query(SAEEN_SQL, [`pnu_${E164}`, E164, ZWECK, "t_text", null, "2026-11-21T10:00:00.000Z"]);
  const [gelesen] = await b.plattformBindungenLesen();
  assert.equal(gelesen.boundAt, "2026-11-21T10:00:00.000Z");
  const [geschlossen] = await b.eigenePlattformBindungenSchliessen({ e164: E164, tenantId: "t_text" });
  assert.equal(typeof geschlossen.releasedAt, "string");
  assert.ok(!Number.isNaN(Date.parse(geschlossen.releasedAt)), geschlossen.releasedAt);
});

test("Lesen liefert die Bindung der anderen Instanz neben der eigenen", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  await binden(b, E164);
  await binden(a, ZWEITE, { purpose: ANDERER_ZWECK });
  assert.deepEqual((await b.plattformBindungenLesen()).map((bindung) => bindung.e164).sort(), [E164, ZWEITE]);
});

test("Eine Bindung, die Instanz A geschlossen hat, liest Instanz B nicht mehr als offen", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  await binden(b, E164);
  assert.equal((await b.plattformBindungenLesen()).length, 1);
  await loesen(a);
  assert.deepEqual(await b.plattformBindungenLesen(), []);
});

test("Die Notiz einer Bindung steht nach dem Abgleich in der Datenbank", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  await binden(a, E164, { note: "Testnotiz" });
  assert.deepEqual((await db.query("SELECT note FROM platform_number_use")).rows, [{ note: "Testnotiz" }]);
});

test("Eine geschlossene Bindung derselben Nummer neben einer offenen bleibt mit Freigabezeit gespeichert", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  await binden(a, E164);
  await loesen(b);
  await binden(a, E164);
  const zeilen = (await db.query("SELECT released_at FROM platform_number_use WHERE e164 = $1 ORDER BY released_at NULLS LAST", [E164])).rows;
  assert.equal(zeilen.length, 2);
  assert.ok(zeilen[0].released_at, "die geschlossene hat eine Freigabezeit");
  assert.equal(zeilen[1].released_at, null);
});

test("Die Anbieter-Kennung einer Bindung steht in der Tabelle und kommt beim Lesen auf der anderen Instanz zurueck", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const b = await neueInstanz(db);
  await db.query(SAEEN_SQL, [`pnu_${E164}`, E164, ZWECK, "t_1", "pn_123", "2026-11-21T10:00:00.000Z"]);
  const [gelesen] = await b.plattformBindungenLesen();
  assert.equal(gelesen.providerNumberId, "pn_123");
  assert.equal(gelesen.tenantId, "t_1");
});
