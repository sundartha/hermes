import assert from "node:assert/strict";
import { test } from "node:test";

import * as fassade from "../../src/store.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const MANDANT = "tenant_a";
const FREMDER_MANDANT = "tenant_b";
const BELEG_REF_HOECHSTLAENGE = 128;

function ausDerFassade(name) {
  const wert = fassade[name];
  assert.notEqual(
    wert,
    undefined,
    `erwartet: src/store.js liefert ${name}, damit niemand den Speicher an der Fassade vorbei benutzt`,
  );
  return wert;
}

function zustand(nummern, mandanten = [{ id: MANDANT }]) {
  return { numbers: nummern, tenants: mandanten, provisioningJobs: [] };
}

function nummer(id, status, felder = {}) {
  return { id, tenantId: MANDANT, e164: `+4930000${id}`, status, provider: "telnyx", ...felder };
}

test("publicCall aus der Fassade: interne Felder fallen weg, die Stimmenzahl bleibt sichtbar", () => {
  const publicCall = ausDerFassade("publicCall");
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
  const findActiveNumber = ausDerFassade("findActiveNumber");
  const hasActiveNumber = ausDerFassade("hasActiveNumber");
  const activeNumberFor = ausDerFassade("activeNumberFor");
  const numberStatusFor = ausDerFassade("numberStatusFor");
  const anzeige = ausDerFassade("NUMBER_DISPLAY_STATUS");
  const aktiv = nummer("1", fassade.NUMBER_STATUS.ACTIVE);
  const mitAktiver = zustand([nummer("0", fassade.NUMBER_STATUS.FAILED), aktiv]);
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
    [[nummer("2", fassade.NUMBER_STATUS.ACTIVE)], "active"],
    [[nummer("3", fassade.NUMBER_STATUS.PROVISIONING)], "provisioning"],
    [[nummer("4", fassade.NUMBER_STATUS.REQUESTED)], "requested"],
    [[nummer("5", fassade.NUMBER_STATUS.FAILED)], "failed"],
  ];
  for (const [nummern, erwartet] of faelle) {
    assert.equal(numberStatusFor(zustand(nummern), MANDANT), erwartet);
    assert.equal(anzeige[erwartet.toUpperCase()], erwartet);
  }
});

test("upcomingCalendar aus der Fassade: vergangene Termine fallen weg", async () => {
  const upcomingCalendar = ausDerFassade("upcomingCalendar");
  const termine = [{ end: "2000-01-01T00:00:00.000Z" }, { end: "9999-01-01T00:00:00.000Z" }];
  const speicher = { getCalendar: (mandant) => (mandant === MANDANT ? termine : []) };
  assert.deepEqual(await upcomingCalendar(speicher, MANDANT), [
    { end: "9999-01-01T00:00:00.000Z" },
  ]);
});

test("Belege aus der Fassade: Belegverweis erkannt, nur summierbare Zeilen werden summiert", () => {
  const isBelegRef = ausDerFassade("isBelegRef");
  const summierbareBelegzeilen = ausDerFassade("summierbareBelegzeilen");
  const costEvidenceSumMicroCents = ausDerFassade("costEvidenceSumMicroCents");
  const verweise = [
    ["conv_abc:123=x-y", true],
    ["a".repeat(BELEG_REF_HOECHSTLAENGE), true],
    ["a".repeat(BELEG_REF_HOECHSTLAENGE + 1), false],
    ["", false],
    ["mit leerzeichen", false],
    [42, false],
  ];
  for (const [wert, erwartet] of verweise)
    assert.equal(isBelegRef(wert), erwartet, `isBelegRef(${JSON.stringify(wert)})`);

  const vorlaeufig = { reife: "vorlaeufig", betragMikroCents: 100 };
  const belegt = { reife: "belegt", betragMikroCents: 250 };
  const zeilen = [
    vorlaeufig,
    belegt,
    { reife: "erwartet", betragMikroCents: 1000 },
    { reife: "belegt", betragMikroCents: -5 },
    { reife: "belegt", betragMikroCents: null },
  ];
  assert.deepEqual(summierbareBelegzeilen(zeilen), [vorlaeufig, belegt]);
  assert.equal(costEvidenceSumMicroCents(zeilen), 350);
  assert.equal(costEvidenceSumMicroCents([]), 0);
});

test("Portal aus der Fassade: withTenant ohne Mandant wirft fail-closed, ohne den Speicher zu berühren", async () => {
  const makePortalStore = ausDerFassade("makePortalStore");
  let beruehrt = false;
  const portal = makePortalStore({
    withClient: async () => {
      beruehrt = true;
    },
  });
  await assert.rejects(() => portal.withTenant("", async () => "x"), /fail-closed/);
  assert.equal(beruehrt, false);
});

test("Portal aus der Fassade: withTenant setzt den Mandanten in einer Transaktion und bestätigt sie", async () => {
  const makePortalStore = ausDerFassade("makePortalStore");
  const abfragen = [];
  const verbindung = {
    query: async (sql, werte) => {
      abfragen.push([sql, werte]);
      return { rows: [] };
    },
  };
  const portal = makePortalStore({ withClient: (arbeit) => arbeit(verbindung) });
  assert.equal(await portal.withTenant(MANDANT, async () => "fertig"), "fertig");
  assert.deepEqual(abfragen, [
    ["BEGIN", undefined],
    ["SELECT set_config('app.current_tenant', $1, true)", [MANDANT]],
    ["COMMIT", undefined],
  ]);
});

test("Login-Bremse aus der Fassade: zählt über den Speicher und liefert Anzahl und Beginn", async () => {
  const makeLoginBremse = ausDerFassade("makeLoginBremse");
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
