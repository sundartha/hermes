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

const PLUS_6_ZIFFERN = "+491712";
const PLUS_7_ZIFFERN = "+4917123";
const PLUS_15_ZIFFERN = "+491711234567890";
const PLUS_16_ZIFFERN = "+4917112345678901";
const MIT_BUCHSTABEN = "+49171abc45678";
const ARABISCH_INDISCHE_ZIFFERN = "+٤٩١٧١٢٣٤٥٦٧٨";

const E164_GRENZFAELLE = [
  { fall: "Plus + 7 Ziffern", nummer: PLUS_7_ZIFFERN, erlaubt: true },
  { fall: "Plus + 15 Ziffern", nummer: PLUS_15_ZIFFERN, erlaubt: true },
  { fall: "Plus + 6 Ziffern", nummer: PLUS_6_ZIFFERN, erlaubt: false },
  { fall: "Plus + 16 Ziffern", nummer: PLUS_16_ZIFFERN, erlaubt: false },
  { fall: "0 direkt nach dem Plus", nummer: "+0171234567", erlaubt: false },
  { fall: "ohne Plus", nummer: "4917212345678", erlaubt: false },
  { fall: "mit Buchstaben", nummer: MIT_BUCHSTABEN, erlaubt: false },
  { fall: "leer", nummer: "", erlaubt: false },
  { fall: "mit abschliessendem Zeilenumbruch", nummer: "+4917212345678\n", erlaubt: false },
  { fall: "mit arabisch-indischen Ziffern", nummer: ARABISCH_INDISCHE_ZIFFERN, erlaubt: false },
];

test("E164 an den Raendern der Regel", async (t) => {
  for (const { fall, nummer, erlaubt } of E164_GRENZFAELLE) {
    await t.test(`${fall} -> ${erlaubt ? "erlaubt" : "abgelehnt"}`, () => {
      assert.equal(E164.test(nummer), erlaubt);
    });
  }
});

test("POST /api/calls: Grenzfaelle der Rufnummern-Form", async (t) => {
  const anbieter = await starteAblehnendeAttrappe(400, "e164-grenzen", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufPglite({ env: { ALLOWED_COUNTRY_CODES: "+49", ...anbieter.env } });
  const starteAnruf = async (to) => {
    const antwort = await placeCallEnglisch(srv, to);
    return { status: antwort.status, error: (await antwort.json()).error };
  };
  const formatFehler = { status: 400, error: E164_FORMAT_ERROR };
  try {
    for (const [fall, to] of [
      ["Plus + 6 Ziffern", PLUS_6_ZIFFERN],
      ["Plus + 16 Ziffern", PLUS_16_ZIFFERN],
      ["mit Buchstaben", MIT_BUCHSTABEN],
      ["mit arabisch-indischen Ziffern", ARABISCH_INDISCHE_ZIFFERN],
    ]) {
      await t.test(`${fall} -> 400 Format-Fehler`, async () => {
        assert.deepEqual(await starteAnruf(to), formatFehler);
      });
    }

    for (const [fall, to] of [
      ["Plus + 7 Ziffern", PLUS_7_ZIFFERN],
      ["Plus + 15 Ziffern", PLUS_15_ZIFFERN],
      ["uebliche Mobilnummer", "+4917212345678"],
    ]) {
      await t.test(`${fall} -> kein Format-Fehler`, async () => {
        assert.notDeepEqual(await starteAnruf(to), formatFehler);
      });
    }

    for (const to of [undefined, null, 12345]) {
      await t.test(`to als ${to} -> 400, der Dienst laeuft weiter`, async () => {
        assert.deepEqual(await starteAnruf(to), { status: 400, error: "to_and_objective_required" }, "to fehlt oder ist kein Text: 400 mit der Kennung to_and_objective_required");
        assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
      });
    }
  } finally {
    await srv.stop();
    await anbieter.close();
  }
});
