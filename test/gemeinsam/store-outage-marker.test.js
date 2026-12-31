import { test } from "node:test";
import assert from "node:assert/strict";
import { speicherBereiche } from "../../src/store/eingang.js";
import { makePgTestStore } from "../pg-helpers.js";
import { markenLesen } from "./ausfall-speicher.js";

const T0_ISO = "2026-08-27T16:45:00.000Z";
const T0_MS = Date.parse(T0_ISO);
const EINE_MINUTE_ISO = "2026-08-27T16:46:00.000Z";
const EINE_MINUTE_MS = Date.parse(EINE_MINUTE_ISO);

const { store, db } = await makePgTestStore();
const { ausfall } = speicherBereiche(store);
const zeilenZu = async (code) => (await markenLesen(db)).filter((zeile) => zeile.code === code);

test("der erste Claim legt eine neue offene Zeile an", async () => {
  const code = "not-placed:erster";
  await ausfall.notizClaimen({ code, nowMs: T0_MS });
  const marker = await ausfall.offenerMarker({ code });
  assert.equal(marker.code, code);
  assert.equal(marker.firstSeenAt, T0_ISO);
  assert.equal(marker.lastSeenAt, T0_ISO);
  assert.equal(marker.lastAttemptAt, null);
  assert.equal(marker.reportedAt, null);
  assert.equal(marker.deliveredChannels, null);
  assert.equal(marker.closedAt, null);
});

test("ein weiterer Claim aktualisiert lastSeenAt, laesst firstSeenAt unangetastet", async () => {
  const code = "not-placed:zweiter";
  await ausfall.notizClaimen({ code, nowMs: T0_MS });
  await ausfall.notizClaimen({ code, nowMs: EINE_MINUTE_MS });
  const marker = await ausfall.offenerMarker({ code });
  assert.equal(marker.firstSeenAt, T0_ISO);
  assert.equal(marker.lastSeenAt, EINE_MINUTE_ISO);
});

test("ein Versand ohne Kanaele setzt lastAttemptAt, NICHT reportedAt (S3-1)", async () => {
  const code = "not-placed:ohne-kanal";
  await ausfall.alarmVersendet({ code, nowMs: T0_MS, channels: [] });
  const marker = await ausfall.offenerMarker({ code });
  assert.equal(marker.lastAttemptAt, T0_ISO);
  assert.equal(marker.reportedAt, null);
  assert.equal(marker.deliveredChannels, null);
});

test("idempotenz: zweimal claim in derselben Millisekunde erzeugt EINEN Marker, nicht zwei", async () => {
  const code = "not-placed:gleichzeitig";
  await ausfall.notizClaimen({ code, nowMs: T0_MS });
  await ausfall.notizClaimen({ code, nowMs: T0_MS });
  const offene = (await zeilenZu(code)).filter((zeile) => zeile.closedAt === null);
  assert.equal(offene.length, 1);
});

test("Schliessen schliesst die offene Zeile (Historie bleibt stehen)", async () => {
  const code = "not-placed:schliessen";
  await ausfall.notizClaimen({ code, nowMs: T0_MS });
  await ausfall.markerSchliessen({ code, nowMs: EINE_MINUTE_MS });
  assert.equal(await ausfall.offenerMarker({ code }), undefined, "keine offene Zeile mehr");
  const zeilen = await zeilenZu(code);
  assert.equal(zeilen.length, 1, "die Zeile selbst bleibt stehen (Historie)");
  assert.equal(zeilen[0].closedAt, EINE_MINUTE_ISO);
  await ausfall.markerSchliessen({ code, nowMs: EINE_MINUTE_MS + 60_000 });
  assert.equal((await zeilenZu(code))[0].closedAt, EINE_MINUTE_ISO, "ein späteres Schliessen ändert den Zeitpunkt nicht");
});

test("Schliessen ohne offene Zeile -> kein Wurf, keine Zeile", async () => {
  const code = "not-placed:nichts-offen";
  await assert.doesNotReject(ausfall.markerSchliessen({ code, nowMs: T0_MS }));
  assert.deepEqual(await zeilenZu(code), []);
});

test("verschiedene Eimer (codes) sind unabhaengige Marker", async () => {
  await ausfall.notizClaimen({ code: "not-placed:invite-403", nowMs: T0_MS });
  await ausfall.notizClaimen({ code: "not-placed:start-403", nowMs: T0_MS });
  assert.ok(await ausfall.offenerMarker({ code: "not-placed:invite-403" }));
  assert.ok(await ausfall.offenerMarker({ code: "not-placed:start-403" }));
  await ausfall.markerSchliessen({ code: "not-placed:invite-403", nowMs: EINE_MINUTE_MS });
  assert.equal(await ausfall.offenerMarker({ code: "not-placed:invite-403" }), undefined);
  assert.ok(await ausfall.offenerMarker({ code: "not-placed:start-403" }), "der andere Eimer bleibt unberuehrt");
});
