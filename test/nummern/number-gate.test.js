import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedCall, seedState } from "../helpers.js";
import { isDenied } from "../../src/begriffe/number-denylist.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { isoVor } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const JETZT_MS = Date.parse("2027-06-20T10:00:00.000Z");
const VOR_FUENF_MINUTEN_S = 300;
const LIMIT_JE_STUNDE = 2;

const VERBOTEN = 403;
const ZU_VIELE = 429;
const ANBIETER_BRICHT_AB = 500;

const KUNDE = "t_eingehend";
const KUNDE_KOPF = { "X-Internal-Identity": "sub-eingehend" };

const DE_MOBIL = "+4915112345678";
const US = "+12025550123";
const FR = "+33123456789";
const UK = "+447700900123";

const NOTRUFE = ["110", "112", "911", "999"];
const GESPERRTE_NUMMERN = {
  Notruf: NOTRUFE,
  "DE Premium und Service": ["+4990012345678", "+4913712345678", "+4918012345678", "+4911812345678", "+49090012345678", "+4970012345678"],
  "Satellit und internationale Premiumdienste": ["+87012345678", "+88112345678", "+88212345678", "+88312345678", "+97912345678"],
  "US-Premium +1-900 und +1-976": ["+19005550123", "+19765550123"],
  "Karibik unter +1": [
    "+18095550123",
    "+18295550123",
    "+18495550123",
    "+18765550123",
    "+12685550123",
    "+12845550123",
    "+14735550123",
    "+16495550123",
    "+16645550123",
    "+17675550123",
  ],
  "UK Premium und Service": [
    "+4411812345678",
    "+447012345678",
    "+449123456789",
    "+448431234567",
    "+448441234567",
    "+448451234567",
    "+448701234567",
    "+448711234567",
  ],
  "FR Premium und Service": ["+3311812345678", "+338991234567", "+338921234567", "+338101234567", "+338201234567"],
  Kuba: ["+5352345678"],
};
const FREIE_NUMMERN = [DE_MOBIL, FR, UK, US, "+14155550123", "+19175550123", "+16045550123", "+18685550123", "+34600000000"];

const aufraeumen = [];
let nurDeutschland;
let deutschlandFrankreichUk;
let alleLaender;
let nurUs;

async function starte(attrappe, { laender, env = {}, ...rest }) {
  const start = starteHermesAufPglite({ env: { ...attrappe.env, ALLOWED_COUNTRY_CODES: laender, ...env }, ...rest });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  return start;
}

const eingehenderAnruf = (id) =>
  seedCall({ id, tenantId: KUNDE, direction: "inbound", status: "completed", startedAt: isoVor(VOR_FUENF_MINUTEN_S, JETZT_MS) });

const bestandMitEingehendenAnrufen = () =>
  seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      { id: KUNDE, status: "active", idpSubject: "sub-eingehend", ownerName: "Alice", kycLevel: "card", ...kontingentSaat() },
    ],
    numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: "+4915110000001" })],
    profiles: { [KUNDE]: { maxCallsPerHour: null } },
    calls: Array.from({ length: LIMIT_JE_STUNDE }, (_, index) => eingehenderAnruf(`eingehend_${index}`)),
  });

before(async () => {
  const attrappe = await starteAbbrechendeAttrappe("ng", [BOOTSTRAP_TENANT_ID, KUNDE]);
  aufraeumen.push(() => attrappe.close());
  [nurDeutschland, deutschlandFrankreichUk, alleLaender, nurUs] = await Promise.all([
    starte(attrappe, { laender: "+49" }),
    starte(attrappe, { laender: "+49,+33,+44" }),
    starte(attrappe, {
      laender: "*",
      env: { MULTI_TENANT: "true", MAX_CALLS_PER_HOUR: String(LIMIT_JE_STUNDE) },
      seed: bestandMitEingehendenAnrufen(),
    }),
    starte(attrappe, {
      laender: "+1",
      ownerNumber: { e164: "+12025557000", provider: "telnyx", providerAgentPhoneNumberId: "phnum_ng" },
    }),
  ]);
  await alleLaender.uhr.stellen(new Date(JETZT_MS).toISOString());
});

after(() => Promise.all(aufraeumen.map((beenden) => beenden())));

async function rufeAn(srv, to, kopf = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...kopf },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: "Here's what I'm calling about: Test.", language: "en" }),
  });
  return { status: antwort.status, body: await antwort.text() };
}

async function ausgehendeAnrufeAn(srv, to) {
  const { rows } = await srv.sql("SELECT id FROM call WHERE direction = 'outbound' AND to_e164 = $1", [to]);
  return rows.length;
}

async function wirdGesperrt(srv, to, { status = VERBOTEN, grund, kopf }) {
  const antwort = await rufeAn(srv, to, kopf);
  assert.equal(antwort.status, status, `${to} muss gesperrt sein, bekommen ${antwort.status} ${antwort.body}`);
  assert.equal(JSON.parse(antwort.body).error, grund, `${to}: die Antwort nennt den Grund`);
  assert.equal(await ausgehendeAnrufeAn(srv, to), 0, `${to}: es entsteht kein Anruf`);
}

async function wirdDurchgelassen(srv, to, kopf) {
  const { status, body } = await rufeAn(srv, to, kopf);
  assert.equal(status, ANBIETER_BRICHT_AB, `${to} passiert alle Sperren, erst der abbrechende Anbieter beendet den Anruf, bekommen ${status} ${body}`);
  assert.equal(await ausgehendeAnrufeAn(srv, to), 1, `${to}: es entsteht genau ein Anruf`);
}

for (const [art, nummern] of Object.entries(GESPERRTE_NUMMERN))
  test(`Gesperrte Rufnummern: ${art}`, () => {
    for (const nummer of nummern) assert.equal(isDenied(nummer), true, `${nummer} muss gesperrt sein`);
  });

test("Gewoehnliche Mobil- und Festnetznummern sind nicht gesperrt", () => {
  for (const nummer of FREIE_NUMMERN) assert.equal(isDenied(nummer), false, `${nummer} darf nicht gesperrt sein`);
});

for (const [art, [nummer]] of Object.entries(GESPERRTE_NUMMERN))
  test(`Sind alle Laender erlaubt, bleibt ein Anruf an ${nummer} gesperrt (${art})`, () => wirdGesperrt(alleLaender, nummer, { grund: "denylist" }));

test("Ist +1 erlaubt, wird jede Notruf-Kurzwahl als gesperrte Nummer abgelehnt, nicht als Formatfehler", async () => {
  for (const notruf of NOTRUFE) await wirdGesperrt(nurUs, notruf, { grund: "denylist" });
});

test("Ist +1 erlaubt, bleiben Premium- und Karibiknummern unter +1 gesperrt", async () => {
  for (const nummer of ["+19765550123", "+18095550123"]) await wirdGesperrt(nurUs, nummer, { grund: "denylist" });
});

test("Ist nur +1 erlaubt, nennt die Ablehnung einer deutschen Premiumnummer die Sperrliste, nicht das Land", () =>
  wirdGesperrt(nurUs, "+4990012345678", { grund: "denylist" }));

test("Das Audit nennt den gesperrten Nummernbereich", { timeout: ZEITGRENZE_MS }, async (t) => {
  const nummer = "+19005550187";
  const auditZeile = () => nurUs.stdout.split("\n").find((zeile) => /place_call_denied .*to=\*+\d*87#/.test(zeile));
  await wirdGesperrt(nurUs, nummer, { grund: "denylist" });
  await nurUs.warteBis(t, () => auditZeile() !== undefined);
  assert.match(auditZeile(), /grund=denylist praefix=\+1900\b/);
});

test("Ist nur +49 erlaubt, geht ein Anruf nach Deutschland durch, einer in die USA nicht", async () => {
  await wirdDurchgelassen(nurDeutschland, DE_MOBIL);
  await wirdGesperrt(nurDeutschland, US, { grund: "land" });
});

test("Sind +49, +33 und +44 erlaubt, gehen Anrufe nach Frankreich und ins UK durch, in die USA nicht", async () => {
  await wirdDurchgelassen(deutschlandFrankreichUk, FR);
  await wirdDurchgelassen(deutschlandFrankreichUk, UK);
  await wirdGesperrt(deutschlandFrankreichUk, US, { grund: "land" });
});

test("Sind alle Laender erlaubt, geht ein Anruf in die USA durch", () => wirdDurchgelassen(alleLaender, US));

test("Ein freigeschalteter Mandant mit US-Nummer erreicht bei erlaubtem +1 eine US-Nummer", () => wirdDurchgelassen(nurUs, US));

test("Eingehende Anrufe zaehlen nicht gegen das Stundenlimit, ausgehende schon", async () => {
  await wirdDurchgelassen(alleLaender, "+4915112340001", KUNDE_KOPF);
  await wirdDurchgelassen(alleLaender, "+4915112340002", KUNDE_KOPF);
  await wirdGesperrt(alleLaender, "+4915112340003", { status: ZU_VIELE, grund: "stundenlimit", kopf: KUNDE_KOPF });
});
