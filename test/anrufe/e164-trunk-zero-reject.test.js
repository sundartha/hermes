import { before, test } from "node:test";
import assert from "node:assert/strict";
import { E164 } from "../../src/begriffe/rufnummern.ts";
import { E164_FORMAT_ERROR } from "../../src/anrufe/eingang.ts";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAblehnendeAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const ZEITGRENZE = { timeout: 120_000 };
const ANBIETER_LEHNT_AB = 400;
const HTTP_BAD_GATEWAY = 502;

const E164_GRENZFAELLE = [
  { name: "Plus und 7 Ziffern", eingabe: "+4915112", gueltig: true },
  { name: "Plus und 15 Ziffern", eingabe: "+491511234567890", gueltig: true },
  { name: "Plus und 6 Ziffern", eingabe: "+491511", gueltig: false },
  { name: "Plus und 16 Ziffern", eingabe: "+4915112345678901", gueltig: false },
  { name: "Plus und fuehrende Null", eingabe: "+04915112345678", gueltig: false },
  { name: "ohne Plus", eingabe: "4915112345678", gueltig: false },
  { name: "mit Buchstaben", eingabe: "+49151ABC45678", gueltig: false },
  { name: "leer", eingabe: "", gueltig: false },
  { name: "mit abschliessendem Zeilenumbruch", eingabe: "+4915112345678\n", gueltig: false },
  { name: "mit arabisch-indischen Ziffern", eingabe: "+٤٩١٥١١٢٣٤٥٦٧٨", gueltig: false },
  { name: "US-Nummer mit +1 und zehn Ziffern", eingabe: "+12025550123", gueltig: true },
  { name: "gebuehrenfreie US-Nummer", eingabe: "+18005550123", gueltig: true },
];

test("E164 Grenzfaelle: Tabelle Eingabe und Ergebnis", () => {
  for (const { name, eingabe, gueltig } of E164_GRENZFAELLE) {
    assert.equal(E164.test(eingabe), gueltig, `${name} (${JSON.stringify(eingabe)}) muss ${gueltig ? "erlaubt" : "abgelehnt"} sein`);
  }
});

let srv;

before(async (t) => {
  const anbieter = await starteAblehnendeAttrappe(ANBIETER_LEHNT_AB, "e164", [BOOTSTRAP_TENANT_ID]);
  t.after(() => anbieter.close());
  srv = await starteHermesAufTestdatenbank({ env: { ALLOWED_COUNTRY_CODES: "*", ...anbieter.env } });
  t.after(() => srv.stop());
}, ZEITGRENZE);

async function antwortDesAnrufstarts(to) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: satzAusAuftrag("Test", "en"), language: "en" }),
  });
  const text = await res.text();
  return { status: res.status, error: text ? JSON.parse(text).error : undefined };
}

async function erreichtDenAnbieter(to) {
  const { status } = await antwortDesAnrufstarts(to);
  assert.equal(status, HTTP_BAD_GATEWAY, `${to} kommt an allen Sperren vorbei bis zum Anbieter, der hier jede Wahl ablehnt`);
}

for (const to of ["+4901713920012", "+3301713920012", "+4401713920012"])
  test(`Mit überzähliger Null nach der Landesvorwahl (${to}) ist eine Nummer ungültig`, ZEITGRENZE, async () => {
    assert.deepEqual(await antwortDesAnrufstarts(to), { status: 400, error: E164_FORMAT_ERROR });
  });

for (const to of ["+491713920012", "+33123456789", "+447400123456"])
  test(`Die gültige Nummer ${to} wird gewählt`, ZEITGRENZE, () => erreichtDenAnbieter(to));

test("Eine Bezahlnummer ist gesperrt, und mit überzähliger Null nach der Landesvorwahl ist sie eine ungültige Nummer", ZEITGRENZE, async () => {
  assert.deepEqual(await antwortDesAnrufstarts("+4990090012345"), { status: 403, error: "denylist" });
  assert.deepEqual(await antwortDesAnrufstarts("+49090090012345"), { status: 400, error: E164_FORMAT_ERROR });
});

const UNGUELTIGE_FORM = [
  { name: "mit Buchstaben", to: "+49151ABC45678" },
  { name: "mit zu vielen Ziffern", to: "+4915112345678901" },
  { name: "als deutsches Handy mit zu wenigen Ziffern", to: "+4915112" },
  { name: "als deutsches Handy mit zu vielen Ziffern", to: "+491511234567890" },
];

for (const { name, to } of UNGUELTIGE_FORM)
  test(`Eine Zielnummer ${name} wird mit 400 abgelehnt`, ZEITGRENZE, async () => {
    assert.deepEqual(await antwortDesAnrufstarts(to), { status: 400, error: E164_FORMAT_ERROR });
  });

const KEIN_TEXT = [
  { name: "fehlt", to: undefined },
  { name: "ist null", to: null },
  { name: "ist eine Zahl", to: 4915112345678 },
];

for (const { name, to } of KEIN_TEXT)
  test(`Die Zielnummer ${name}: Hermes antwortet mit 400 und nimmt danach weiter Anrufe an`, ZEITGRENZE, async () => {
    assert.equal((await antwortDesAnrufstarts(to)).status, 400);
    await erreichtDenAnbieter("+4915112345678");
  });
