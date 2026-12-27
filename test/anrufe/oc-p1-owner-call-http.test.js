import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ohne } from "../gemeinsam/umgebung.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const FREMDE_NUMMER = "+491729999001";
const ANZAHL_MANDANTEN = 7;
const mandanten = vorspannMandanten({
  kennung: "eigenanruf",
  anzahl: ANZAHL_MANDANTEN,
  angaben: { firstName: "Jonas", ownerName: "Jonas Beispiel" },
});

function neuerMandant(endziffer) {
  const national = `0171392001${endziffer}`;
  return { ...mandanten.naechster(), eigeneNummer: `+49${national.slice(1)}`, eigeneNummerNational: national };
}

const FREIGEGEBEN = {
  eigene: neuerMandant(1),
  national: neuerMandant(2),
  fremde: neuerMandant(3),
  behauptet: neuerMandant(4),
  zustand: neuerMandant(5),
};
const NICHT_FREIGEGEBEN = { eigene: neuerMandant(6), behauptet: neuerMandant(7) };
const ALLE = [...Object.values(FREIGEGEBEN), ...Object.values(NICHT_FREIGEGEBEN)];
const eigeneNummerVon = (id) => ALLE.find((mandant) => mandant.id === id).eigeneNummer;

let srv;
before(async () => {
  srv = await starteHermesAufPglite({
    env: {
      ...mandanten.env,
      MULTI_TENANT: "true",
      ALLOWED_COUNTRY_CODES: "+49",
      OWNER_SELF_CALL_ENABLED: "true",
      OWNER_SELF_CALL_TENANT_IDS: Object.values(FREIGEGEBEN).map((mandant) => mandant.id).join(","),
    },
    seed: seedState({
      ...mandanten.saat,
      tenants: mandanten.saat.tenants.map((zeile) => ({ ...zeile, privateNumber: eigeneNummerVon(zeile.id) })),
    }),
  });
}, GRENZE);
after(() => srv?.stop(), GRENZE);

async function leseZustand(mandant) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: mandant.kopf });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

async function rufeAn(mandant, to, zusatz = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...mandant.kopf },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: "Es geht um Folgendes: Test.", ...zusatz }),
  });
  const koerper = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(koerper));
  const zustand = await leseZustand(mandant);
  return { zustand, anruf: zustand.calls.find((anruf) => anruf.id === koerper.callId) };
}

test("OC-P1-60: ruft ein freigegebener Mandant seine eigene Nummer an, gilt das als Eigenanruf", GRENZE, async () => {
  const mandant = FREIGEGEBEN.eigene;
  const { anruf } = await rufeAn(mandant, mandant.eigeneNummer);
  assert.equal(anruf.calleeIsOwner, true);
});

test("OC-P1-60b: die eigene Nummer in nationaler Schreibweise gilt auch als Eigenanruf", GRENZE, async () => {
  const mandant = FREIGEGEBEN.national;
  const { anruf } = await rufeAn(mandant, mandant.eigeneNummerNational);
  assert.equal(anruf.to, mandant.eigeneNummer);
  assert.equal(anruf.calleeIsOwner, true);
});

test("OC-P1-61: ruft ein freigegebener Mandant eine fremde Nummer an, ist das kein Eigenanruf", GRENZE, async () => {
  const { anruf } = await rufeAn(FREIGEGEBEN.fremde, FREMDE_NUMMER);
  assert.equal(anruf.calleeIsOwner, false);
});

test("OC-P1-64: ruft ein nicht freigegebener Mandant seine eigene Nummer an, ist das kein Eigenanruf", GRENZE, async () => {
  const mandant = NICHT_FREIGEGEBEN.eigene;
  const { anruf } = await rufeAn(mandant, mandant.eigeneNummer);
  assert.equal(anruf.calleeIsOwner, false);
});

const BEHAUPTUNG = { calleeIsOwner: true, callee_is_owner: true };

test("OC-P1-66: der Aufrufer kann einen Anruf nicht selbst zum Eigenanruf erklären", GRENZE, async () => {
  const fremd = await rufeAn(FREIGEGEBEN.behauptet, FREMDE_NUMMER, BEHAUPTUNG);
  assert.equal(fremd.anruf.calleeIsOwner, false, "fremde Nummer eines freigegebenen Mandanten");

  const mandant = NICHT_FREIGEGEBEN.behauptet;
  const eigene = await rufeAn(mandant, mandant.eigeneNummer, BEHAUPTUNG);
  assert.equal(eigene.anruf.calleeIsOwner, false, "eigene Nummer eines nicht freigegebenen Mandanten");
});

test("OC-P1-65: /api/state zeigt die private Nummer nur als gewähltes Ziel des Anrufs", GRENZE, async () => {
  const mandant = FREIGEGEBEN.zustand;
  const { zustand, anruf } = await rufeAn(mandant, mandant.eigeneNummer);
  assert.equal(anruf.to, mandant.eigeneNummer);

  const ohneZiel = JSON.stringify({ ...zustand, calls: zustand.calls.map((eintrag) => ohne(eintrag, "to")) });
  const nummerOhneVorwahl = mandant.eigeneNummerNational.slice(1);
  assert.ok(!ohneZiel.includes(nummerOhneVorwahl), "außerhalb des Ziels steht die private Nummer nirgends");
});
