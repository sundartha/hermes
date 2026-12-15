import { test } from "node:test";
import assert from "node:assert/strict";
import { E164, hasTrunkZeroAfterCountryCode } from "../../src/begriffe/rufnummern.ts";
import { E164_FORMAT_ERROR, isTrunkZeroFormatError } from "../../src/telephony/outbound-gates.ts";
import { placeCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { starteAblehnendeAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const placeCallEnglisch = (srv, to) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: satzAusAuftrag("Test", "en"), language: "en" }),
  });


test("hasTrunkZeroAfterCountryCode (Praedikat)", async (t) => {
  await t.test("Trunk-0 nach +49/+33/+44 -> true", () => {
    for (const n of ["+4901713920012", "+3301713920012", "+4401713920012", "+490"]) {
      assert.equal(hasTrunkZeroAfterCountryCode(n), true, `${n} ist Trunk-0-foermig`);
    }
  });

  await t.test("korrekte E.164 ohne Trunk-0 -> false", () => {
    for (const n of ["+491713920012", "+33123456789", "+447700900123"]) {
      assert.equal(hasTrunkZeroAfterCountryCode(n), false, `${n} ist korrekt`);
    }
  });

  await t.test("kein False-Positive fuer Laender ohne Trunk-0-Drop (+39 IT)", () => {
    assert.equal(hasTrunkZeroAfterCountryCode("+390612345678"), false);
  });

  await t.test("Raender / fail-closed -> false", () => {
    for (const n of ["", null, undefined, 12345, {}, "+49"]) {
      assert.equal(hasTrunkZeroAfterCountryCode(n), false, `${n} -> false`);
    }
  });
});

test("FMT-20 (Mechanismus, gruen) - E164 akzeptiert NANP-Nummern (+1 + 10 Ziffern)", () => {
  for (const n of ["+12025550123", "+14155550123", "+18005550123"]) {
    assert.equal(E164.test(n), true, `${n} ist gueltiges E.164`);
  }
});

test("FMT-21 (Mechanismus, gruen) - TRUNK_ZERO_COUNTRY_CODES betrifft +1 nicht (kein False-Positive fuer US)", () => {
  assert.equal(hasTrunkZeroAfterCountryCode("+10202555123"), false, "0 nach +1 ist kein Trunk-Praefix");
  assert.equal(hasTrunkZeroAfterCountryCode("+12025550123"), false);
  assert.equal(hasTrunkZeroAfterCountryCode("+490202555123"), true, "Kontrast: dieselbe Form mit +49 ist ein Verstoss");
});

test("OUT-16 (Mechanismus, gruen) - der Pre-Check isTrunkZeroFormatError ist fuer NANP-Nummern nie einschlaegig", () => {
  for (const n of ["+10202555123", "+12025550123", "+19005550123"]) {
    assert.equal(isTrunkZeroFormatError(n), false, `${n} darf den Pre-Check nie ausloesen`);
  }
  assert.equal(isTrunkZeroFormatError("+4901713920012"), true, "Kontrast: +49 mit Trunk-0 loest aus");
});

const HTTP_ABBRUCH_VOR_WAHL = 409;

const TRUNK_ZERO = ["+4901713920012", "+3301713920012", "+4401713920012"];
const CLEAN = ["+491713920012", "+33123456789", "+447700900123"];

test("POST /api/calls: Trunk-0 -> 400, korrekte Nummer passiert (C4)", async (t) => {
  const abgelehnt = await starteAblehnendeAttrappe(400, "e164", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufPglite({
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

test("POST /api/calls: denied UND trunk-0-foermig bleibt 403 denylist (C4-Bypass-Schutz)", async (t) => {
  const srv = await starteHermesAufPglite({
    env: { ALLOWED_NUMBERS: "+4915112345678", ALLOWED_COUNTRY_CODES: "*" },
  });
  const blockedByDenylist = async (to) => {
    const res = await placeCallEnglisch(srv, to);
    assert.equal(res.status, 403, `${to} muss am Denylist-Gate sperren (nicht 400)`);
    assert.equal((await res.json()).error, "denylist", `${to} muss grund=denylist sein`);
  };
  try {
    await blockedByDenylist("+49090012345678");
    await blockedByDenylist("+4990012345678");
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
];
const KEIN_FORMAT_FEHLER_AM_ANRUFSTART = [
  { name: "Plus und 7 Ziffern", to: "+4915112" },
  { name: "Plus und 15 Ziffern", to: "+491511234567890" },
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
  const srv = await starteHermesAufPglite({
    env: { ALLOWED_NUMBERS: "+4915112345678", ALLOWED_COUNTRY_CODES: "*" },
  });
  try {
    await t.test("ungueltige Form -> 400 mit E164_FORMAT_ERROR", async () => {
      for (const { name, to } of FORMAT_FEHLER_AM_ANRUFSTART) {
        const antwort = await antwortDesAnrufstarts(srv, to);
        assert.deepEqual(antwort, { status: 400, error: E164_FORMAT_ERROR }, `${name} muss am Format-Tor mit 400 ${E164_FORMAT_ERROR} enden`);
      }
    });

    await t.test("Plus und 7 bzw. 15 Ziffern -> kein Format-Fehler", async () => {
      for (const { name, to } of KEIN_FORMAT_FEHLER_AM_ANRUFSTART) {
        const antwort = await antwortDesAnrufstarts(srv, to);
        assert.ok(!(antwort.status === 400 && antwort.error === E164_FORMAT_ERROR), `${name} darf nicht am Format-Tor scheitern`);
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
