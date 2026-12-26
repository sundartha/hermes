import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";

import { seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { makeTelnyxSigner, starteAnruf, starteAttrappe, vorspannUmgebung } from "../anrufe/el-bein-attrappe.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const ZEITGRENZE_MS = 120_000;
const REGISTRIERUNGEN_PFAD = "/v1/convai/phone-numbers";
const GLOBALE_REGISTRIERUNG = "phnum_global_test";

const MIT_REGISTRIERUNG = Object.freeze({ id: "tenant-a", subject: "sub-a", name: "Alice A", nummer: "+12025550142", registrierung: "phnum_tenant_a", ziel: "+4915112345678" });
const OHNE_REGISTRIERUNG = Object.freeze({ id: "tenant-b", subject: "sub-b", name: "Bob B", nummer: "+12025550143", registrierung: null, ziel: "+4915112345679" });
const KUNDEN = [MIT_REGISTRIERUNG, OHNE_REGISTRIERUNG];

const REGISTRIERUNG_EINGEHAENGT = Object.freeze({
  PROVISIONING_ENABLED: "true",
  ELEVENLABS_NUMBER_REGISTRATION_ENABLED: "true",
  TELNYX_SIP_TRUNK_USERNAME: "sip-user-test",
  TELNYX_SIP_TRUNK_PASSWORD: "sip-passwort-test",
});

const seed = () =>
  seedState({
    tenants: KUNDEN.map(({ id, subject, name }) => ({ id, idpSubject: subject, ownerName: name, status: "active", kycLevel: "card", ...kontingentSaat() })),
    numbers: KUNDEN.map(({ id, nummer, registrierung }) => vorspannSeedNummer({ tenantId: id, nummer, registrierung })),
    profiles: Object.fromEntries(KUNDEN.map(({ id }) => [id, { maxCallsPerHour: null }])),
  });

const aufraeumen = [];

async function starte(env) {
  const anbieter = await starteAttrappe();
  aufraeumen.push(anbieter.close);
  const start = starteHermesAufPglite({
    env: {
      ...vorspannUmgebung({ attrappe: anbieter, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "b" }),
      ...vorspannMandantenUmgebung(KUNDEN.map(({ id }) => id)),
      ELEVENLABS_AGENT_PHONE_NUMBER_ID: GLOBALE_REGISTRIERUNG,
      MULTI_TENANT: "true",
      ...env,
    },
    seed: seed(),
  });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  const srv = await start;
  await warteAufStartAbgleich(anbieter);
  return { srv, anbieter };
}

async function warteAufStartAbgleich({ anfragen, ereignisse }) {
  const signal = AbortSignal.timeout(ZEITGRENZE_MS);
  while (!anfragen.some(({ pfad }) => pfad === REGISTRIERUNGEN_PFAD)) await once(ereignisse, "aenderung", { signal });
}

let ohneNachregistrierung;
let mitNachregistrierung;

before(async () => {
  [ohneNachregistrierung, mitNachregistrierung] = await Promise.all([starte({}), starte(REGISTRIERUNG_EINGEHAENGT)]);
});

after(async () => {
  for (const beenden of aufraeumen.reverse()) await beenden();
});

async function rufeAn({ srv, anbieter }, { id, subject, ziel }) {
  const vorher = { anfragen: anbieter.anfragen.length, koerper: anbieter.rohkoerper.length };
  const { status, koerper } = await starteAnruf(srv, ziel, { kopf: { "X-Internal-Identity": subject } });
  const bestand = await srv.leseSpeicher();
  return {
    status,
    koerper,
    anruf: bestand.calls.find((call) => call.to === ziel),
    nummer: bestand.numbers.find((number) => number.tenantId === id),
    wahlen: anbieter.waehlaufrufe.filter((wahl) => wahl.to === ziel),
    registrierungsanfragen: anbieter.anfragen.slice(vorher.anfragen).filter(({ pfad }) => pfad === REGISTRIERUNGEN_PFAD),
    gesendet: anbieter.rohkoerper.slice(vorher.koerper).join("\n"),
  };
}

function gehtVonEigenerNummerAus({ status, koerper, anruf, wahlen, registrierungsanfragen, gesendet }) {
  assert.equal(status, HTTP_OK, JSON.stringify(koerper));
  assert.deepEqual(wahlen.map((wahl) => wahl.from), [MIT_REGISTRIERUNG.nummer], "genau eine Wahl, von der eigenen Nummer");
  assert.equal(anruf.from, MIT_REGISTRIERUNG.nummer);
  assert.ok(!gesendet.includes(GLOBALE_REGISTRIERUNG), "die globale Ersatznummer ging an einen Anbieter");
  assert.deepEqual(registrierungsanfragen, [], "der Anruf hat die Nummer erneut registrieren wollen");
}

function wirdOhneAnbieterAbgelehnt({ status, anruf, nummer, wahlen, registrierungsanfragen, gesendet }) {
  assert.equal(status, HTTP_CONFLICT);
  assert.deepEqual(wahlen, [], "trotz Ablehnung gewählt");
  assert.ok(!gesendet.includes(GLOBALE_REGISTRIERUNG), "die globale Ersatznummer ging an einen Anbieter");
  assert.ok(!gesendet.includes(MIT_REGISTRIERUNG.nummer), "die Nummer eines anderen Kunden ging an einen Anbieter");
  assert.deepEqual(registrierungsanfragen, [], "der Anruf hat die fehlende Registrierung nachholen wollen");
  assert.ok(!nummer.providerAgentPhoneNumberId, "die Nummer gilt jetzt als registriert");
  assert.equal(anruf.status, "failed");
  assert.equal(anruf.failureReason, "not-placed:keine_eigene_registrierung");
  assert.equal(anruf.from, OHNE_REGISTRIERUNG.nummer);
}

test("Ein Kunde mit registrierter Nummer ruft mit genau seiner Nummer an", async () => {
  gehtVonEigenerNummerAus(await rufeAn(ohneNachregistrierung, MIT_REGISTRIERUNG));
});

test("Ohne registrierte Nummer wird der Anruf abgelehnt, statt mit einer fremden Nummer zu wählen, und das Log nennt den Grund ohne Rufnummer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = ohneNachregistrierung;
  const ergebnis = await rufeAn(ohneNachregistrierung, OHNE_REGISTRIERUNG);
  wirdOhneAnbieterAbgelehnt(ergebnis);
  await srv.warteBis(t, () => srv.stdout.split("\n").some((zeile) => zeile.includes("keine_eigene_registrierung") && zeile.includes(ergebnis.anruf.id)));
  assert.ok(!srv.stdout.includes(OHNE_REGISTRIERUNG.nummer), "Rufnummer im Log");
});

test("Ist die Nummernregistrierung eingehängt, ruft ein Kunde mit registrierter Nummer an, ohne dass sie erneut registriert wird", async () => {
  gehtVonEigenerNummerAus(await rufeAn(mitNachregistrierung, MIT_REGISTRIERUNG));
});

test("Ist die Nummernregistrierung eingehängt, holt ein Anruf die fehlende Registrierung nicht nach und wird abgelehnt", async () => {
  wirdOhneAnbieterAbgelehnt(await rufeAn(mitNachregistrierung, OHNE_REGISTRIERUNG));
});
