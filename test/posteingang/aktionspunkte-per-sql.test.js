import { test, mock } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { makePgStore, BOOTSTRAP_TENANT_ID, makePgTestStore, legeMandantAn, warteBis } from "../pg-helpers.js";
import { aufgabenAmAnruf } from "../gemeinsam/aufgaben-am-anruf.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";

const FREMDER_KUNDE = "t_fremd_aufgaben";
const FRIST_TAGE = 30;
const MS_JE_TAG = 86_400_000;
const ZEITGRENZE_MS = 120_000;
const WARTENDE_SQL = `SELECT count(DISTINCT pid)::int AS anzahl FROM pg_locks
  WHERE NOT granted AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())`;

function mitSchreibfehler(runner, trifft) {
  return {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: async (text, werte) => {
            const antwort = await client.query(text, werte);
            if (trifft(text)) throw new Error("Schreibfehler");
            return antwort;
          },
        }),
      ),
  };
}

function ohneAnrufSchreiben(runner, sperre) {
  const client = {
    query: async (text, params) => {
      if (sperre.aktiv && text.includes("INSERT INTO call\n")) throw new Error("Anruf abgelehnt");
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  return { withClient: (fn) => fn(client) };
}

async function storeMitNochNieGeschriebenemAnruf() {
  const { db, runner } = await makePgTestStore();
  const sperre = { aktiv: true };
  const store = makePgStore(ohneAnrufSchreiben(runner, sperre));
  await store.init();
  const meldung = mock.method(console, "error", () => {});
  const call = store.createCall({ direction: "inbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await Promise.allSettled([store.schreibvorgaengeAbwarten()]);
  meldung.mock.restore();
  return { store, db, call, sperre };
}

async function zweiInstanzen() {
  const { store: a, db, runner } = await makePgTestStore();
  const call = a.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(call.id);
  const b = makePgStore(runner);
  await b.init();
  return { a, b, db, runner, callId: call.id };
}

async function instanzMitEigenemPool(t, adresse) {
  const pool = new pg.Pool({ connectionString: adresse });
  pool.on("error", () => {});
  t.after(() => pool.end());
  const store = makePgStore({
    withClient: async (arbeit) => {
      const client = await pool.connect();
      try {
        return await arbeit({ query: (text, werte) => client.query(text, werte), exec: (text) => client.query(text) });
      } finally {
        client.release();
      }
    },
  });
  await store.init();
  return store;
}

const zeilen = async (db, callId) =>
  (await db.query(`SELECT tenant_id, text, type, done FROM action_item WHERE call_id = $1 ORDER BY seq`, [callId])).rows;

test("Zwei Instanzen legen gleichzeitig Aktionspunkte fuer denselben Anruf an: beide stehen in action_item", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  const [ra, rb] = await Promise.all([
    a.addActionItem(callId, "Rueckruf bei Meier", "todo"),
    b.addActionItem(callId, "Termin am Montag", "appointment"),
  ]);
  assert.equal(ra.duplicate, false);
  assert.equal(rb.duplicate, false);
  const gespeichert = (await zeilen(db, callId)).sort((links, rechts) => links.text.localeCompare(rechts.text));
  assert.deepEqual(gespeichert, [
    { tenant_id: BOOTSTRAP_TENANT_ID, text: "Rueckruf bei Meier", type: "todo", done: false },
    { tenant_id: BOOTSTRAP_TENANT_ID, text: "Termin am Montag", type: "appointment", done: false },
  ]);
});

test("Legen zwei Instanzen dieselbe Aufgabe gleichzeitig an, steht sie genau einmal da und der zweite Aufruf meldet ein Duplikat", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await echteDatenbank(t);
  if (!datenbank) return;
  const a = await instanzMitEigenemPool(t, datenbank.adresse);
  const b = await instanzMitEigenemPool(t, datenbank.adresse);
  const sperren = await sperrAenderungen(t, datenbank.adresse);
  const db = await datenbank.verbinden();
  const call = a.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.persistCall(call.id);

  await db.query("BEGIN");
  await db.query("LOCK TABLE action_item IN SHARE ROW EXCLUSIVE MODE");
  const anlegen = Promise.all([a, b].map((store) => store.addActionItem(call.id, "Rueckruf bei Meier", "todo")));
  await warteBis(t, { quellen: [sperren] }, async () => {
    const { rows } = await db.query(WARTENDE_SQL);
    return rows[0].anzahl === 2;
  });
  await db.query("COMMIT");
  const ergebnisse = await anlegen;

  assert.deepEqual((await zeilen(db, call.id)).map((zeile) => zeile.text), ["Rueckruf bei Meier"]);
  assert.deepEqual(ergebnisse.map((ergebnis) => ergebnis.duplicate).sort(), [false, true]);
});

test("Derselbe Text nach Normalisierung gilt auf der anderen Instanz als Duplikat und legt keine zweite Zeile an", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  const erster = await a.addActionItem(callId, "Rueckruf bei Meier", "todo");
  const zweiter = await b.addActionItem(callId, "  rueckruf   bei MEIER. ", "todo");
  assert.equal(zweiter.duplicate, true);
  assert.equal(zweiter.item.id, erster.item.id);
  assert.equal((await zeilen(db, callId)).length, 1);
});

test("Instanz B liest den Aktionspunkt von Instanz A sofort, neueste zuerst, ohne Neustart", async () => {
  const { a, b, callId } = await zweiInstanzen();
  await a.addActionItem(callId, "Erster", "todo");
  await a.addActionItem(callId, "Zweiter", "todo");
  await b.addActionItem(callId, "Dritter", "todo");
  const gelesen = await aufgabenAmAnruf(b, callId);
  assert.deepEqual(gelesen.map((punkt) => punkt.text), ["Dritter", "Zweiter", "Erster"]);
  assert.deepEqual(Object.keys(gelesen[0]).sort(), ["callId", "createdAt", "done", "id", "text", "type"]);
  assert.equal(gelesen[0].callId, callId);
  assert.equal(gelesen[0].done, false);
});

test("Ein Aktionspunkt gehoert dem Mandanten der Anrufzeile", async () => {
  const { a, db, callId } = await zweiInstanzen();
  await a.addActionItem(callId, "Eigener", "todo");
  const rows = (await db.query(`SELECT a.tenant_id AS punkt, c.tenant_id AS anruf FROM action_item a JOIN call c ON c.id = a.call_id`)).rows;
  assert.deepEqual(rows, [{ punkt: BOOTSTRAP_TENANT_ID, anruf: BOOTSTRAP_TENANT_ID }]);
});

test("Ein fremder Kunde und eine unbekannte Kennung haken keine Aufgabe ab, der eigene Kunde schon", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  await legeMandantAn(a, FREMDER_KUNDE);
  const { item } = await a.addActionItem(callId, "Unterlagen schicken", "todo");
  const erledigt = async () => (await zeilen(db, callId)).map((zeile) => zeile.done);

  assert.equal(await b.toggleActionItem(FREMDER_KUNDE, item.id), null);
  assert.equal(await b.toggleActionItem(BOOTSTRAP_TENANT_ID, "ai_gibt_es_nicht"), null);
  assert.deepEqual(await erledigt(), [false]);

  assert.equal((await b.toggleActionItem(BOOTSTRAP_TENANT_ID, item.id))?.id, item.id);
  assert.deepEqual(await erledigt(), [true]);
});

test("Scheitert das Anlegen einer Aufgabe nach dem Einfuegen, kommt der Fehler an, keine Aufgabe bleibt stehen, und die naechste laesst sich anlegen", async () => {
  const { a, db, runner, callId } = await zweiInstanzen();
  const kaputt = makePgStore(mitSchreibfehler(runner, (text) => text.includes("INSERT INTO action_item") && text.includes("RETURNING")));
  await kaputt.init();
  await assert.rejects(() => kaputt.addActionItem(callId, "Geht nicht", "todo"), /Schreibfehler/);
  assert.deepEqual(await aufgabenAmAnruf(kaputt, callId), []);
  assert.deepEqual((await kaputt.leseCall(callId)).actionItemIds, []);
  assert.deepEqual(await zeilen(db, callId), []);
  assert.equal((await a.addActionItem(callId, "Danach", "todo")).duplicate, false);
});

test("Eine angelegte Aufgabe bleibt gespeichert, wenn die Verbindung danach zurueckgesetzt wird", async () => {
  const { a, db, callId } = await zweiInstanzen();
  await a.addActionItem(callId, "Gut", "todo");
  await db.exec("ROLLBACK");
  assert.deepEqual((await zeilen(db, callId)).map((zeile) => zeile.text), ["Gut"]);
});

test("Anruf noch nicht in der Datenbank: es entsteht kein Aktionspunkt", async () => {
  const { store, db, call } = await storeMitNochNieGeschriebenemAnruf();
  assert.equal(await store.addActionItem(call.id, "Noch im Spiegel", "todo"), null);
  assert.deepEqual((await db.query(`SELECT id FROM action_item`)).rows, []);
});

test("Eine unbekannte Anrufkennung legt keinen Eintrag an", async () => {
  const { store, db } = await makePgTestStore();
  assert.equal(await store.addActionItem("call_unbekannt", "Text", "todo"), null);
  assert.deepEqual((await db.query(`SELECT id FROM action_item`)).rows, []);
});

test("Die Mandanten-Loeschung entfernt auch Aktionspunkte, die nur eine andere Instanz kennt", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  await a.addActionItem(callId, "Nummer +4915112345678 anrufen", "todo");
  const removed = await b.eraseTenantData(BOOTSTRAP_TENANT_ID);
  assert.equal(removed.calls, 1);
  assert.deepEqual((await db.query(`SELECT id FROM action_item`)).rows, []);
});

test("Die Aufbewahrung loescht abgelaufene Aktionspunkte, ob offen oder erledigt, auch fremde, und laesst frische stehen", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  const alt = new Date(Date.now() - 2 * FRIST_TAGE * MS_JE_TAG).toISOString();
  const frisch = new Date().toISOString();
  const einfuegen = (id, done, zeit) =>
    db.query(
      `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at) VALUES ($1,$2,$3,$1,'todo',$4,$5)`,
      [id, BOOTSTRAP_TENANT_ID, callId, done, zeit],
    );
  await einfuegen("ai_alt_erledigt", true, alt);
  await einfuegen("ai_alt_offen", false, alt);
  await einfuegen("ai_frisch_erledigt", true, frisch);
  await einfuegen("ai_frisch_offen", false, frisch);
  await a.pruneOldData(FRIST_TAGE, FRIST_TAGE);
  const ids = (await db.query(`SELECT id FROM action_item ORDER BY id`)).rows.map((z) => z.id);
  assert.deepEqual(ids, ["ai_frisch_erledigt", "ai_frisch_offen"]);
  await b.pruneOldData(0, FRIST_TAGE);
  assert.equal((await db.query(`SELECT id FROM action_item`)).rows.length, 2);
});

test("Zweimal derselbe Text auf derselben Instanz: das Duplikat wird ohne zweites Schreiben gemeldet und der erste Eintrag bleibt", async () => {
  const { a, db, runner, callId } = await zweiInstanzen();
  let kaputt = false;
  const b = makePgStore(mitSchreibfehler(runner, (text) => kaputt && /INSERT INTO action_item/.test(text)));
  await b.init();
  const erster = await b.addActionItem(callId, "Rueckruf bei Meier", "todo");
  kaputt = true;
  const zweiter = await b.addActionItem(callId, "Rueckruf bei Meier", "todo");
  assert.equal(zweiter.duplicate, true);
  assert.equal(zweiter.item.id, erster.item.id);
  assert.deepEqual((await aufgabenAmAnruf(b, callId)).map((punkt) => punkt.text), ["Rueckruf bei Meier"]);
  assert.equal((await zeilen(db, callId)).length, 1);
  assert.equal((await aufgabenAmAnruf(a, callId)).length, 1);
});

test("Ohne Angabe der Art wird der Aktionspunkt als todo geschrieben", async () => {
  const { a, db, callId } = await zweiInstanzen();
  await a.addActionItem(callId, "Ohne Art");
  assert.deepEqual((await zeilen(db, callId)).map((z) => z.type), ["todo"]);
});

test("Ein per SQL angelegter Aktionspunkt loest kein zusaetzliches Speichern des Anrufs aus", async () => {
  const { runner, callId } = await zweiInstanzen();
  const protokoll = [];
  const mitProtokoll = (client) => ({ ...client, query: (text, werte) => (protokoll.push(text), client.query(text, werte)) });
  const store = makePgStore({ withClient: (arbeit) => runner.withClient((client) => arbeit(mitProtokoll(client))) });
  await store.init();
  const vorher = protokoll.length;
  await store.addActionItem(callId, "Nur die Zeile", "todo");
  await store.schreibvorgaengeAbwarten();
  const danach = protokoll.slice(vorher);
  assert.equal(danach.some((text) => text.includes("INSERT INTO action_item")), true);
  assert.equal(danach.some((text) => text.includes("INSERT INTO call")), false);
});

test("Fehlt die Anrufzeile in der Datenbank, loest der Aktionspunkt kein Speichern des Anrufs aus", async () => {
  const { store, db, call, sperre } = await storeMitNochNieGeschriebenemAnruf();
  await store.addActionItem(call.id, "Zeile fehlt", "todo");
  sperre.aktiv = false;
  await assert.rejects(() => store.persistCall(call.id), /Anruf abgelehnt/, "das abgelehnte Anlegen meldet persistCall");
  await Promise.allSettled([store.schreibvorgaengeAbwarten()]);
  assert.equal((await db.query(`SELECT id FROM call WHERE id = $1`, [call.id])).rows.length, 0);
});
