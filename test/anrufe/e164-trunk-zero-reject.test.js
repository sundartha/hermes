import { test } from "node:test";
import assert from "node:assert/strict";
import { E164 } from "../../src/begriffe/rufnummern.ts";
import { E164_FORMAT_ERROR } from "../../src/anrufe/eingang.ts";
import { placeCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAblehnendeAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const placeCallEnglisch = (srv, to) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: satzAusAuftrag("Test", "en"), language: "en" }),
  });

test("US-Nummern mit +1 und zehn Ziffern sind gültig", () => {
  for (const n of ["+12025550123", "+14155550123", "+18005550123"]) {
    assert.equal(E164.test(n), true, `${n} ist gueltiges E.164`);
  }
});

const HTTP_ABBRUCH_VOR_WAHL = 409;

const TRUNK_ZERO = ["+4901713920012", "+3301713920012", "+4401713920012"];
const CLEAN = ["+491713920012", "+33123456789", "+447400123456"];

test("POST /api/calls: Trunk-0 -> 400, korrekte Nummer passiert (C4)", async (t) => {
  const abgelehnt = await starteAblehnendeAttrappe(400, "e164", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ALLOWED_NUMBERS: [...TRUNK_ZERO, ...CLEAN].join(","),
      ALLOWED_COUNTRY_CODES: "+49,+33,+44",
      ...abgelehnt.env,
    },
  });
  try {
    await t.test("Trunk-0 nach Laendervorwahl -> 400 (E.164), kein Originate", async () => {
      for (const to of TRUNK_ZERO) {
        const res = await placeCall(srv, to);
        assert.equal(res.status, 400, `${to} muss als Formatfehler 400 liefern (nicht 500)`);
        assert.equal((await res.json()).error, "invalid_e164", `${to} -> Kennung invalid_e164`);
      }
    });

    await t.test("korrekte Nummer ist kein False-Positive -> passiert (502)", async () => {
      for (const to of CLEAN) {
        assert.equal(
          (await placeCall(srv, to)).status,
          502,
          `${to} darf NICHT vom Trunk-0-Reject getroffen werden`,
        );
      }
    });
  } finally {
    await srv.stop();
    await abgelehnt.close();
  }
});

test("Eine Bezahlnummer ist gesperrt, und mit überzähliger Null nach der Landesvorwahl ist sie eine ungültige Nummer", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ALLOWED_NUMBERS: "+4915112345678", ALLOWED_COUNTRY_CODES: "*" },
  });
  try {
    assert.deepEqual(await antwortDesAnrufstarts(srv, "+4990090012345"), { status: 403, error: "denylist" });
    assert.deepEqual(await antwortDesAnrufstarts(srv, "+49090090012345"), { status: 400, error: "invalid_e164" });
    const frei = await placeCallEnglisch(srv, "+4915112345678");
    assert.equal(frei.status, HTTP_ABBRUCH_VOR_WAHL, "ohne Sperrgrund passiert derselbe Aufbau alle Gates");
    assert.equal((await frei.json()).grund, "tts_fehler");
  } finally {
    await srv.stop();
  }
});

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
];

test("E164 Grenzfaelle: Tabelle Eingabe und Ergebnis", () => {
  for (const { name, eingabe, gueltig } of E164_GRENZFAELLE) {
    assert.equal(E164.test(eingabe), gueltig, `${name} (${JSON.stringify(eingabe)}) muss ${gueltig ? "erlaubt" : "abgelehnt"} sein`);
  }
});

const FORMAT_FEHLER_AM_ANRUFSTART = [
  { name: "Plus und 6 Ziffern", to: "+491511" },
  { name: "Plus und 16 Ziffern", to: "+4915112345678901" },
  { name: "mit Buchstaben", to: "+49151ABC45678" },
  { name: "mit arabisch-indischen Ziffern", to: "+٤٩١٥١١٢٣٤٥٦٧٨" },
  { name: "deutsches Handy mit zu wenigen Ziffern", to: "+4915112" },
  { name: "deutsches Handy mit zu vielen Ziffern", to: "+491511234567890" },
];
const TO_KEIN_TEXT = [
  { name: "undefined", to: undefined },
  { name: "null", to: null },
  { name: "Zahl", to: 4915112345678 },
];

async function antwortDesAnrufstarts(srv, to) {
  const res = await placeCallEnglisch(srv, to);
  const text = await res.text();
  return { status: res.status, error: text ? JSON.parse(text).error : undefined };
}

test("POST /api/calls: Grenzfaelle am Format-Tor", async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ALLOWED_NUMBERS: "+4915112345678", ALLOWED_COUNTRY_CODES: "*" },
  });
  try {
    await t.test("ungueltige Form -> 400 mit E164_FORMAT_ERROR", async () => {
      for (const { name, to } of FORMAT_FEHLER_AM_ANRUFSTART) {
        const antwort = await antwortDesAnrufstarts(srv, to);
        assert.deepEqual(antwort, { status: 400, error: E164_FORMAT_ERROR }, `${name} muss am Format-Tor mit 400 ${E164_FORMAT_ERROR} enden`);
      }
    });

    await t.test("to ist kein Text -> 400, kein 500, Dienst laeuft weiter", async () => {
      for (const { name, to } of TO_KEIN_TEXT) {
        const antwort = await antwortDesAnrufstarts(srv, to);
        assert.equal(antwort.status, 400, `to als ${name} muss 400 liefern, nicht 500`);
      }
      const danach = await placeCallEnglisch(srv, "+4915112345678");
      assert.equal(danach.status, HTTP_ABBRUCH_VOR_WAHL, "nach den Fehleingaben nimmt der Dienst weiter Anrufe an");
    });
  } finally {
    await srv.stop();
  }
});
