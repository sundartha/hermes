import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, pgliteAlsRolleOhneSuperuser, schemaMitStartdatenAnlegen, starteHermesAufPglite } from "../pg-helpers.js";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const FRIST_TAGE = 30;
const TAG_MS = 86_400_000;
const ZEITGRENZE_MS = 180_000;
const KUNDE = "t_offene_aufgaben";
const ZWEITER_KUNDE = "t_offene_aufgaben_zwei";
const UMSTELLUNG = "_offene_aufgaben_aufbewahren";
const vorTagen = (tage) => new Date(jetztMs() - tage * TAG_MS).toISOString();

const laeuferFuer = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});

async function imKunden(db, tenantId, { sql, werte }) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
  const { rows } = await db.query(sql, werte);
  await db.query("COMMIT");
  return rows;
}

const kundeAnlegen = (db, id) =>
  imKunden(db, id, { sql: "INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", werte: [id] });

const aufgabeAnlegen = (db, tenantId, { id, done = false, createdAt }) =>
  imKunden(db, tenantId, {
    sql: "INSERT INTO action_item (id, tenant_id, text, type, done, created_at) VALUES ($1, $2, 'Rückruf', 'todo', $3, $4)",
    werte: [id, tenantId, done, createdAt],
  });

const aufgabenVon = async (db, tenantId) =>
  (await imKunden(db, tenantId, { sql: "SELECT id FROM action_item ORDER BY id" })).map((zeile) => zeile.id);

async function aufbewahrungslauf(store) {
  const { actionItems } = await store.pruneOldData(FRIST_TAGE, FRIST_TAGE, FRIST_TAGE);
  await store.drainFlushes();
  return actionItems;
}

test("Aufbewahrung im laufenden Dienst: 40 Tage alte Aufgaben sind bei jedem Kunden weg, auch offene, und list_action_items nennt nur noch die frische", { timeout: ZEITGRENZE_MS }, async (t) => {
  const kunden = [BOOTSTRAP_TENANT_ID, ZWEITER_KUNDE];
  const gebliebenerAnruf = (tenantId) =>
    seedCall({ id: `call_${tenantId}`, tenantId, status: "completed", startedAt: vorTagen(1), endedAt: vorTagen(1) });
  const aufgabe = (tenantId, { art, zustand, tage }) => ({
    id: `ai_${art}_${zustand}_${tenantId}`,
    callId: `call_${tenantId}`,
    text: `${art} ${zustand}`,
    type: "todo",
    done: zustand === "erledigt",
    createdAt: vorTagen(tage),
  });
  const srv = await starteHermesAufPglite({
    env: { RETENTION_DAYS: String(FRIST_TAGE) },
    seed: seedState({
      tenants: [{ id: ZWEITER_KUNDE, status: "active", ownerName: "Zweiter Kunde", kycLevel: "card" }],
      calls: kunden.map(gebliebenerAnruf),
      actionItems: kunden.flatMap((id) => [
        aufgabe(id, { art: "alt", zustand: "offen", tage: 40 }),
        aufgabe(id, { art: "alt", zustand: "erledigt", tage: 40 }),
        aufgabe(id, { art: "frisch", zustand: "offen", tage: 1 }),
      ]),
    }),
  });
  try {
    await srv.warteBis(t, () => srv.stdout.includes("[retention] geloescht"));

    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("list_action_items")));
    const liste = antwort.content.map((teil) => teil.text).join("\n");
    assert.match(liste, /frisch offen/, "die Aufgabe von gestern steht weiter in der Liste");
    assert.doesNotMatch(liste, /alt offen/, "die offene Aufgabe von vor 40 Tagen steht noch in der Liste");

    const zweiter = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: { "x-internal-tenant": ZWEITER_KUNDE } });
    assert.deepEqual((await zweiter.json()).actionItems.map((punkt) => punkt.text), ["frisch offen"], "Aufgaben des zweiten Kunden");

    const { rows } = await srv.sql("SELECT id FROM action_item ORDER BY id");
    assert.deepEqual(rows.map((zeile) => zeile.id), kunden.map((id) => `ai_frisch_offen_${id}`).sort(), "Aufgaben in der Datenbank");
  } finally {
    await srv.stop();
  }
});

test("Aufbewahrung nach der Umstellung: der erste Lauf löscht eine alte offene Aufgabe auch bei einem Kunden, den bisher kein Lauf besucht hat", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await schemaMitStartdatenAnlegen(db);
  for (const id of [KUNDE, ZWEITER_KUNDE]) await kundeAnlegen(db, id);
  await aufgabeAnlegen(db, KUNDE, { id: "ai_altbestand", createdAt: vorTagen(40) });
  await aufgabeAnlegen(db, ZWEITER_KUNDE, { id: "ai_frisch", createdAt: vorTagen(10) });
  await db.query("DELETE FROM mandant_arbeit");
  await db.query("DELETE FROM schema_migrations WHERE right(name, length($1)) = $1", [UMSTELLUNG]);
  await schemaMitStartdatenAnlegen(db);

  const store = makePgStore(laeuferFuer(db));
  await store.init();

  assert.equal(await aufbewahrungslauf(store), 1, `gelöschte Aufgaben im ersten Lauf, nachdem die Migration <zeitpunkt>${UMSTELLUNG} alle Kunden vorgemerkt hat`);
  assert.deepEqual(await aufgabenVon(db, KUNDE), []);
  assert.deepEqual(await aufgabenVon(db, ZWEITER_KUNDE), ["ai_frisch"], "die 10 Tage alte Aufgabe bleibt");
});

test("Aufbewahrung: eine offene und eine erledigte Aufgabe bleiben bis genau 30 Tage und verschwinden danach", async () => {
  steuereTestUhr({ art: "anhalten" });
  const zeitVergeht = (ms) => steuereTestUhr({ art: "vorstellen", ms });
  const db = await pgliteAlsRolleOhneSuperuser();
  const store = makePgStore(laeuferFuer(db));
  await store.init();
  await kundeAnlegen(db, KUNDE);
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: "+4915112348557", tenantId: KUNDE, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.addActionItem(call.id, "Rückruf vereinbaren", "todo");
  const { item: erledigt } = await store.addActionItem(call.id, "Unterlagen senden", "todo");
  await store.toggleActionItem(KUNDE, erledigt.id);

  assert.equal(await aufbewahrungslauf(store), 0, "frische Aufgaben bleiben");
  zeitVergeht(FRIST_TAGE * TAG_MS);
  assert.equal(await aufbewahrungslauf(store), 0, "genau an der Grenze bleiben beide");
  assert.equal((await aufgabenVon(db, KUNDE)).length, 2);

  zeitVergeht(1);
  assert.equal(await aufbewahrungslauf(store), 2, "1 ms nach der Grenze sind beide abgelaufen");
  assert.deepEqual(await aufgabenVon(db, KUNDE), []);
});

test("Aufbewahrung: lässt ein Lauf eine jüngere offene Aufgabe stehen, löscht ein späterer Lauf sie nach ihren 30 Tagen, ohne dass der Kunde noch etwas tut", async () => {
  steuereTestUhr({ art: "anhalten" });
  const db = await pgliteAlsRolleOhneSuperuser();
  const store = makePgStore(laeuferFuer(db));
  await store.init();
  await kundeAnlegen(db, KUNDE);
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: "+4915112348557", tenantId: KUNDE, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.addActionItem(call.id, "Rückruf vereinbaren", "todo");
  await store.addNotification("Anruf beendet", "Bitte ansehen", call.id);
  steuereTestUhr({ art: "vorstellen", ms: 5 * TAG_MS });
  await store.addActionItem(call.id, "Unterlagen senden", "todo");

  steuereTestUhr({ art: "vorstellen", ms: (FRIST_TAGE - 4) * TAG_MS });
  assert.equal(await aufbewahrungslauf(store), 1, "nach 31 Tagen ist nur die ältere Aufgabe abgelaufen");
  assert.equal((await aufgabenVon(db, KUNDE)).length, 1, "die 26 Tage alte Aufgabe bleibt");
  steuereTestUhr({ art: "vorstellen", ms: 5 * TAG_MS });
  assert.equal(await aufbewahrungslauf(store), 1, "fünf Tage später ist auch die zweite abgelaufen");
  assert.deepEqual(await aufgabenVon(db, KUNDE), []);
});
