import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedCall, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { isoVor } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const JETZT_MS = Date.parse("2027-06-20T10:00:00.000Z");
const VOR_FUENF_MINUTEN_S = 300;
const LIMIT_JE_STUNDE = 2;

const UNGUELTIG = 400;
const VERBOTEN = 403;
const ZU_VIELE = 429;
const ANBIETER_BRICHT_AB = 500;

const KUNDE = "t_eingehend";
const KUNDE_KOPF = { "X-Internal-Identity": "sub-eingehend" };

const DE_MOBIL = "+4915112345678";
const US = "+12025550123";
const FR = "+33123456789";
const UK = "+447400123456";
const FESTNETZ_READING = "+441189390900";
const JAMAIKA = "+18765551234";
const US_BEZAHLNUMMER = "+19005551234";

const NOTRUFE = ["110", "112", "911", "999"];
const KEINE_GUELTIGE_NUMMER = { status: UNGUELTIG, grund: "format", fehler: "invalid_e164" };

const aufraeumen = [];
let nurDeutschland;
let deutschlandFrankreichUk;
let alleLaender;
let nurUs;

async function starte(attrappe, { laender, env = {}, ...rest }) {
  const start = starteHermesAufTestdatenbank({ env: { ...attrappe.env, ALLOWED_COUNTRY_CODES: laender, ...env }, ...rest });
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

async function wirdGesperrt(srv, to, { status = VERBOTEN, grund, fehler = grund, kopf }) {
  const antwort = await rufeAn(srv, to, kopf);
  assert.equal(antwort.status, status, `${to} muss gesperrt sein, bekommen ${antwort.status} ${antwort.body}`);
  assert.deepEqual(JSON.parse(antwort.body), { error: fehler, reason: grund }, `${to}: die Antwort nennt den Grund`);
  assert.equal(await ausgehendeAnrufeAn(srv, to), 0, `${to}: es entsteht kein Anruf`);
}

async function wirdDurchgelassen(srv, to, kopf) {
  const { status, body } = await rufeAn(srv, to, kopf);
  assert.equal(status, ANBIETER_BRICHT_AB, `${to} passiert alle Sperren, erst der abbrechende Anbieter beendet den Anruf, bekommen ${status} ${body}`);
  assert.equal(await ausgehendeAnrufeAn(srv, to), 1, `${to}: es entsteht genau ein Anruf`);
}

test("Sind alle Länder erlaubt, bleibt eine US-Bezahlnummer gesperrt", () => wirdGesperrt(alleLaender, US_BEZAHLNUMMER, { grund: "denylist" }));

test("Sind alle Länder erlaubt, geht ein Anruf nach Jamaika trotz des hohen Preises durch", () => wirdDurchgelassen(alleLaender, JAMAIKA));

test("Ist +44 erlaubt, geht ein Anruf ins Ortsnetz von Reading durch, dessen Nummern mit +44118 beginnen", () =>
  wirdDurchgelassen(deutschlandFrankreichUk, FESTNETZ_READING));

test("Ist +1 erlaubt, wird jede Notruf-Kurzwahl als ungültige Nummer abgelehnt", async () => {
  for (const notruf of NOTRUFE) await wirdGesperrt(nurUs, notruf, KEINE_GUELTIGE_NUMMER);
});

test("Ist nur +1 erlaubt, nennt die Ablehnung einer deutschen Premiumnummer die Sperrliste, nicht das Land", () =>
  wirdGesperrt(nurUs, "+4990090012345", { grund: "denylist" }));

for (const { fall, nummer, maskiert, ablehnung, protokoll } of [
  { fall: "einer Bezahlnummer die Art der Nummer", nummer: "+19005550187", maskiert: "to=***0187#", ablehnung: { grund: "denylist" }, protokoll: / grund=denylist art=PREMIUM_RATE / },
  { fall: "eines Notrufs den Grund format", nummer: "112", maskiert: "to=***112#", ablehnung: KEINE_GUELTIGE_NUMMER, protokoll: / grund=format / },
])
  test(`Das Protokoll nennt bei der Ablehnung ${fall}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const zeileDerNummer = () => alleLaender.stdout.split("\n").find((zeile) => zeile.includes("place_call_denied ") && zeile.includes(maskiert));
    await wirdGesperrt(alleLaender, nummer, ablehnung);
    assert.match(await alleLaender.warteBis(t, zeileDerNummer), protokoll);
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
