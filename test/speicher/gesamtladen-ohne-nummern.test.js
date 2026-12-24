import assert from "node:assert/strict";
import { test } from "node:test";

import { legeNummernAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const KUNDE_A = "t_ohne_kopie_a";
const KUNDE_B = "t_ohne_kopie_b";
const NUMMERN = Object.freeze([
  { id: "num_ohne_kopie_a", tenantId: KUNDE_A, e164: "+4930900111001", status: "active" },
  { id: "num_ohne_kopie_b", tenantId: KUNDE_B, e164: "+4930900111002", status: "provisioning" },
]);
const AUFTRAG = Object.freeze({
  id: "job_ohne_kopie_b",
  tenantId: KUNDE_B,
  numberId: "num_ohne_kopie_b",
  createdAt: "2026-12-24T09:00:00.000Z",
  attempts: 0,
});
const SCHLUESSEL_DER_KOPIE = Object.freeze(["numbers", "provisioningJobs", "numberAssignments"]);

async function frischGeoeffnet() {
  const { runner, db } = await makePgTestStore();
  await legeNummernAn(db, { numbers: NUMMERN, provisioningJobs: [AUFTRAG] });
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

const schluesselDerKopie = (zustand) => SCHLUESSEL_DER_KOPIE.filter((schluessel) => Object.hasOwn(zustand, schluessel));

const kurz = (bild) => ({
  nummern: bild.numbers.map(({ id, tenantId, e164, status }) => ({ id, tenantId, e164, status })),
  auftraege: bild.provisioningJobs.map(({ id, tenantId, numberId }) => ({ id, tenantId, numberId })),
});

test("Gesamtladen: eine frisch geoeffnete Instanz fuehrt im geladenen Zustand keine Nummern, Nummern-Auftraege oder Zuweisungen, auch wenn die Datenbank fuer zwei Kunden welche hat", async () => {
  const speicher = await frischGeoeffnet();

  assert.deepEqual(schluesselDerKopie(speicher.load()), [], "store.load() hat keinen der Schluessel numbers, provisioningJobs, numberAssignments");
});

test("Gesamtladen: auch nachdem die Instanz beide Kunden einzeln geladen hat, fuehrt der geladene Zustand keine Nummern, Auftraege oder Zuweisungen", async () => {
  const speicher = await frischGeoeffnet();

  await speicher.ensureTenant(KUNDE_A);
  await speicher.ensureTenant(KUNDE_B);

  assert.deepEqual(schluesselDerKopie(speicher.load()), [], "store.load() hat nach ensureTenant keinen der Schluessel numbers, provisioningJobs, numberAssignments");
});

test("Gesamtladen: das Nummernbild je Kunde liefert die Nummern und Auftraege dieses Kunden aus der Datenbank", async () => {
  const speicher = await frischGeoeffnet();

  assert.deepEqual(kurz(await speicher.nummernbildVon(KUNDE_A)), { nummern: [NUMMERN[0]], auftraege: [] }, "Kunde A sieht seine aktive Nummer und keinen Auftrag");
  assert.deepEqual(
    kurz(await speicher.nummernbildVon(KUNDE_B)),
    { nummern: [NUMMERN[1]], auftraege: [{ id: AUFTRAG.id, tenantId: KUNDE_B, numberId: AUFTRAG.numberId }] },
    "Kunde B sieht seine Nummer im Kauf und den Auftrag dazu",
  );
});
