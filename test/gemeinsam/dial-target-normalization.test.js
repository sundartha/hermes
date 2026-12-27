import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  allowedPrivateNumberCodes,
  countryAllowed,
  countryForE164,
  E164,
  homeCountryCode,
  normalizeDialTarget,
  normNum,
} from "../../src/begriffe/rufnummern.ts";
import { seedState, OWNER_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { kontingentSaat } from "./kontingent-saat.js";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "./vorspann-fahrzeug.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

test("homeCountryCode (Heimatland-Ableitung)", async (t) => {
  await t.test("erste bekannte Heimatland-Vorwahl gewinnt (Praezedenz der Kandidaten, GAP-25)", () => {
    assert.equal(homeCountryCode(["+491713920012"]), "+49");
    assert.equal(homeCountryCode(["+33612345678", "+491713920012"]), "+33");
    assert.equal(homeCountryCode(["+15005550006", "+491713920012"], "US"), "+1");
  });

  await t.test("NANP-Kandidat OHNE bestaetigtes Tenant-Herkunftsland wird uebersprungen (Review-Fix Runde 2)", () => {
    assert.equal(homeCountryCode(["+15005550006", "+491713920012"]), "+49");
    assert.equal(homeCountryCode(["+15005550006", "+491713920012"], "DE"), "+49");
    assert.equal(homeCountryCode(["+15005550006", "+491713920012"], null), "+49");
  });

  await t.test("kein bekanntes Wahl-Heimatland -> null (fail-closed)", () => {
    assert.equal(homeCountryCode(["+15005550006"], "US"), "+1");
    assert.equal(homeCountryCode(["+15005550006"]), null, "Review-Fix Runde 2: unbestaetigtes NANP -> null");
    assert.equal(homeCountryCode([]), null);
    assert.equal(homeCountryCode([null, undefined, 12345, ""]), null);
    assert.equal(homeCountryCode(["+390612345678"]), null);
  });
});

test("normalizeDialTarget (Telefon-Konvention)", async (t) => {
  await t.test("fuehrende 0 + Heimatland -> Vorwahl ersetzt die 0", () => {
    assert.equal(normalizeDialTarget("01713920012", "+49"), "+491713920012");
    assert.equal(normalizeDialTarget("0612345678", "+33"), "+33612345678");
  });

  await t.test("fuehrende 0 OHNE Heimatland -> unveraendert (E164-Gate lehnt ab)", () => {
    assert.equal(normalizeDialTarget("01713920012", null), "01713920012");
  });

  await t.test("00 -> + (unabhaengig vom Heimatland, Ausland geht immer)", () => {
    assert.equal(normalizeDialTarget("00491713920012", null), "+491713920012");
    assert.equal(normalizeDialTarget("0041791234567", "+49"), "+41791234567");
  });

  await t.test("+ und nicht-praefixte Eingaben unveraendert", () => {
    assert.equal(normalizeDialTarget("+491713920012", "+49"), "+491713920012");
    assert.equal(normalizeDialTarget("491713920012", "+49"), "491713920012");
  });

  await t.test("Raender: Nicht-String -> '', Kurz-Eingaben bleiben E164-ungueltig", () => {
    assert.equal(normalizeDialTarget(null, "+49"), "");
    assert.equal(normalizeDialTarget(undefined, "+49"), "");
    assert.equal(normalizeDialTarget("", "+49"), "");
    assert.equal(normalizeDialTarget("0", "+49"), "+49");
    assert.equal(normalizeDialTarget("00", "+49"), "+");
  });
});

test("NANP-Schreibweisen: normNum entfernt nur Trennzeichen (OUT-06/GAP-25)", () => {
  assert.equal(normNum("(212) 555-0123"), "2125550123", "Klammern/Leerzeichen/Bindestrich entfernt");
  assert.equal(normNum("212-555-0123"), "2125550123");

  assert.equal(normalizeDialTarget("011491701234567", null), "011491701234567");
  assert.equal(E164.test("011491701234567"), false);
});

test("OUT-17 (Mechanismus, gruen) - normNum bereinigt US-Trennzeichen-Schreibweisen korrekt", () => {
  assert.equal(normNum("+1 (202) 555-0123"), "+12025550123");
  assert.equal(normNum("+1-202-555-0123"), "+12025550123");
  assert.equal(normNum("+12025550123"), "+12025550123", "idempotent auf bereits kanonischer Form");
});

test("kein stiller Landeswechsel bei der Wahl-Normalisierung (GAP-25)", () => {
  assert.equal(
    normalizeDialTarget("011441234567", "+49"),
    "011441234567",
    "SOLL: NANP-Auslandsvorwahl '011' darf NICHT als fuehrende 0 fehlinterpretiert werden",
  );
  assert.equal(
    normalizeDialTarget("0114155501234", "+49"),
    "0114155501234",
    "SOLL: dito - keine deutsche Nummer aus einer '011'-Eingabe materialisieren",
  );

  assert.equal(normalizeDialTarget("2125550123", "+1"), "+12125550123");
  assert.equal(normalizeDialTarget("1-415-555-0123", "+1"), "+14155550123");
});

test("NANP-Heimatland: 011/1+10/10 Ziffern werden korrekt aufgeloest", () => {
  assert.equal(normalizeDialTarget("011441234567", "+1"), "+441234567", "011 = NANP-Auslandsvorwahl");
  assert.equal(normalizeDialTarget("14155550123", "+1"), "+14155550123", "1 + 10 Ziffern = nationale Schreibweise");
  assert.equal(normalizeDialTarget("2125550123", "+1"), "+12125550123", "10 Ziffern = blanke Teilnehmernummer");
  assert.equal(normalizeDialTarget("1-415-555-0123", "+1"), "+14155550123", "Trennzeichen werden entfernt");
  assert.equal(normalizeDialTarget("01713920012", "+1"), "01713920012", "unbekannte Form bleibt unveraendert");
});

test("NANP-Heimatland: NPA/NXX-Plausibilitaet wird geprueft statt geraten (Review-Fix Runde 1)", () => {
  assert.equal(normalizeDialTarget("0301234567", "+1"), "0301234567", "NPA darf nicht mit 0 beginnen");
  assert.equal(normalizeDialTarget("1234567890", "+1"), "1234567890", "NPA darf nicht mit 1 beginnen");
  assert.equal(normalizeDialTarget("2101234567", "+1"), "2101234567", "NXX darf nicht mit 0 beginnen");
  assert.equal(normalizeDialTarget("2111234567", "+1"), "2111234567", "NXX darf nicht mit 1 beginnen");
  assert.equal(normalizeDialTarget("10301234567", "+1"), "10301234567", "dito fuer 1+10 Ziffern (NPA)");
  assert.equal(normalizeDialTarget("2125550123", "+1"), "+12125550123");
  assert.equal(normalizeDialTarget("12125550123", "+1"), "+12125550123");
});

test("NANP-Heimatland: '00'-Praefix bleibt die ITU-Auslandsvorwahl (Review-Fix Runde 1)", () => {
  assert.equal(normalizeDialTarget("0049173123456", "+1"), "+49173123456");
  assert.equal(normalizeDialTarget("0044207123456", "+1"), "+44207123456");
  assert.equal(normalizeDialTarget("011441234567", "+1"), "+441234567");
});

test("UK-Ortsnetze 0113-0118 bleiben byte-identisch (K3-Regressionsschutz)", () => {
  assert.equal(normalizeDialTarget("01131234567", "+44"), "+441131234567");
  assert.equal(normalizeDialTarget("01179123456", "+44"), "+441179123456");
  assert.equal(normalizeDialTarget("01181234567", "+44"), "+441181234567");
});

test("DE/FR-Wahlpfad byte-identisch (Bestandskunden unberuehrt)", () => {
  assert.equal(normalizeDialTarget("01713920012", "+49"), "+491713920012");
  assert.equal(normalizeDialTarget("0612345678", "+33"), "+33612345678");
  assert.equal(normalizeDialTarget("0049151234567", "+49"), "+49151234567");
  assert.equal(normalizeDialTarget("011441234567", "+49"), "011441234567", "GAP-25: neu unveraendert");
});

const DE_TARGET_E164 = "+491713920012";
const DE_TARGET_NATIONAL = "01713920012";
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const ANBIETER_BRICHT_AB = 500;

const KUNDEN = {
  privatDeNational: { nummer: "+12025554001", angaben: { privateNumber: DE_TARGET_E164 } },
  privatDeItu: { nummer: "+12025554002", angaben: { privateNumber: DE_TARGET_E164 } },
  privatDeE164: { nummer: "+12025554003", angaben: { privateNumber: DE_TARGET_E164 } },
  nurDeAbsender: { nummer: "+4915799990001" },
  telnyxZiel: { nummer: "+4915799990002" },
  nurUsAbsenderNational: { nummer: "+12025554004" },
  nurUsAbsenderItu: { nummer: "+12025554005" },
  nurUsAbsenderUnplausibel: { nummer: "+12025554006" },
  landUs: { nummer: "+12025554007", angaben: { country: "US" } },
  landUsSperrliste: { nummer: "+12025554008", angaben: { country: "US" } },
  landDeUsAbsender: { nummer: "+12025554009", angaben: { country: "DE" } },
  landUsDeAbsender: { nummer: "+491701234567", angaben: { country: "US", privateNumber: "+15005550006" } },
};
const KUNDEN_IDS = Object.keys(KUNDEN);

const saat = () =>
  seedState({
    tenants: Object.entries(KUNDEN).map(([id, { angaben }]) => ({
      id,
      status: "active",
      firstName: "Jonas",
      ownerName: "Jonas Beispiel",
      kycLevel: "card",
      ...kontingentSaat(),
      ...angaben,
    })),
    numbers: Object.entries(KUNDEN).map(([tenantId, { nummer }]) => vorspannSeedNummer({ tenantId, nummer })),
    profiles: Object.fromEntries(KUNDEN_IDS.map((id) => [id, { maxCallsPerHour: null }])),
  });

let srv;

async function waehle(kunde, to) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kunde },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
  });
  return { status: antwort.status, error: (await antwort.json()).error };
}

async function gewaehlteZiele(kunde) {
  const { calls } = await srv.leseSpeicher();
  const eigene = calls.filter((call) => call.tenantId === kunde && call.direction === "outbound");
  return eigene.map((call) => call.to);
}

async function pruefeGewaehlt(kunde, { eingabe, ziel }) {
  const { status, error } = await waehle(kunde, eingabe);
  assert.equal(status, ANBIETER_BRICHT_AB, `${eingabe} muss alle Sperren passieren und erst am abbrechenden Anbieter scheitern (${error})`);
  assert.deepEqual(await gewaehlteZiele(kunde), [ziel], `${eingabe} wird als ${ziel} gewaehlt`);
}

async function pruefeAbgelehnt(kunde, { eingabe, status, error }) {
  const vorher = await gewaehlteZiele(kunde);
  assert.deepEqual(await waehle(kunde, eingabe), { status, error }, `${eingabe} wird abgelehnt`);
  assert.deepEqual(await gewaehlteZiele(kunde), vorher, `${eingabe} legt keinen Anruf an`);
}

const UNGUELTIG = { status: HTTP_BAD_REQUEST, error: "invalid_e164" };

describe("POST /api/calls: nationale Schreibweise wird deterministisch normalisiert", () => {
  let abbrechend;
  before(async () => {
    abbrechend = await starteAbbrechendeAttrappe("wahl", KUNDEN_IDS);
    srv = await starteHermesAufPglite({ env: { ...abbrechend.env, ALLOWED_COUNTRY_CODES: "+1,+49" }, seed: saat() });
  });
  after(async () => {
    await srv?.stop();
    await abbrechend?.close();
  });

  test("private Nummer (DE) geht vor US-Absendernummer: '0171...' wird +49", () =>
    pruefeGewaehlt("privatDeNational", { eingabe: DE_TARGET_NATIONAL, ziel: DE_TARGET_E164 }));

  test("ohne private Nummer gilt das Land der Absendernummer (DE)", () =>
    pruefeGewaehlt("nurDeAbsender", { eingabe: DE_TARGET_NATIONAL, ziel: DE_TARGET_E164 }));

  test("Telnyx wählt die Nummer mit Landesvorwahl, wenn der Kunde sie in nationaler Schreibweise angibt", async () => {
    await waehle("telnyxZiel", "01713920012");
    const eigene = abbrechend.waehlaufrufe.filter(({ from }) => from === "+4915799990002");
    assert.deepEqual(eigene.map(({ to }) => to), ["+491713920012"], "genau ein Wählauftrag an Telnyx, mit Landesvorwahl");
  });

  test("nur US-Absendernummer: eine fuehrende 0 wird abgelehnt statt geraten", () =>
    pruefeAbgelehnt("nurUsAbsenderNational", { eingabe: DE_TARGET_NATIONAL, ...UNGUELTIG }));

  test("'0049' wird +49, eine 0 hinter der Landesvorwahl wird abgelehnt", async () => {
    await pruefeGewaehlt("privatDeItu", { eingabe: `0049${DE_TARGET_NATIONAL.slice(1)}`, ziel: DE_TARGET_E164 });
    await pruefeAbgelehnt("privatDeItu", { eingabe: `0049${DE_TARGET_NATIONAL}`, ...UNGUELTIG });
  });

  test("eine E.164-Eingabe bleibt unveraendert", () =>
    pruefeGewaehlt("privatDeE164", { eingabe: DE_TARGET_E164, ziel: DE_TARGET_E164 }));

  test("Kunde in den USA: 10 Ziffern werden +1", () =>
    pruefeGewaehlt("landUs", { eingabe: "2125550123", ziel: "+12125550123" }));

  test("Kunde in den USA: 9005550123 wird +1900 und steht auf der Sperrliste", () =>
    pruefeAbgelehnt("landUsSperrliste", { eingabe: "9005550123", status: HTTP_FORBIDDEN, error: "denylist" }));

  test("Kunde in Deutschland mit US-Absendernummer: 10 Ziffern werden nicht zu einem US-Ziel", () =>
    pruefeAbgelehnt("landDeUsAbsender", { eingabe: "8912345678", ...UNGUELTIG }));

  test("Kunde in den USA mit deutscher Absendernummer: eine fuehrende 0 wird nicht zu einem deutschen Ziel", () =>
    pruefeAbgelehnt("landUsDeAbsender", { eingabe: DE_TARGET_NATIONAL, ...UNGUELTIG }));

  test("nur US-Absendernummer: '0049...' wird +49", () =>
    pruefeGewaehlt("nurUsAbsenderItu", { eingabe: `0049${DE_TARGET_NATIONAL.slice(1)}`, ziel: DE_TARGET_E164 }));

  test("nur US-Absendernummer: 10 Ziffern, die keine US-Nummer sein koennen, werden abgelehnt", () =>
    pruefeAbgelehnt("nurUsAbsenderUnplausibel", { eingabe: "0301234567", ...UNGUELTIG }));
});

test("Annahme: Default-Owner-Testnummer ist ein NANP-Heimatland", () => {
  assert.equal(homeCountryCode([OWNER_TEST_NUMBER.e164], "US"), "+1");
});

test("[NIE1] countryAllowed: nur erlaubte Vorwahl oder '*', leer und Nicht-String abgelehnt", () => {
  assert.equal(countryAllowed("+491713920012", ["+49"]), true);
  assert.equal(countryAllowed("+41791234567", ["+49"]), false);
  assert.equal(countryAllowed("+41791234567", ["+49", "+41"]), true);
  assert.equal(countryAllowed("+99123456789", ["*"]), true);
  assert.equal(countryAllowed("+491713920012"), true);
  assert.equal(countryAllowed("+41791234567"), false);
  assert.equal(countryAllowed("", ["*"]), false);
  assert.equal(countryAllowed("", ["+49"]), false);
  assert.equal(countryAllowed(null, ["*"]), false);
  assert.equal(countryAllowed(undefined, ["*"]), false);
  assert.equal(countryAllowed(491713920012, ["*"]), false);
  assert.equal(countryAllowed(["+49"], ["*"]), false);
});

test("[NIE1] allowedPrivateNumberCodes: NANP +1, sechs Laender eigene Vorwahl, sonst +49", () => {
  assert.deepEqual(allowedPrivateNumberCodes("US"), ["+1"]);
  assert.deepEqual(allowedPrivateNumberCodes("ca"), ["+1"]);
  assert.deepEqual(allowedPrivateNumberCodes("DE"), ["+49"]);
  assert.deepEqual(allowedPrivateNumberCodes("AT"), ["+43"]);
  assert.deepEqual(allowedPrivateNumberCodes("CH"), ["+41"]);
  assert.deepEqual(allowedPrivateNumberCodes("FR"), ["+33"]);
  assert.deepEqual(allowedPrivateNumberCodes("GB"), ["+44"]);
  assert.deepEqual(allowedPrivateNumberCodes("IE"), ["+353"]);
  assert.deepEqual(allowedPrivateNumberCodes("fr"), ["+33"]);
  assert.deepEqual(allowedPrivateNumberCodes("JP"), ["+49"]);
  assert.deepEqual(allowedPrivateNumberCodes(undefined), ["+49"]);
  assert.deepEqual(allowedPrivateNumberCodes(null), ["+49"]);
});

test("[NIE2] normalizeDialTarget: 011 bleibt in +49 und +33, NANP-Formen und Randfaelle", () => {
  assert.equal(normalizeDialTarget("011441234567", "+49"), "011441234567");
  assert.equal(normalizeDialTarget("011441234567", "+33"), "011441234567");
  assert.equal(normalizeDialTarget("011441234567", "+44"), "+4411441234567");
  assert.equal(normalizeDialTarget("2125550123", "+1"), "+12125550123");
  assert.equal(normalizeDialTarget("12125550123", "+1"), "+12125550123");
  assert.equal(normalizeDialTarget("22125550123", "+1"), "22125550123");
  assert.equal(normalizeDialTarget("+12125550123", "+1"), "+12125550123");
  assert.equal(normalizeDialTarget("0049171392001", "+1"), "+49171392001");
  assert.equal(normalizeDialTarget("0612345678", "+33"), "+33612345678");
  assert.equal(normalizeDialTarget("00491713920012", "+33"), "+491713920012");
});

test("[NIE3] countryForE164: Land je Vorwahl, null fuer Ungueltiges", () => {
  assert.equal(countryForE164("+491713920012"), "DE");
  assert.equal(countryForE164("+436641234567"), "AT");
  assert.equal(countryForE164("+41791234567"), "CH");
  assert.equal(countryForE164("+33612345678"), "FR");
  assert.equal(countryForE164("+447911123456"), "GB");
  assert.equal(countryForE164("+353871234567"), "IE");
  assert.equal(countryForE164("+15005550006"), null);
  assert.equal(countryForE164("+49abc"), null);
  assert.equal(countryForE164("491713920012"), null);
  assert.equal(countryForE164("+0491713920012"), null);
  assert.equal(countryForE164(""), null);
  assert.equal(countryForE164(null), null);
  assert.equal(countryForE164(491713920012), null);
  assert.equal(countryForE164({ toString: () => "+491713920012" }), null);
});

const NANP_HEIMAT = "+1";
const US_NUMMER_OHNE_VORWAHL = "2125550123";
const US_NUMMER_MIT_VORWAHL_1 = "12125550123";
const US_NUMMER_E164 = "+12125550123";

test("NANP-Heimatland: Nummern mit und ohne Vorwahl 1 werden zu +1 (Absicherung)", () => {
  assert.equal(normalizeDialTarget(US_NUMMER_OHNE_VORWAHL, NANP_HEIMAT), US_NUMMER_E164);
  assert.equal(normalizeDialTarget(US_NUMMER_MIT_VORWAHL_1, NANP_HEIMAT), US_NUMMER_E164);
  assert.equal(normalizeDialTarget("0049+", NANP_HEIMAT), "+49+", "00 wird auch vor einem Plus am Ende zu +");
  assert.equal(normalizeDialTarget(US_NUMMER_E164, NANP_HEIMAT), US_NUMMER_E164);
});
