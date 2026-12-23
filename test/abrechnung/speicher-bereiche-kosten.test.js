import assert from "node:assert/strict";
import { test } from "node:test";

import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { ausfallSpeicher } from "../gemeinsam/ausfall-speicher.js";

const {
  speicher: { speicherBereiche },
} = await oeffneFassadeAufPglite();

function marker(code, felder = {}) {
  return {
    id: `otg_${code}`, code, firstSeenAt: "2026-11-14T08:00:00.000Z", lastSeenAt: "2026-11-14T08:00:00.000Z",
    lastAttemptAt: null, reportedAt: null, deliveredChannels: null, closedAt: null, ...felder,
  };
}

test("ausfall: offenerMarker liefert den offenen Marker zum Code aus der Datenbank, sonst nichts", async () => {
  const { store, db } = await ausfallSpeicher({
    outageAlerts: [marker("a", { id: "zu", closedAt: "2026-11-14T09:00:00.000Z" }), marker("a", { id: "offen" }), marker("b")],
  });
  const { ausfall } = speicherBereiche(store);
  const antwort = ausfall.offenerMarker({ code: "a" });
  assert.ok(antwort instanceof Promise);
  assert.equal((await antwort).id, "offen");
  assert.equal(await ausfall.offenerMarker({ code: "c" }), undefined);
  await db.query(`UPDATE outage_alert SET closed_at = $1 WHERE id = 'offen'`, ["2026-11-14T09:30:00.000Z"]);
  assert.equal(await ausfall.offenerMarker({ code: "a" }), undefined);
});

test("kostenkorrektur: ohne Monatsabgleich gibt es nur noch Sweep-Kandidaten, keinen Abgleich-Zustand und keine Querpruefung", () => {
  const bereiche = speicherBereiche({});
  assert.equal(bereiche.kostenabgleich, undefined, "der Bereich kostenabgleich entfaellt mit dem Monatsabgleich");
  assert.deepEqual(
    Object.keys(bereiche.kostenkorrektur ?? {}).sort(),
    ["sweepKandidaten"],
    "die Kostenkorrektur liest nur Sweep-Kandidaten",
  );
});

test("abgleich: mandantenMitProfilen liefert Mandanten und Profile als dieselben Objekte wie der Speicher", async () => {
  const zustand = { tenants: [{ id: "t1" }], profiles: { t1: { tier: "x" } }, calls: [] };
  const speicher = {};
  const { abgleich } = speicherBereiche(speicher);
  speicher.load = () => zustand;
  const antwort = abgleich.mandantenMitProfilen();
  assert.ok(antwort instanceof Promise);
  const ergebnis = await antwort;
  assert.deepEqual(Object.keys(ergebnis).sort(), ["profiles", "tenants"]);
  assert.equal(ergebnis.tenants, zustand.tenants);
  assert.equal(ergebnis.profiles, zustand.profiles);
});
