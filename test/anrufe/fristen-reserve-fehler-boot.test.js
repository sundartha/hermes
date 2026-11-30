import { test } from "node:test";
import assert from "node:assert/strict";
import { waitUntil } from "../helpers.js";
import { fristBootPgStarten } from "./frist-boot-pg-aufbau.mjs";

const MANDANT = "t_reserve_fehler_boot";
const FRIST_MS = 10_000;
const RESERVE_CENTS = 40;
const VERSUCHE_MIT_FEHLER = 3;

const { store, zeile } = await fristBootPgStarten({ mandant: MANDANT });

function beendeterAnrufMitReserve(sid) {
  const call = store.createCall({
    direction: "outbound",
    from: "+4915799990052",
    to: "+4915799990053",
    tenantId: MANDANT,
    provider: "telnyx",
    twilioSid: sid,
    reserveCents: RESERVE_CENTS,
  });
  call.status = "completed";
  store.save();
  return call;
}

async function warteAufLeereFrist(callId) {
  let frist;
  await waitUntil(
    () => {
      zeile(callId).then((gelesen) => {
        frist = gelesen.frist_reserve_at;
      });
      return frist === null;
    },
    { timeoutMs: FRIST_MS },
  );
}

test("Mit Postgres bleibt die Reserve-Frist gesetzt, solange die Freigabe der Reserve scheitert, und wird nach gelungener Freigabe geleert", async (t) => {
  const echt = store.budgetReservierung.freigeben;
  let versuche = 0;
  let scheitert = true;
  t.mock.method(console, "error", () => {});
  store.budgetReservierung.freigeben = async (anfrage) => {
    versuche += 1;
    if (scheitert) throw new Error("datenbank weg");
    return echt(anfrage);
  };
  const { id } = beendeterAnrufMitReserve("CA_reserve_fehler_boot");
  await store.setzeReserveFrist({ callId: id, tenantId: MANDANT, faelligAt: "2026-01-01T00:00:00.000Z" });
  await waitUntil(() => versuche >= VERSUCHE_MIT_FEHLER, { timeoutMs: FRIST_MS });
  assert.notEqual((await zeile(id)).frist_reserve_at, null);
  scheitert = false;
  await warteAufLeereFrist(id);
  assert.ok(versuche > VERSUCHE_MIT_FEHLER);
  assert.equal(store.getCall(id).reserveReleased, true);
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
  const anruf = beendeterAnrufMitReserve("CA_reserve_fehler_zwei");
  await releaseReserve(anruf);
  assert.deepEqual(zeilen, ["[reserve] release: datenbank weg"]);
  await assert.rejects(releaseReserve(anruf, { wirfBeiFehler: true }), /datenbank weg/);
});
