import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, postTelnyxIncoming, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { MEHRERE_MANDANTEN_ENV } from "../helpers/kunde-ohne-restminuten.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNSUPPORTED_MEDIA_TYPE = 415;
const GRENZE = { timeout: 120_000 };

const kunde = (id, nummer) => Object.freeze({ id: `t_logzeilen_${id}`, nummer, callSid: `CA-logzeilen-${id}` });
const KUNDE_OHNE_RESTMINUTEN = kunde("ohne_restminuten", "+4915255550001");
const KUNDE_MIT_RESTMINUTEN = kunde("mit_restminuten", "+4915255550002");
const KUNDE_OHNE_ROUTE = kunde("ohne_route", "+4915255550004");
const KUNDEN_MIT_RESTMINUTEN = [KUNDE_MIT_RESTMINUTEN, KUNDE_OHNE_ROUTE];
const KUNDEN = [KUNDE_OHNE_RESTMINUTEN, ...KUNDEN_MIT_RESTMINUTEN];

const saat = () =>
  seedState({
    tenants: KUNDEN.map((eintrag) => ({
      id: eintrag.id,
      status: "active",
      idpSubject: `sub-${eintrag.id}`,
      ownerName: "Kunde Logzeilen",
      kycLevel: "card",
      ...(KUNDEN_MIT_RESTMINUTEN.includes(eintrag) ? kontingentSaat() : {}),
    })),
    numbers: KUNDEN.map(({ id, nummer }) => vorspannSeedNummer({ tenantId: id, nummer })),
  });

const umgebung = {};

before(async () => {
  umgebung.srv = await starteHermesAufTestdatenbank({ seed: saat(), env: MEHRERE_MANDANTEN_ENV });
  await umgebung.srv.sql("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", [KUNDEN.map(({ id }) => id)]);
}, GRENZE);

after(() => umgebung.srv?.stop(), GRENZE);

const sende = (pfad, { body, headers = {} }) =>
  abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, { method: "POST", headers: { ...TELNYX_TEST_SIGNATURE_HEADERS, ...headers }, body });
const rufeAn = ({ nummer, callSid }) => postTelnyxIncoming(umgebung.srv, { to: nummer, callSid });

async function wirdAngenommen(angerufener) {
  const antwort = await rufeAn(angerufener);
  assert.equal(antwort.status, HTTP_OK);
  assert.match(await antwort.text(), /<Dial\b/, "der Anruf wird angenommen");
}

test("Wer einen Kunden ohne Restminuten anruft, hört eine Ansage, dann legt Hermes auf; weder bei Abweisung noch bei Annahme steht die volle Nummer des Kunden im Protokoll", GRENZE, async () => {
  const antwort = await rufeAn(KUNDE_OHNE_RESTMINUTEN);
  assert.match(antwort.headers.get("content-type"), /^text\/xml/);
  assert.match(await antwort.text(), /<Say\b[\s\S]*<\/Say>\s*<Hangup\/>/);
  await wirdAngenommen(KUNDE_MIT_RESTMINUTEN);
  await umgebung.srv.hintergrund.abwarten();
  for (const { nummer } of [KUNDE_OHNE_RESTMINUTEN, KUNDE_MIT_RESTMINUTEN]) assert.ok(!umgebung.srv.stdout.includes(nummer), `${nummer} steht im Protokoll`);
});

for (const { lage, headers, body, status } of [
  { lage: "kaputtes JSON", headers: { "Content-Type": "application/json" }, body: "{kaputt", status: HTTP_BAD_REQUEST },
  { lage: "kaputte Kompression", headers: { "Content-Type": "application/x-www-form-urlencoded", "Content-Encoding": "gzip" }, body: "kein gzip", status: HTTP_UNSUPPORTED_MEDIA_TYPE },
])
  test(`Schickt ein Anbieter ${lage} an /voice/incoming, antwortet Hermes mit ${String(status)}`, GRENZE, async () => {
    assert.equal((await sende("/voice/incoming", { headers, body })).status, status);
  });

test("Eine Anfrage an einen unbekannten Voice-Pfad wird abgelehnt, und Hermes nimmt danach weiter Anrufe an", GRENZE, async () => {
  const antwort = await sende("/voice/gibt-es-nicht", { body: new URLSearchParams({ Quelle: "ohne-route" }) });
  assert.ok(antwort.status >= HTTP_BAD_REQUEST, `Status ${antwort.status}`);
  await wirdAngenommen(KUNDE_OHNE_ROUTE);
});
