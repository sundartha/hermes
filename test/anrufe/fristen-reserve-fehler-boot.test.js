import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { pgliteAenderungen } from "../gemeinsam/pglite-instanz.js";
import { fristBootPgStarten } from "./frist-boot-pg-aufbau.mjs";

const MANDANT = "t_reserve_fehler_boot";
const ZEITGRENZE_MS = 120_000;
const RESERVE_CENTS = 40;
const VERSUCHE_MIT_FEHLER = 3;

const { store, db, zeile } = await fristBootPgStarten({ mandant: MANDANT });
const { warteBis } = await import("../pg-helpers.js");

const offeneReserven = (callId) =>
  db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    const { rows } = await tx.query("SELECT cents FROM budget_reservierung WHERE call_id = $1", [callId]);
    return rows;
  });

async function beendeterAnrufMitReserve(sid) {
  const call = store.createCall({
    direction: "outbound",
    from: "+4915799990052",
    to: "+4915799990053",
    tenantId: MANDANT,
    provider: "telnyx",
    twilioSid: sid,
    reserveCents: RESERVE_CENTS,
  });
  await store.persistCall(call.id);
  await store.endCallRecord(call.id, "completed");
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    await tx.query("INSERT INTO budget_reservierung (call_id, tenant_id, cents, ablauf_um) VALUES ($1, $2, $3, now() + interval '1 hour')", [call.id, MANDANT, RESERVE_CENTS]);
  });
  return call;
}

test("Mit Postgres bleibt die Reserve-Frist gesetzt, solange die Freigabe der Reserve scheitert, und wird nach gelungener Freigabe geleert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const echt = store.budgetReservierung.freigeben;
  let versuche = 0;
  const freigaben = new EventEmitter();
  let scheitert = true;
  t.mock.method(console, "error", () => {});
  store.budgetReservierung.freigeben = async (anfrage) => {
    versuche += 1;
    freigaben.emit("aenderung");
    if (scheitert) throw new Error("datenbank weg");
    return echt(anfrage);
  };
  const { id } = await beendeterAnrufMitReserve("CA_reserve_fehler_boot");
  await store.setzeReserveFrist({ callId: id, tenantId: MANDANT, faelligAt: "2026-01-01T00:00:00.000Z" });
  await warteBis(t, { quellen: [freigaben] }, () => versuche >= VERSUCHE_MIT_FEHLER);
  assert.notEqual((await zeile(id)).frist_reserve_at, null);
  scheitert = false;
  await warteBis(t, { quellen: [pgliteAenderungen] }, async () => (await zeile(id)).frist_reserve_at === null);
  assert.ok(versuche > VERSUCHE_MIT_FEHLER);
  assert.deepEqual(await offeneReserven(id), [], "nach gelungener Freigabe steht keine Reserve des Anrufs mehr in budget_reservierung");
});

test("Mit Postgres bleibt das Anrufende fehlertolerant: scheitert die Freigabe, loggt releaseReserve ohne Option und wirft nicht", async (t) => {
  const { makeCallFinish } = await import("../../src/telephony/call-finish.ts");
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));
  const { releaseReserve } = makeCallFinish({
    store,
    budgetReservierung: {
      freigeben: async () => {
        throw new Error("datenbank weg");
      },
    },
  });
  const anruf = await beendeterAnrufMitReserve("CA_reserve_fehler_zwei");
  await releaseReserve(anruf);
  assert.deepEqual(zeilen, ["[reserve] release: datenbank weg"]);
  await assert.rejects(releaseReserve(anruf, { wirfBeiFehler: true }), /datenbank weg/);
});
