import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  countryForE164,
  E164,
  homeCountryCode,
  normalizeDialTarget,
  normNum,
} from "../../src/begriffe/rufnummern.ts";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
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
  assert.equal(normNum("+1 (202) 555-0123"), "+12025550123", "das Plus am Anfang bleibt");

  assert.equal(normalizeDialTarget("011491701234567", null), "011491701234567");
  assert.equal(E164.test("011491701234567"), false);
  assert.equal(normalizeDialTarget("8912345678", null), "8912345678", "ohne Heimatland wird aus 10 Ziffern keine US-Nummer");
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

const KUNDEN = {
  privatDeAbsenderUs: { nummer: "+12025554001", angaben: { privateNumber: "+491713920012" } },
  landUs: { nummer: "+12025554008", angaben: { country: "US" } },
  landUsAbsenderDe: { nummer: "+491701234567", angaben: { country: "US", privateNumber: "+15005550006" } },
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

describe("POST /api/calls wählt nach dem Heimatland des Kunden: erst private Nummer, dann eigene Hermes-Nummer", () => {
  let srv;
  let abbrechend;
  before(async () => {
    abbrechend = await starteAbbrechendeAttrappe("wahl", KUNDEN_IDS);
    srv = await starteHermesAufTestdatenbank({ env: { ...abbrechend.env, ALLOWED_COUNTRY_CODES: "+1,+49" }, seed: saat() });
  });
  after(async () => {
    await srv?.stop();
    await abbrechend?.close();
  });

  async function waehle(kunde, to) {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Tenant": kunde },
      body: JSON.stringify({ to, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
    });
    return { status: antwort.status, error: (await antwort.json()).error };
  }

  const anrufeVon = async (kunde) => (await srv.leseSpeicher()).calls.filter((call) => call.tenantId === kunde);

  test("Deutsche private Nummer und US-Absender: 01713920012 geht als genau ein Wählauftrag an +491713920012", async () => {
    await waehle("privatDeAbsenderUs", "01713920012");
    const eigene = abbrechend.waehlaufrufe.filter(({ from }) => from === "+12025554001");
    assert.deepEqual(eigene.map(({ to }) => to), ["+491713920012"]);
  });

  test("Kunde in den USA: 9005550123 ist die Mehrwertnummer +19005550123 und steht auf der Sperrliste, es entsteht kein Anruf", async () => {
    assert.deepEqual(await waehle("landUs", "9005550123"), { status: 403, error: "denylist" });
    assert.deepEqual(await anrufeVon("landUs"), []);
  });

  test("Kunde in den USA mit privater US-Nummer und deutschem Absender: 01713920012 wird abgelehnt statt nach Deutschland gewählt", async () => {
    assert.deepEqual(await waehle("landUsAbsenderDe", "01713920012"), { status: 400, error: "invalid_e164" });
    assert.deepEqual(await anrufeVon("landUsAbsenderDe"), []);
  });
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
