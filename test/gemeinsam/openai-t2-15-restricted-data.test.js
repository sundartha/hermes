import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { findRestrictedData, maskRestrictedText, firstRestrictedField } from "../../src/sperrdaten/restricted-data.ts";
import { MCP_TEXTS, MCP_ERROR_CODE } from "../../src/i18n/eingang.ts";
import { toolErrorText } from "../../src/mcp/mcp-tools.js";
import {
  startIdp,
  mcpPost,
  toolCall,
  readToolResult,
  seedState,
  seedCall,
  stdioServerTransport,
} from "../helpers.js";
import {
  LANGE_TOKEN,
  PASSWORT_BEISPIEL,
  PEM_RSA_ANFANG,
  PEM_RSA_ENDE,
  PGP_ANFANG,
  PGP_ENDE,
  TOKEN_FORMEN,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "./vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { neueAnrufNummer } from "../anrufe/el-bein-attrappe.js";
import { maskiereAbbrechbar } from "./maskierung-im-worker.mjs";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const TARGET = "+4915112340077";
const VORSPANN_ENV = vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]);
const CALL_EXEMPT_KEYS = ["to", "confirmation_code", "language"];
const CARD = "4111 1111 1111 1111";
const CARD_COMPACT = "4111111111111111";
const SSN_VALUE = "123-45-6789";
const PASSWORD_VALUE = PASSWORT_BEISPIEL;
const IBAN = "DE89 3704 0044 0532 0130 00";
const PHONE_WITHOUT_PLUS = "4917000000001";

const TOKEN_TAIL_CHARS = 16;

function longTokenFixtures() {
  return LANGE_TOKEN;
}

function pemMarker(kind) {
  return kind === "BEGIN" ? PEM_RSA_ANFANG : PEM_RSA_ENDE;
}

function secretFormatFixtures() {
  return [...Object.values(LANGE_TOKEN), ...TOKEN_FORMEN, "xo" + "xb-" + "1234567890-abcdefghijklmnop"];
}

const CARD_POSITIVES = [
  CARD,
  "4111-1111-1111-1111",
  CARD_COMPACT,
  "4111, 1111, 1111, 1111",
  "4111,1111,1111,1111",
  "4111.1111.1111.1111",
  "5555 5555 5555 4444",
  "3782 822463 10005",
  `meine Karte ist ${CARD} vielen dank`,
  `${CARD} 123`,
  `${CARD_COMPACT} 123`,
  `Hausnummer 12 ${CARD}`,
  `Wie telefonisch besprochen: ${CARD}`,
  `Telefon ${CARD}`,
  `IBAN ${IBAN} und Karte ${CARD}`,
];

const GOVERNMENT_ID_POSITIVES = [
  `SSN ${SSN_VALUE}`,
  `my SSN is ${SSN_VALUE}`,
  "Social Security Number: 123 45 6789",
  "passport number 123456789",
  "Steuer-ID: 12 345 678 901",
  "Steueridentifikationsnummer 12345678901",
  "Sozialversicherungsnummer 65 170839 J 003",
  "Personalausweisnummer L01X00T47",
  "Reisepassnummer C01X00T47",
  "Passnr. 12AB34567",
  "Numéro de sécurité sociale : 1 85 05 78 006 084 36",
  "numero de securite sociale 185057800608436",
  "NIR 1 85 05 78 006 084 36",
  "numéro fiscal 1234567890123",
  "numéro de passeport 12AB34567",
];

const LABELED_CREDENTIAL_POSITIVES = [
  `password: ${PASSWORD_VALUE}`,
  `The password is ${PASSWORD_VALUE}`,
  `Passwort ist ${PASSWORD_VALUE}`,
  `Kennwort = ${PASSWORD_VALUE}`,
  "mot de passe est azerty123",
  "Mot de passe : azerty123",
  "PIN ist 1234",
  "my PIN is 4711",
  "TAN: 123456",
  "OTP: 123456",
  "one-time code: 482913",
  "Einmalcode = 12ab34",
];

const NEGATIVES = [
  "+4915112345678",
  "+49 151 12345678",
  "0151 12345678",
  "0049 151 12345678",
  "015112345678",
  "25.09.2026",
  "2026-09-25 14:30",
  "2026-09-25 2026-09-26",
  "14:30",
  "PLZ 10115",
  "Kundennummer 4111 1111 1111 1112",
  "Kundennummer 123456789",
  "1234567890123",
  "+4915112345678 +4915112345679",
  "12345678-1234-4123-8123-123456789012",
  "call_abcdef1234567890",
  "Rechnungen 2021, 2022, 2023, 2024",
  "Zahnarzttermin wegen Zahnschmerzen vereinbaren",
  "Termin beim Hausarzt wegen Diabetes-Kontrolle",
  IBAN,
  "de89370400440532013000",
  "GB82 WEST 1234 5698 7654 32",
  "Pinnwand: 1234",
  "Tankstelle: 12345",
  "Gastank ist 1234",
  "Spin: 12345",
  "Die PIN ist gesperrt.",
  "TAN ist abgelaufen",
  "Mein Kennwort ist geheim, aber ich sage es nicht",
  "kein Passwort noetig, alles offen",
  "The password is required",
  "Reisepassnummer ist abgelaufen seit 2024",
  "Passnummer 2024 verlaengern",
  `Rückrufnummer ${PHONE_WITHOUT_PLUS}`,
  `Rueckrufnummer ${PHONE_WITHOUT_PLUS}`,
  `Rückrufnummer ist ${PHONE_WITHOUT_PLUS}`,
  `Rueckruf unter ${PHONE_WITHOUT_PLUS}`,
  `Rufnummer ${PHONE_WITHOUT_PLUS}`,
  `Tel. ${PHONE_WITHOUT_PLUS}`,
  `Telefon: ${PHONE_WITHOUT_PLUS}`,
  `Mobil ${PHONE_WITHOUT_PLUS}`,
  `Handy ${PHONE_WITHOUT_PLUS}`,
  `Mobile ${PHONE_WITHOUT_PLUS}`,
  `Phone number ${PHONE_WITHOUT_PLUS}`,
  `Please call me back on ${PHONE_WITHOUT_PLUS}`,
  `Callback ${PHONE_WITHOUT_PLUS}`,
  `Numéro de téléphone : ${PHONE_WITHOUT_PLUS}`,
  `numero de telephone ${PHONE_WITHOUT_PLUS}`,
  `Portable ${PHONE_WITHOUT_PLUS}`,
  `Rappel au ${PHONE_WITHOUT_PLUS}`,
];

const CARD_WORD_OVERRIDES_PHONE_CONTEXT = [
  `Rückrufnummer ${PHONE_WITHOUT_PLUS} (Kreditkarte)`,
  `Kreditkarte ${PHONE_WITHOUT_PLUS}`,
  `Karte, Rückruf ${PHONE_WITHOUT_PLUS}`,
  `credit card, phone ${PHONE_WITHOUT_PLUS}`,
  `card ${PHONE_WITHOUT_PLUS}`,
  `carte bancaire, téléphone ${PHONE_WITHOUT_PLUS}`,
  `carte ${PHONE_WITHOUT_PLUS}`,
];

function assertOnlyCategory(texts, category) {
  for (const text of texts) {
    const hits = findRestrictedData(text);
    assert.ok(hits.length > 0, `nicht erkannt: ${text}`);
    assert.ok(hits.every((hit) => hit.category === category), `${text} -> ${JSON.stringify(hits)}`);
  }
}

test("T1a: Zahlungskarten werden erkannt, auch mit Komma-/Punkt-Trennung", () => {
  assertOnlyCategory(CARD_POSITIVES, "payment_card");
});

test("T1b: beschriftete behoerdliche Kennnummern werden erkannt (de/en/fr)", () => {
  assertOnlyCategory(GOVERNMENT_ID_POSITIVES, "government_id");
});

test("T1c: Zugangsdaten werden erkannt - Secret-Formate und beschriftete Werte (de/en/fr)", () => {
  assertOnlyCategory([...secretFormatFixtures(), ...LABELED_CREDENTIAL_POSITIVES], "credential_secret");
});

test("T1d: Fehlalarm-Gegenproben bleiben unerkannt (Rufnummern, Gesundheit, IBAN, Wortgrenzen)", () => {
  for (const negative of NEGATIVES) assert.deepEqual(findRestrictedData(negative), [], negative);
});

test("T1e: ein Kartenwort gibt eine Luhn-gueltige Folge nie als Rufnummer frei", () => {
  assertOnlyCategory(CARD_WORD_OVERRIDES_PHONE_CONTEXT, "payment_card");
});

const MOBILE_WITHOUT_PLUS = "4915112345678";
const ORDER_REFERENCE = "2026092512345";
const ORDER_REFERENCE_OUTSIDE_BRANDS = "2026092512345672";
const ORDER_REFERENCE_STARTING_WITH_ONE = "1234567812345670";
const VISA_TEST_NUMBER = "4532015112830366";
const NOT_A_CARD_BY_CONTEXT = [
  MOBILE_WITHOUT_PLUS,
  `Auftragsnummer ${ORDER_REFERENCE}`,
  `Rechnungsnummer ${ORDER_REFERENCE}`,
  `Invoice ${ORDER_REFERENCE}`,
  `Facture ${ORDER_REFERENCE}`,
  "Diners 3056 930902 5904",
  ORDER_REFERENCE_STARTING_WITH_ONE,
  `Bestellnummer ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
  `Kundennummer ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
  `Vorgangsnummer ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
  `Aktenzeichen ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
  `Order number ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
  `Reference ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
  `Booking ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
  `Numéro de commande ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
  `numero client ${ORDER_REFERENCE_OUTSIDE_BRANDS}`,
];
const CARD_BY_CARD_WORD = [
  `Kreditkarte ${MOBILE_WITHOUT_PLUS}`,
  `Karte: ${ORDER_REFERENCE}`,
  "Kreditkarte 3056 930902 5904",
  `Kreditkarte, Bestellnummer ${CARD_COMPACT}`,
  `credit card, order number ${CARD_COMPACT}`,
  `carte bancaire, facture ${CARD_COMPACT}`,
  `Bestellnummer ${CARD}`,
  `invoice ${VISA_TEST_NUMBER}`,
  `Bestellnummer ${CARD_COMPACT}`,
  `Numéro de commande ${CARD_COMPACT}`,
  `Telefon ${CARD_COMPACT}`,
  ORDER_REFERENCE_OUTSIDE_BRANDS,
];

test("T1e-2: Referenz-/Rufnummernwort oder 13-14 Ziffern ohne Kartenwort -> keine Karte", () => {
  for (const negative of NOT_A_CARD_BY_CONTEXT) assert.deepEqual(findRestrictedData(negative), [], negative);
});

test("T1e-3: ein Kartenwort gewinnt immer, auch bei 13-14 Ziffern und neben Referenzwoertern", () => {
  assertOnlyCategory(CARD_BY_CARD_WORD, "payment_card");
});

test("T1e-4: private Schluessel - Kopfzeile genuegt; ohne END bis Textende, lang mit END als ganzer Block", () => {
  const LONG_KEY_BODY_CHARS = 5000;
  const withoutEnd = `Schluessel: ${pemMarker("BEGIN")}\nMIIEabc123 und weiterer Text`;
  assert.equal(maskRestrictedText(withoutEnd), "Schluessel: [restricted-credential]");
  const longBlock = `${pemMarker("BEGIN")}\n${"A".repeat(LONG_KEY_BODY_CHARS)}\n${pemMarker("END")}`;
  assert.equal(maskRestrictedText(`vorher ${longBlock} danach`), "vorher [restricted-credential] danach");
});

test("T1e-5: PGP-Schluesselblock - Kopfzeile genuegt, mit END als Block, ohne END bis Textende", () => {
  const block = `${PGP_ANFANG}\n\nlQOYBGTest\n${PGP_ENDE}`;
  assert.equal(maskRestrictedText(`A ${block} B`), "A [restricted-credential] B");
  assert.equal(maskRestrictedText(`A ${PGP_ANFANG}\nlQOYBGTest`), "A [restricted-credential]");
});

const IBAN_SAMPLE_SIZE = 400;
const DE_IBAN_BBAN_DIGITS = 18;
const IBAN_DIGIT_BASE = 10;
const IBAN_CHECK_COMPLEMENT = 98n;
const IBAN_MOD97 = 97n;
const IBAN_CHECK_DIGITS_WIDTH = 2;
const DE_COUNTRY_DIGITS = "1314";
const LCG_MULTIPLIER = 1103515245;
const LCG_INCREMENT = 12345;
const LCG_MODULUS = 2147483648;
const LCG_SEED = 20260925;
const IBAN_GROUP_PATTERN = /(.{4})(?=.)/g;

function makeDigitSource(seed) {
  let state = seed;
  return () => {
    state = (state * LCG_MULTIPLIER + LCG_INCREMENT) % LCG_MODULUS;
    return state % IBAN_DIGIT_BASE;
  };
}

function germanIban(nextDigit) {
  const bban = Array.from({ length: DE_IBAN_BBAN_DIGITS }, nextDigit).join("");
  const remainder = BigInt(`${bban}${DE_COUNTRY_DIGITS}00`) % IBAN_MOD97;
  const checkDigits = String(IBAN_CHECK_COMPLEMENT - remainder).padStart(IBAN_CHECK_DIGITS_WIDTH, "0");
  return `DE${checkDigits}${bban}`.replace(IBAN_GROUP_PATTERN, "$1 ");
}

test("T1f: gueltige IBANs werden nie als Karte erkannt und nie maskiert (Stichprobe)", () => {
  const nextDigit = makeDigitSource(LCG_SEED);
  for (let sample = 0; sample < IBAN_SAMPLE_SIZE; sample++) {
    const iban = germanIban(nextDigit);
    assert.deepEqual(findRestrictedData(`IBAN ${iban}`), [], iban);
    assert.equal(maskRestrictedText(`IBAN ${iban}`), `IBAN ${iban}`);
  }
});

test("T1g: maskRestrictedText - Karte ****+letzte 4, Label bleibt, Wert weg, Rest byte-gleich", () => {
  const masked = maskRestrictedText(
    `Karte ${CARD}, SSN ${SSN_VALUE}, password: ${PASSWORD_VALUE} und IBAN ${IBAN} danke`,
  );
  assert.equal(
    masked,
    `Karte ****1111, SSN [restricted-government-id], password: [restricted-credential] und IBAN ${IBAN} danke`,
  );
});

test("T1h: Secret-Formate werden vollstaendig ersetzt, kein Praefix bleibt sichtbar", () => {
  for (const secret of secretFormatFixtures()) {
    const masked = maskRestrictedText(`Mein Key ist ${secret} bitte loeschen`);
    assert.equal(masked, "Mein Key ist [restricted-credential] bitte loeschen", secret);
  }
});

test("T1i: Nicht-String bleibt unveraendert (Aufrufer duerfen blind durchreichen)", () => {
  const NON_STRING_PROBE = 42;
  assert.equal(maskRestrictedText(null), null);
  assert.equal(maskRestrictedText(undefined), undefined);
  assert.equal(maskRestrictedText(NON_STRING_PROBE), NON_STRING_PROBE);
  assert.equal(maskRestrictedText(""), "");
});

test("T1j: firstRestrictedField findet Feldpfad und Kategorie, exemptKeys ausgenommen", () => {
  assert.deepEqual(firstRestrictedField({ to: TARGET, objective: `Karte ${CARD}` }, CALL_EXEMPT_KEYS), {
    category: "payment_card",
    field: "objective",
  });
  assert.deepEqual(
    firstRestrictedField({ to: TARGET, context: { key_facts: ["ok", `SSN ${SSN_VALUE}`] } }, CALL_EXEMPT_KEYS),
    { category: "government_id", field: "context.key_facts" },
  );
  assert.deepEqual(
    firstRestrictedField({ to: TARGET, briefing: `password: ${PASSWORD_VALUE}` }, CALL_EXEMPT_KEYS),
    { category: "credential_secret", field: "briefing" },
  );
  assert.equal(firstRestrictedField({ to: "+4791111111111", objective: "Termin" }, CALL_EXEMPT_KEYS), null);
});

const MEGABYTE_REPEAT = 100000;
const DENSE_HIT_REPEAT = 20000;

const TEXTS_WITHOUT_HIT = {
  "Ziffern und Leerzeichen": "1234567890 ".repeat(MEGABYTE_REPEAT),
  "Buchstaben, Ziffern und Bindestriche": "abcdefghij0123456789-_.".repeat(MEGABYTE_REPEAT),
};

for (const [label, text] of Object.entries(TEXTS_WITHOUT_HIT)) {
  test(`T1k: 1 MB ${label} ohne Treffer wird zu Ende geprueft und bleibt unveraendert`, GRENZE, async (t) => {
    assert.ok((await maskiereAbbrechbar(t, text)) === text, "Text ohne Treffer bleibt unveraendert");
  });
}

const MEGABYTE_CHARS = 1000000;
const JWT_LIKE_REPEAT = 60000;
const PEM_HEADER_REPEAT = 30000;
const OPEN_TOKEN_TEXTS = {
  "ein Schluessel mit 1 MB Laenge": "sk" + "-" + "a".repeat(MEGABYTE_CHARS),
  "viele Token-Anfaenge hintereinander": "eyJaaaaaaaaaaaa.".repeat(JWT_LIKE_REPEAT),
  "viele Schluessel-Kopfzeilen ohne Ende": `${pemMarker("BEGIN")}\n`.repeat(PEM_HEADER_REPEAT),
};

for (const [label, text] of Object.entries(OPEN_TOKEN_TEXTS)) {
  test(`T1l: offenes Token-Muster, ${label}, wird zu Ende geprueft und maskiert`, GRENZE, async (t) => {
    assert.ok((await maskiereAbbrechbar(t, text)).startsWith("[restricted-credential]"), "der Anfang ist maskiert");
  });
}

test("T1m: dicht gepackte Treffer aller drei Kategorien werden zu Ende geprueft und alle maskiert", GRENZE, async (t) => {
  const masked = await maskiereAbbrechbar(t, `${CARD} SSN ${SSN_VALUE} PIN: 12ab34 `.repeat(DENSE_HIT_REPEAT));
  const expected = "****1111 SSN [restricted-government-id] PIN: [restricted-credential] ".repeat(DENSE_HIT_REPEAT);
  assert.ok(masked === expected, "jeder Treffer ist maskiert");
});

const RESTRICTED_ERROR_CODES = [
  MCP_ERROR_CODE.RESTRICTED_PAYMENT_CARD,
  MCP_ERROR_CODE.RESTRICTED_GOVERNMENT_ID,
  MCP_ERROR_CODE.RESTRICTED_CREDENTIAL,
];

test("T2: Ablehnungstext ist englisch, nennt Feld, keine Ziffer, keinen Wert - alle Kategorien", () => {
  for (const code of RESTRICTED_ERROR_CODES) {
    const text = toolErrorText({ code, field: "objective" });
    assert.equal(text, MCP_TEXTS.en.errors[code]("objective"), `${code}: Ablehnungstext ist englisch`);
    assert.ok(text.includes("objective"), code);
    assert.doesNotMatch(text, /\d/, `${code}: keine Ziffer`);
  }
});

const RESTRICTED_INPUTS = [
  { label: "Karte", objective: `Bitte Karte ${CARD} hinterlegen`, leaks: [CARD, CARD_COMPACT] },
  { label: "SSN", objective: `SSN ${SSN_VALUE} beim Amt angeben`, leaks: [SSN_VALUE] },
  { label: "Passwort", objective: `Login pruefen, password: ${PASSWORD_VALUE}`, leaks: [PASSWORD_VALUE] },
];

const ALLOWED_INPUTS = [
  "Zahnarzttermin wegen Zahnschmerzen vereinbaren",
  `Termin vereinbaren, Rückrufnummer ${PHONE_WITHOUT_PLUS}`,
  `Termin vereinbaren, Rueckrufnummer ${PHONE_WITHOUT_PLUS}`,
  `Rechnung klaeren, IBAN ${IBAN}`,
  "Rueckruf unter 0151 12345678 am 25.09.2026 um 14:30, Kundennummer 4111 1111 1111 1112, PLZ 10115",
];

async function callTool({ srv, token = null, name, args }) {
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall(name, args)));
}

function assertRejectedWithoutLeak(result, { field, leaks }) {
  assert.equal(result.isError, true, JSON.stringify(result));
  const [{ text }] = result.content;
  assert.ok(text.includes(field), text);
  const whole = JSON.stringify(result);
  for (const leak of leaks) assert.ok(!whole.includes(leak), `Treffer im Ergebnis: ${leak}`);
}

let numbersUsed = 0;
const nextNumber = () => neueAnrufNummer((numbersUsed += 1));

const dialOrders = (srv, to) => srv.vorspannAttrappe.waehlaufrufe.filter((order) => order.to === to);

async function assertNobodyCalled(srv, to) {
  const { calls } = await srv.leseSpeicher();
  assert.deepEqual(calls.filter((call) => call.to === to), [], "kein Anruf-Datensatz entstanden");
  assert.deepEqual(dialOrders(srv, to), [], "der Telefonie-Anbieter bekommt keinen Waehlauftrag");
}

function placeCallArgs(to, objective, rest = {}) {
  return { to, objective, opening_sentence: satzAusAuftrag(objective), language: "de", ...rest };
}

async function startCall(srv, to, objective) {
  await srv.sql("DELETE FROM leitungsplatz");
  const result = await callTool({ srv, name: "place_call", args: placeCallArgs(to, objective) });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const callId = result.structuredContent.call_id;
  const { calls } = await srv.leseSpeicher();
  assert.equal(calls.find((call) => call.id === callId)?.to, to, `eigener Anruf fuer: ${objective}`);
  assert.equal(dialOrders(srv, to).length, 1, "der Telefonie-Anbieter bekommt genau einen Waehlauftrag");
}

function tokenLeaks(token) {
  return [token, token.slice(-TOKEN_TAIL_CHARS)];
}

describe("T3 (Draht HTTP Legacy): place_call", () => {
  let srv;
  before(async () => {
    srv = await starteHermesAufPglite({ env: { ...VORSPANN_ENV, ALLOWED_COUNTRY_CODES: "*", MCP_UI_ENABLED: "true" } });
  }, GRENZE);
  after(() => srv?.stop(), GRENZE);

  async function assertRejected(objective, { rest, field, leaks }) {
    const to = nextNumber();
    const result = await callTool({ srv, name: "place_call", args: placeCallArgs(to, objective, rest) });
    assertRejectedWithoutLeak(result, { field, leaks });
    await assertNobodyCalled(srv, to);
  }

  for (const { label, objective, leaks } of RESTRICTED_INPUTS) {
    test(`T3a: ${label} im Auftrag -> isError, kein Treffer im Text, kein Anruf`, GRENZE, () =>
      assertRejected(objective, { field: "objective", leaks }));

    test(`T3d: ${label} im briefing -> isError, kein Treffer im Text, kein Anruf`, GRENZE, () =>
      assertRejected("Termin vereinbaren", { rest: { briefing: objective }, field: "briefing", leaks }));
  }

  for (const objective of ALLOWED_INPUTS) {
    test(`T3b: Fehlalarm-Gegenprobe startet einen eigenen Anruf: ${objective}`, GRENZE, () =>
      startCall(srv, nextNumber(), objective));
  }

  test("T3c: Treffer in context.key_facts nennt den Feldpfad, kein Anruf", GRENZE, () =>
    assertRejected("Termin vereinbaren", {
      rest: { context: { key_facts: ["Kundin seit 2020", `SSN ${SSN_VALUE}`] } },
      field: "context.key_facts",
      leaks: [SSN_VALUE],
    }));

  test("T3e: to selbst Luhn-gueltig mit '+' wird NIE abgelehnt", GRENZE, () => startCall(srv, "+4791111111111", "Termin"));

  for (const [label, token] of Object.entries(longTokenFixtures())) {
    test(`T3f: langes Token (${label}) im briefing -> isError, kein Token-Rest, kein Anruf`, GRENZE, () =>
      assertRejected("Termin", { rest: { briefing: `Key ${token}` }, field: "briefing", leaks: tokenLeaks(token) }));
  }
});

const CALL_STARTED_MS_AGO = 60000;
const CALL_ANSWERED_MS_AGO = 55000;
const SEED_CALL_ID = "call_t2_15_seed";
const SEED_RUNNING_CALL_ID = "call_t2_15_seed_running";
const TOKEN_CALL_ID = "call_t2_15_token";
const TOKEN_RUNNING_CALL_ID = "call_t2_15_token_running";
const SEED_COUNTERPARTY = "+4915112345678";
const ALL_RESTRICTED = `Karte ${CARD}, SSN ${SSN_VALUE}, password: ${PASSWORD_VALUE}`;
const RAW_LEAKS = [CARD, CARD_COMPACT, SSN_VALUE, PASSWORD_VALUE];

const SEED_TIME = seedCall().startedAt;
const beforeSeed = (ms) => new Date(Date.parse(SEED_TIME) - ms).toISOString();

function runningTranscriptCall(id, transcript) {
  return seedCall({
    id,
    direction: "outbound",
    to: SEED_COUNTERPARTY,
    status: "active",
    startedAt: beforeSeed(CALL_STARTED_MS_AGO),
    answeredAt: beforeSeed(CALL_ANSWERED_MS_AGO),
    transcript,
  });
}

function runningRestrictedCall() {
  return runningTranscriptCall(SEED_RUNNING_CALL_ID, [
    { role: "agent", text: "Guten Tag, wie kann ich helfen?" },
    { role: "counterparty", text: `${ALL_RESTRICTED} und IBAN ${IBAN}` },
  ]);
}

function seededTranscriptState(extraCalls = []) {
  const call = seedCall({
    id: SEED_CALL_ID,
    direction: "outbound",
    to: SEED_COUNTERPARTY,
    status: "completed",
    startedAt: beforeSeed(CALL_STARTED_MS_AGO),
    answeredAt: beforeSeed(CALL_ANSWERED_MS_AGO),
    endedAt: SEED_TIME,
    transcript: [
      { role: "agent", text: "Guten Tag, wie kann ich helfen?" },
      { role: "counterparty", text: `${ALL_RESTRICTED} und IBAN ${IBAN}` },
    ],
    summary: `Kunde nannte ${ALL_RESTRICTED}. IBAN ${IBAN} fuer die Rechnung.`,
    result: {
      outcome: `Bestaetigt, Karte ${CARD} notiert.`,
      commitments: [`Prueft SSN ${SSN_VALUE}`],
      counterpartyCommitments: [`Aendert password: ${PASSWORD_VALUE}`],
      openPoints: [`IBAN ${IBAN} noch zu pruefen`],
      nextSteps: [{ who: "customer", what: ALL_RESTRICTED, until: null }],
      reached: "person",
      counterpartyAnswer: { kind: "agreed", text: ALL_RESTRICTED },
    },
    inboxEntryAt: SEED_TIME,
    from: SEED_COUNTERPARTY,
  });
  const actionItem = {
    id: "ai_t2_15_seed",
    callId: call.id,
    text: `${ALL_RESTRICTED} im System hinterlegen`,
    type: "todo",
    done: false,
    createdAt: SEED_TIME,
  };
  call.actionItemIds = [actionItem.id];
  return seedState({ calls: [call, ...extraCalls], actionItems: [actionItem] });
}

function assertMasked(payload) {
  const whole = JSON.stringify(payload);
  for (const leak of RAW_LEAKS) assert.ok(!whole.includes(leak), `Rohwert sichtbar: ${leak}`);
  assert.match(whole, /\*\*\*\*1111/);
  assert.match(whole, /\[restricted-government-id\]/);
  assert.match(whole, /\[restricted-credential\]/);
}

function longTokenCalls() {
  const spoken = Object.values(longTokenFixtures()).join(" ");
  const transcript = [{ role: "counterparty", text: `Meine Schluessel: ${spoken}` }];
  const ended = seedCall({
    id: TOKEN_CALL_ID,
    direction: "outbound",
    to: SEED_COUNTERPARTY,
    status: "completed",
    startedAt: beforeSeed(CALL_STARTED_MS_AGO),
    answeredAt: beforeSeed(CALL_ANSWERED_MS_AGO),
    endedAt: SEED_TIME,
    transcript,
    summary: `Genannt: ${spoken}`,
    result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
    from: SEED_COUNTERPARTY,
  });
  return [ended, runningTranscriptCall(TOKEN_RUNNING_CALL_ID, transcript)];
}

describe("T4/T5 (Draht HTTP Legacy): Rueckfragen und Ausgaben", () => {
  let srv;
  before(async () => {
    srv = await starteHermesAufPglite({
      env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", MCP_UI_ENABLED: "true" },
      seed: seededTranscriptState([runningRestrictedCall(), ...longTokenCalls()]),
    });
  }, GRENZE);
  after(() => srv?.stop(), GRENZE);

  test("T4: answer_consult mit Karte/SSN/Passwort -> Restricted-Text VOR dem Hop", GRENZE, async () => {
    const answer = (text) =>
      callTool({ srv, name: "answer_consult", args: { call_id: "call_unbekannt_xyz", event_id: "c0", answers: [text] } });
    const rejectedTexts = new Set();
    for (const input of RESTRICTED_INPUTS) {
      const result = await answer(input.objective);
      assertRejectedWithoutLeak(result, { field: "answers", leaks: input.leaks });
      rejectedTexts.add(result.content[0].text);
    }
    const harmless = await answer("Ja");
    assert.ok(!rejectedTexts.has(harmless.content[0].text), harmless.content[0].text);
  });

  const OUTPUT_TOOLS = [
    { name: "get_call_result", args: { call_id: SEED_CALL_ID, language: "en" } },
    { name: "await_call_event", args: { call_id: SEED_CALL_ID } },
    { name: "get_call_status", args: { call_id: SEED_RUNNING_CALL_ID, language: "en" } },
    { name: "list_calls", args: { language: "en" } },
    { name: "list_action_items", args: {} },
  ];
  for (const { name, args } of OUTPUT_TOOLS) {
    test(`T5: ${name} maskiert alle drei Kategorien`, GRENZE, async () => {
      assertMasked(await callTool({ srv, name, args }));
    });
  }

  test("T5: check_inbox maskiert alle drei Kategorien, IBAN und Rufnummer bleiben sichtbar", GRENZE, async () => {
    const result = await callTool({ srv, name: "check_inbox", args: {} });
    assertMasked(result);
    const inbox = JSON.stringify(result);
    assert.ok(inbox.includes(IBAN), "IBAN bleibt unmaskiert");
    assert.ok(inbox.includes(SEED_COUNTERPARTY), "Rufnummer bleibt sichtbar");
  });

  test("T5: der Store behaelt die Rohwerte", GRENZE, async () => {
    const rawStore = JSON.stringify(await srv.leseSpeicher());
    for (const leak of [CARD, SSN_VALUE, PASSWORD_VALUE]) assert.ok(rawStore.includes(leak), leak);
  });

  for (const [name, callId] of [["get_call_status", TOKEN_RUNNING_CALL_ID], ["get_call_result", TOKEN_CALL_ID]]) {
    test(`T5b: ${name} maskiert lange Tokens im Transkript ganz`, GRENZE, async () => {
      const whole = JSON.stringify(await callTool({ srv, name, args: { call_id: callId, language: "en" } }));
      for (const leak of Object.values(longTokenFixtures()).flatMap(tokenLeaks)) {
        assert.ok(!whole.includes(leak), `${name}: Token-Rest sichtbar`);
      }
      assert.match(whole, /\[restricted-credential\]/);
    });
  }
});

test("T6 (Draht HTTP OAuth): place_call mit Karte/SSN/Passwort -> isError, kein Anruf; get_call_status maskiert", GRENZE, async () => {
  const idp = await startIdp();
  const OWNER_SUB = "owner-sub-t2-15";
  let srv;
  try {
    srv = await starteHermesAufPglite({
      env: {
        MCP_AUTH: "oauth",
        OAUTH_ISSUER_URL: idp.issuer,
        MULTI_TENANT: "true",
        OWNER_IDP_SUBJECT: OWNER_SUB,
        ...VORSPANN_ENV,
        ALLOWED_COUNTRY_CODES: "*",
        MCP_UI_ENABLED: "true",
      },
      seed: seededTranscriptState([runningRestrictedCall()]),
    });
    const token = await idp.sign({ sub: OWNER_SUB, email: "owner@team.test" });
    for (const input of RESTRICTED_INPUTS) {
      const args = placeCallArgs(nextNumber(), input.objective);
      const result = await callTool({ srv, token, name: "place_call", args });
      assertRejectedWithoutLeak(result, { field: "objective", leaks: input.leaks });
      await assertNobodyCalled(srv, args.to);
    }
    assertMasked(await callTool({ srv, token, name: "get_call_status", args: { call_id: SEED_RUNNING_CALL_ID, language: "en" } }));
  } finally {
    await srv?.stop();
    await idp.close();
  }
});

test("T7 (Draht stdio): place_call mit Karte/SSN/Passwort -> isError, kein Anruf; get_call_result maskiert", GRENZE, async () => {
  const gateway = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV, ALLOWED_COUNTRY_CODES: "*" },
    seed: seededTranscriptState(),
  });
  const { transport } = stdioServerTransport({ GATEWAY_URL: gateway.localUrl, MCP_UI_ENABLED: "true" });
  const client = new Client({ name: "hermes-t2-15-stdio-client", version: "0.0.0" });
  try {
    await client.connect(transport);
    for (const input of RESTRICTED_INPUTS) {
      const args = placeCallArgs(nextNumber(), input.objective);
      const result = await client.callTool({ name: "place_call", arguments: args });
      assertRejectedWithoutLeak(result, { field: "objective", leaks: input.leaks });
      await assertNobodyCalled(gateway, args.to);
    }
    assertMasked(await client.callTool({ name: "get_call_result", arguments: { call_id: SEED_CALL_ID, language: "en" } }));
  } finally {
    await client.close();
    await gateway.stop();
  }
});

const GATEWAY_HTTP_OK = 200;
const GATEWAY_REPLY = { preview: {}, confirmed: false, merged_facts: 0 };
const RECORDING_TENANT = "tenant_t2_15_sperrdaten";
const CONSULT_CALL_ID = "call_t2_15_consult";
const CONSULT_ANSWER_PATH = `/api/calls/${CONSULT_CALL_ID}/consult/answer`;
const CALLS_PATH = "/api/calls";

const RESTRICTED_BY_CATEGORY = [
  { code: MCP_ERROR_CODE.RESTRICTED_PAYMENT_CARD, value: `Karte ${CARD}` },
  { code: MCP_ERROR_CODE.RESTRICTED_GOVERNMENT_ID, value: `SSN ${SSN_VALUE}` },
  { code: MCP_ERROR_CODE.RESTRICTED_CREDENTIAL, value: `password: ${PASSWORD_VALUE}` },
];

async function withRecordingGateway(run) {
  const gateway = await starteAnbieterServer(({ req, body, res, vermerke }) => {
    vermerke({ method: req.method, path: req.url, body: body ? JSON.parse(body) : null });
    res.writeHead(GATEWAY_HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(GATEWAY_REPLY));
  });
  const previousGatewayUrl = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = gateway.url;
  try {
    const handlers = captureToolHandlers({
      identity: null,
      scopedTenant: RECORDING_TENANT,
      language: "de",
      consultAllowed: true,
    });
    await run({ handlers, requests: gateway.anfragen });
  } finally {
    if (previousGatewayUrl === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = previousGatewayUrl;
    await gateway.close();
  }
}

function restrictedText(code, field) {
  return MCP_TEXTS.en.errors[code](field);
}

function assertRejectedBeforeGateway({ result, requests, code, field }) {
  assert.equal(result.isError, true, JSON.stringify(result));
  assert.equal(result.content[0].text, restrictedText(code, field));
  assert.deepEqual(requests, [], "keine Anfrage an das Gateway");
}

test("[NIE1] place_call: jede Sperrkategorie in objective, briefing und context endet vor dem Gateway", async () => {
  await withRecordingGateway(async ({ handlers, requests }) => {
    for (const { code, value } of RESTRICTED_BY_CATEGORY) {
      const placements = [
        { field: "objective", args: { to: TARGET, objective: value, language: "de" } },
        { field: "briefing", args: { to: TARGET, objective: "Termin", language: "de", briefing: value } },
        { field: "context.key_facts", args: { to: TARGET, objective: "Termin", language: "de", context: { key_facts: ["ok", value] } } },
      ];
      for (const { field, args } of placements) {
        const result = await handlers.get("place_call")(args);
        assertRejectedBeforeGateway({ result, requests, code, field });
      }
    }
  });
});

test("[NIE1] to und language werden nicht durchsucht und erreichen den Anrufstart", async () => {
  const exemptCases = [
    { tool: "place_call", key: "to", path: CALLS_PATH, args: { to: CARD_COMPACT, objective: "Termin", language: "de" } },
    { tool: "place_call", key: "language", path: CALLS_PATH, args: { to: TARGET, objective: "Termin", language: `password: ${PASSWORD_VALUE}` } },
  ];
  for (const { tool, key, path, args } of exemptCases) {
    await withRecordingGateway(async ({ handlers, requests }) => {
      await handlers.get(tool)(args);
      assert.deepEqual(
        requests.map(({ method, path, body }) => ({ method, path, value: body?.[key] })),
        [{ method: "POST", path, value: args[key] }],
        `${tool}/${key}`,
      );
    });
  }
});

test("[NIE2] answer_consult: jede Sperrkategorie in answers endet ohne consult/answer am Gateway", async () => {
  await withRecordingGateway(async ({ handlers, requests }) => {
    for (const { code, value } of RESTRICTED_BY_CATEGORY) {
      const result = await handlers.get("answer_consult")({
        call_id: CONSULT_CALL_ID,
        event_id: "c0",
        status: "final",
        answers: ["Ja", value],
      });
      assertRejectedBeforeGateway({ result, requests, code, field: "answers" });
    }
    await handlers.get("answer_consult")({ call_id: CONSULT_CALL_ID, event_id: "c0", status: "final", answers: ["Ja"] });
    assert.deepEqual(
      requests.map(({ path }) => path),
      [CONSULT_ANSWER_PATH],
      "Gegenprobe: eine harmlose Antwort erreicht consult/answer",
    );
  });
});
