import assert from "node:assert/strict";
import { test } from "node:test";

import {
  NUMBER_DISPLAY_STATUS,
  NUMBER_STATUS,
  activeNumberFor,
  findActiveNumber,
  hasActiveNumber,
  makeLoginBremse,
  makePortalStore,
  numberStatusFor,
  publicCall,
  upcomingCalendar,
} from "../../src/store/eingang.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const MANDANT = "tenant_a";
const FREMDER_MANDANT = "tenant_b";

function zustand(nummern, mandanten = [{ id: MANDANT }]) {
  return { numbers: nummern, tenants: mandanten, provisioningJobs: [] };
}

function nummer(id, status, felder = {}) {
  return { id, tenantId: MANDANT, e164: `+4930000${id}`, status, provider: "telnyx", ...felder };
}

test("publicCall aus der Fassade: interne Felder fallen weg, die Stimmenzahl bleibt sichtbar", () => {
  const faelle = [
    [{ streamToken: "x", id: "c1" }, { id: "c1" }],
    [
      { id: "c2", status: "done", actualCostMicroCents: 5, instanz: "i1" },
      { id: "c2", status: "done" },
    ],
    [
      { id: "c3", elDetectorCounts: { stimmenAnzahl: 2 } },
      { id: "c3", stimmenAnzahl: 2 },
    ],
    [{ id: "c4", elDetectorCounts: { stimmenAnzahl: "2" } }, { id: "c4" }],
  ];
  for (const [anruf, erwartet] of faelle) assert.deepEqual(publicCall(anruf), erwartet);
});

test("Nummernsichten aus der Fassade: aktive Nummer, Anzeige-Status und Status ohne Nummer wie bisher", () => {
  const aktiv = nummer("1", NUMBER_STATUS.ACTIVE);
  const mitAktiver = zustand([nummer("0", NUMBER_STATUS.FAILED), aktiv]);
  const ohneNummer = zustand([]);

  assert.equal(findActiveNumber(mitAktiver, MANDANT), aktiv);
  assert.equal(findActiveNumber(mitAktiver, MANDANT, "elevenlabs"), undefined);
  assert.equal(findActiveNumber(mitAktiver, FREMDER_MANDANT), undefined);
  assert.equal(hasActiveNumber(mitAktiver), true);
  assert.equal(hasActiveNumber(ohneNummer), false);
  assert.equal(activeNumberFor(mitAktiver, MANDANT), aktiv.e164);
  assert.equal(activeNumberFor(ohneNummer, MANDANT), "");

  const faelle = [
    [[], "none"],
    [[nummer("2", NUMBER_STATUS.ACTIVE)], "active"],
    [[nummer("3", NUMBER_STATUS.PROVISIONING)], "provisioning"],
    [[nummer("5", NUMBER_STATUS.FAILED)], "failed"],
  ];
  for (const [nummern, erwartet] of faelle) {
    assert.equal(numberStatusFor(zustand(nummern), MANDANT), erwartet);
    assert.equal(NUMBER_DISPLAY_STATUS[erwartet.toUpperCase()], erwartet);
  }
});

test("upcomingCalendar aus der Fassade: vergangene Termine fallen weg", async () => {
  const termine = [{ end: "2000-01-01T00:00:00.000Z" }, { end: "9999-01-01T00:00:00.000Z" }];
  const speicher = { getCalendar: (mandant) => (mandant === MANDANT ? termine : []) };
  assert.deepEqual(await upcomingCalendar(speicher, MANDANT), [
    { end: "9999-01-01T00:00:00.000Z" },
  ]);
});

test("Portal aus der Fassade: withTenant ohne Mandant wirft fail-closed, ohne den Speicher zu berühren", async () => {
  let beruehrt = false;
  const portal = makePortalStore({
    withClient: async () => {
      beruehrt = true;
    },
  });
  await assert.rejects(() => portal.withTenant("", async () => "x"), /fail-closed/);
  assert.equal(beruehrt, false);
});

test("Login-Bremse aus der Fassade: zählt über den Speicher und liefert Anzahl und Beginn", async () => {
  const verbindung = { query: async () => ({ rows: [{ anzahl: "3", beginn_ms: "1000" }] }) };
  const bremse = makeLoginBremse(
    { withClient: (arbeit) => arbeit(verbindung) },
    WEB_SITZUNGS_GEHEIMNIS,
  );
  assert.deepEqual(await bremse.zaehlen({ ip: "203.0.113.7", nowMs: 2000, windowMs: 500 }), {
    anzahl: 3,
    beginnMs: 1000,
  });
});
