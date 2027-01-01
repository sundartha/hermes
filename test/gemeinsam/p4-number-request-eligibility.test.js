import test from "node:test";
import assert from "node:assert/strict";
import { kycReached, tenantActiveSubscriber, tenantInactive, tenantMayRequestNumber } from "../../src/begriffe/eingang.ts";
import { requestNumber } from "../../src/nummern/nummernkauf-regeln.ts";

const SPERRZEIT = "2026-01-01T00:00:00.000Z";

const DARF_ANRUFEN = [
  ["ein aktiver Kunde mit hinterlegter Karte darf anrufen", { id: "t1", status: "active", kycLevel: "card" }, true],
  ["ein aktiver Kunde, der nur sein Telefon bestätigt hat, darf nicht anrufen", { id: "t1", status: "active", kycLevel: "otp" }, false],
  ["ein aktiver Kunde ohne Prüfstufe darf nicht anrufen", { id: "t1", status: "active" }, false],
  ["ein gesperrter Kunde darf trotz geprüftem Ausweis nicht anrufen", { id: "t1", status: "suspended", kycLevel: "id_verified" }, false],
  ["ein unbekannter Kunde darf nicht anrufen", null, false],
];

for (const [fall, kunde, erwartet] of DARF_ANRUFEN) {
  test(`Verlangt ist eine hinterlegte Karte: ${fall}`, () => {
    assert.equal(tenantActiveSubscriber(kunde, "card"), erwartet);
  });
}

const STUFE_ERREICHT = [
  ["ein geprüfter Ausweis reicht, auch wenn der Kunde gesperrt ist", { id: "t1", status: "suspended", kycLevel: "id_verified" }, true],
  ["ohne Prüfstufe reicht es nicht", { id: "t1", status: "active" }, false],
  ["bei einem unbekannten Kunden reicht es nicht", null, false],
];

for (const [fall, kunde, erwartet] of STUFE_ERREICHT) {
  test(`Ob die Prüfstufe Karte erreicht ist, hängt nur an der Stufe des Kunden: ${fall}`, () => {
    assert.equal(kycReached(kunde, "card"), erwartet);
  });
}

const GILT_ALS_INAKTIV = [
  ["ein gesperrter Kunde ja", { id: "t1", status: "suspended" }, true],
  ["ein aktiver Kunde nein", { id: "t1", status: "active" }, false],
  ["ein unbekannter Kunde nein, denn über ihn ist nichts bekannt", null, false],
];

for (const [fall, kunde, erwartet] of GILT_ALS_INAKTIV) {
  test(`Als inaktiv gilt nur ein Kunde, der nicht aktiv ist: ${fall}`, () => {
    assert.equal(tenantInactive(kunde), erwartet);
  });
}

const DARF_NUMMER_BESTELLEN = [
  ["ein aktiver Kunde ja", { id: "t1", status: "active" }, true],
  ["ein Kunde, der bezahlt hat und gerade freigeschaltet wird, ja", { id: "t1", status: "suspended", stripeAboZustand: "aktiv" }, true],
  ["ein Kunde mit offener Zahlung nein", { id: "t1", status: "suspended", stripeAboZustand: "zahlung_offen" }, false],
  ["ein noch nicht freigeschalteter Kunde ohne Abo nein", { id: "t1", status: "suspended" }, false],
  ["ein gesperrter Kunde nein, auch wenn sein Abo läuft", { id: "t1", status: "suspended", stripeAboZustand: "aktiv", suspendedAt: SPERRZEIT }, false],
  ["ein geschlossenes Konto nein, auch wenn sein Abo läuft", { id: "t1", status: "closed", stripeAboZustand: "aktiv" }, false],
  ["ein unbekannter Kunde nein", null, false],
];

for (const [fall, kunde, erwartet] of DARF_NUMMER_BESTELLEN) {
  test(`Darf der Kunde eine Nummer bestellen: ${fall}`, () => {
    assert.equal(tenantMayRequestNumber(kunde), erwartet);
  });
}

test("Ein Kunde, der bezahlt hat und gerade freigeschaltet wird, bekommt eine Nummer", () => {
  const bild = { tenants: [{ id: "t1", status: "suspended", stripeAboZustand: "aktiv" }], numbers: [] };
  assert.equal(requestNumber(bild, { tenantId: "t1", maxNumbersPerTenant: 10 }).ok, true);
});

test("Ein noch nicht freigeschalteter Kunde ohne Abo bekommt keine Nummer, der Grund ist tenant_inactive", () => {
  const bild = { tenants: [{ id: "t1", status: "suspended" }], numbers: [] };
  assert.deepEqual(requestNumber(bild, { tenantId: "t1", maxNumbersPerTenant: 10 }), { ok: false, fehler: "tenant_inactive" });
});
