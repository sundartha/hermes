import { test } from "node:test";
import assert from "node:assert/strict";
import { speicherBereiche } from "../../src/store/eingang.js";
import { makePgTestStore } from "../pg-helpers.js";
import { markenLesen } from "./ausfall-speicher.js";

const BUCKET = "not-placed:invite-403";
const T0_ISO = "2026-08-27T16:45:00.000Z";
const T0_MS = Date.parse(T0_ISO);
const EINE_MINUTE_ISO = "2026-08-27T16:46:00.000Z";
const EINE_MINUTE_MS = Date.parse(EINE_MINUTE_ISO);

async function marken() {
  const { store, db } = await makePgTestStore();
  return { ausfall: speicherBereiche(store).ausfall, alle: () => markenLesen(db) };
}

test("keine offene Zeile -> undefined", async () => {
  const { ausfall } = await marken();
  assert.equal(await ausfall.offenerMarker({ code: BUCKET }), undefined);
});

test("der erste Claim legt eine neue offene Zeile an", async () => {
  const { ausfall } = await marken();
  await ausfall.notizClaimen({ code: BUCKET, nowMs: T0_MS });
  const marker = await ausfall.offenerMarker({ code: BUCKET });
  assert.equal(marker.code, BUCKET);
  assert.equal(marker.firstSeenAt, T0_ISO);
  assert.equal(marker.lastSeenAt, T0_ISO);
  assert.equal(marker.lastAttemptAt, null);
  assert.equal(marker.reportedAt, null);
  assert.equal(marker.deliveredChannels, null);
  assert.equal(marker.closedAt, null);
});

test("ein weiterer Claim aktualisiert lastSeenAt, laesst firstSeenAt unangetastet", async () => {
  const { ausfall } = await marken();
  await ausfall.notizClaimen({ code: BUCKET, nowMs: T0_MS });
  await ausfall.notizClaimen({ code: BUCKET, nowMs: EINE_MINUTE_MS });
  const marker = await ausfall.offenerMarker({ code: BUCKET });
  assert.equal(marker.firstSeenAt, T0_ISO);
  assert.equal(marker.lastSeenAt, EINE_MINUTE_ISO);
});

test("ein Versand ohne Kanaele setzt lastAttemptAt, NICHT reportedAt (S3-1)", async () => {
  const { ausfall } = await marken();
  await ausfall.alarmVersendet({ code: BUCKET, nowMs: T0_MS, channels: [] });
  const marker = await ausfall.offenerMarker({ code: BUCKET });
  assert.equal(marker.lastAttemptAt, T0_ISO);
  assert.equal(marker.reportedAt, null);
  assert.equal(marker.deliveredChannels, null);
});

test("ein Versand mit Kanal setzt reportedAt + deliveredChannels (S3-2)", async () => {
  const { ausfall } = await marken();
  await ausfall.alarmVersendet({ code: BUCKET, nowMs: T0_MS, channels: ["mail"] });
  const marker = await ausfall.offenerMarker({ code: BUCKET });
  assert.equal(marker.reportedAt, T0_ISO);
  assert.equal(marker.deliveredChannels, "mail");
});

test("idempotenz: zweimal claim in derselben Millisekunde erzeugt EINEN Marker, nicht zwei", async () => {
  const { ausfall, alle } = await marken();
  await ausfall.notizClaimen({ code: BUCKET, nowMs: T0_MS });
  await ausfall.notizClaimen({ code: BUCKET, nowMs: T0_MS });
  const offene = (await alle()).filter((alert) => alert.code === BUCKET && alert.closedAt === null);
  assert.equal(offene.length, 1);
});

test("Schliessen schliesst die offene Zeile (Historie bleibt stehen)", async () => {
  const { ausfall, alle } = await marken();
  await ausfall.notizClaimen({ code: BUCKET, nowMs: T0_MS });
  await ausfall.markerSchliessen({ code: BUCKET, nowMs: EINE_MINUTE_MS });
  assert.equal(await ausfall.offenerMarker({ code: BUCKET }), undefined, "keine offene Zeile mehr");
  const zeilen = await alle();
  assert.equal(zeilen.length, 1, "die Zeile selbst bleibt stehen (Historie)");
  assert.equal(zeilen[0].closedAt, EINE_MINUTE_ISO);
});

test("Schliessen ohne offene Zeile -> kein Wurf, keine Zeile", async () => {
  const { ausfall, alle } = await marken();
  await assert.doesNotReject(ausfall.markerSchliessen({ code: BUCKET, nowMs: T0_MS }));
  assert.deepEqual(await alle(), []);
});

test("ein Claim NACH dem Schliessen legt eine NEUE offene Zeile an", async () => {
  const { ausfall, alle } = await marken();
  await ausfall.notizClaimen({ code: BUCKET, nowMs: T0_MS });
  await ausfall.markerSchliessen({ code: BUCKET, nowMs: EINE_MINUTE_MS });
  await ausfall.notizClaimen({ code: BUCKET, nowMs: EINE_MINUTE_MS });
  assert.equal((await ausfall.offenerMarker({ code: BUCKET })).closedAt, null);
  const ERWARTETE_ZEILEN = 2;
  assert.equal((await alle()).length, ERWARTETE_ZEILEN, "zwei Zeilen: die geschlossene Historie + die neue offene");
});

test("verschiedene Eimer (codes) sind unabhaengige Marker", async () => {
  const { ausfall } = await marken();
  await ausfall.notizClaimen({ code: "not-placed:invite-403", nowMs: T0_MS });
  await ausfall.notizClaimen({ code: "not-placed:start-403", nowMs: T0_MS });
  assert.ok(await ausfall.offenerMarker({ code: "not-placed:invite-403" }));
  assert.ok(await ausfall.offenerMarker({ code: "not-placed:start-403" }));
  await ausfall.markerSchliessen({ code: "not-placed:invite-403", nowMs: EINE_MINUTE_MS });
  assert.equal(await ausfall.offenerMarker({ code: "not-placed:invite-403" }), undefined);
  assert.ok(await ausfall.offenerMarker({ code: "not-placed:start-403" }), "der andere Eimer bleibt unberuehrt");
});

test("neue Zeilen tragen die Kennung otg_", async () => {
  const { ausfall } = await marken();
  await ausfall.notizClaimen({ code: BUCKET, nowMs: T0_MS });
  assert.ok((await ausfall.offenerMarker({ code: BUCKET })).id.startsWith("otg_"));
});

test("ein Versand ueber mehrere Kanaele verbindet sie mit Komma", async () => {
  const { ausfall } = await marken();
  await ausfall.alarmVersendet({ code: BUCKET, nowMs: T0_MS, channels: ["mail", "sms"] });
  const marker = await ausfall.offenerMarker({ code: BUCKET });
  assert.equal(marker.reportedAt, T0_ISO);
  assert.equal(marker.deliveredChannels, "mail,sms");
});
