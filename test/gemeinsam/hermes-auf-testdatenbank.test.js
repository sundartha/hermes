import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { seedCall, seedState } from "../helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "./erfundene-geheimnisse.js";
import { vorspannSeedNummer } from "./vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_NICHT_GEFUNDEN = 404;
const WORKOS_BASIS = "https://workos.hermes-testdatenbank.invalid";
const MANDANTEN = Object.freeze(["tenant_a", "tenant_b", "tenant_c"]);
const ANFRAGEN_JE_MANDANT = 21;
const WIEDERHOLUNGEN = 20;
const BEGINN = "2026-09-15T08:00:00.000Z";
const ENDE = "2026-09-15T08:01:00.000Z";

const nummernEndung = (index) => `+49151000000${index + 1}0`;

function mandantenBestand() {
  const tenants = MANDANTEN.map((id) => ({ id, status: "active", ownerName: `Inhaber ${id}`, kycLevel: "card" }));
  const numbers = MANDANTEN.map((id, index) => vorspannSeedNummer({ tenantId: id, nummer: nummernEndung(index) }));
  const calls = MANDANTEN.map((id) =>
    seedCall({
      id: `call_${id}`,
      tenantId: id,
      goal: `Ziel von ${id}`,
      status: "completed",
      startedAt: BEGINN,
      endedAt: ENDE,
      transcript: [{ role: "caller", text: `Satz von ${id}`, at: BEGINN }],
    }),
  );
  const actionItems = MANDANTEN.map((id) => ({ id: `punkt_${id}`, callId: `call_${id}`, text: `Punkt von ${id}`, type: "task", done: false, createdAt: ENDE }));
  const notifications = MANDANTEN.map((id) => ({ id: `meldung_${id}`, callId: `call_${id}`, title: `Meldung von ${id}`, body: "Text", at: ENDE }));
  return seedState({ tenants, numbers, calls, actionItems, notifications });
}

let hermes;

before(async () => {
  const env = { SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS, WORKOS_API_BASE: WORKOS_BASIS, RATE_LIMIT_PER_MIN: "100000" };
  hermes = await starteHermesAufTestdatenbank({ env, seed: mandantenBestand() });
});

after(() => hermes?.stop());

const alsMandant = (mandant, pfad) => abrufMitFrist(`${hermes.localUrl}${pfad}`, { headers: { "x-internal-tenant": mandant } });

test("Die Anmeldung leitet zum Anmeldedienst weiter", async () => {
  const anmeldung = await abrufMitFrist(`${hermes.localUrl}/auth/login`, { redirect: "manual" });
  assert.equal(anmeldung.status, HTTP_WEITERLEITUNG);
  assert.equal(new URL(anmeldung.headers.get("location")).origin, WORKOS_BASIS);
});

test("Die Datenbankrolle von Hermes umgeht den Zeilenschutz nicht: mit Kunde sieht sie nur dessen Zeilen, ohne Kunde keine", async () => {
  const rolle = await hermes.sqlAlsHermes(
    undefined,
    "SELECT current_setting('is_superuser') AS superuser, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
  );
  assert.deepEqual(rolle.rows, [{ superuser: "off", rolsuper: false, rolbypassrls: false }]);

  for (const tabelle of ["call", "number", "action_item", "notification", "transcript_segment"]) {
    const alle = await hermes.sql(`SELECT DISTINCT tenant_id FROM ${tabelle} WHERE tenant_id = ANY($1) ORDER BY tenant_id`, [MANDANTEN]);
    assert.deepEqual(alle.rows.map((zeile) => zeile.tenant_id), [...MANDANTEN], `${tabelle}: jeder Kunde hat Zeilen`);
    const sichtbar = await hermes.sqlAlsHermes("tenant_a", `SELECT DISTINCT tenant_id FROM ${tabelle}`);
    assert.deepEqual(sichtbar.rows, [{ tenant_id: "tenant_a" }], tabelle);
    const ohneMandant = await hermes.sqlAlsHermes("", `SELECT tenant_id FROM ${tabelle}`);
    assert.deepEqual(ohneMandant.rows, [], `${tabelle} ohne Kunde`);
  }
});

const PROBEN = [
  async (mandant) => {
    const antwort = await alsMandant(mandant, "/api/state");
    const zustand = await antwort.json();
    return [antwort.status, zustand.calls?.map((anruf) => anruf.id), zustand.agent?.number, zustand.agent?.owner];
  },
  async (mandant) => {
    const antwort = await alsMandant(mandant, "/api/tenant-data/export");
    const auszug = await antwort.json();
    const ids = (liste) => liste?.map((eintrag) => eintrag.id);
    return [antwort.status, ids(auszug.calls), ids(auszug.actionItems), ids(auszug.notifications), auszug.tenantId];
  },
  async (mandant) => {
    const nachbar = MANDANTEN[(MANDANTEN.indexOf(mandant) + 1) % MANDANTEN.length];
    const eigen = await alsMandant(mandant, `/api/calls/call_${mandant}`);
    const fremd = await alsMandant(mandant, `/api/calls/call_${nachbar}`);
    await fremd.arrayBuffer();
    return [eigen.status, (await eigen.json()).goal, fremd.status];
  },
];

const ERWARTET = [
  (mandant) => [HTTP_OK, [`call_${mandant}`], nummernEndung(MANDANTEN.indexOf(mandant)), `Inhaber ${mandant}`],
  (mandant) => [HTTP_OK, [`call_${mandant}`], [`punkt_${mandant}`], [`meldung_${mandant}`], mandant],
  (mandant) => [HTTP_OK, `Ziel von ${mandant}`, HTTP_NICHT_GEFUNDEN],
];

const anfragenDerRunde = () =>
  Array.from({ length: ANFRAGEN_JE_MANDANT }, (_leer, nummer) =>
    MANDANTEN.map((mandant) => ({ mandant, art: nummer % PROBEN.length })),
  ).flat();

test("Rufen drei Kunden gleichzeitig ihre Daten ab, sieht jeder in 20 Runden nur eigene Anrufe, Aufgaben und Meldungen, ein fremder Anruf ist 404", async () => {
  const anfragen = anfragenDerRunde();
  await hermes.uhr.anhalten();
  for (let runde = 0; runde < WIEDERHOLUNGEN; runde += 1) {
    const bekommen = await Promise.all(anfragen.map(({ mandant, art }) => PROBEN[art](mandant)));
    assert.deepEqual(bekommen, anfragen.map(({ mandant, art }) => ERWARTET[art](mandant)), `Runde ${runde}`);
  }
  assert.doesNotMatch(hermes.stdout, /\[pg\] .*fehlgeschlagen|unexpected parseComplete|portal "[^"]*" does not exist/);
});
