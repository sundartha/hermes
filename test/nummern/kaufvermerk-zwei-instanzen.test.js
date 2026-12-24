import assert from "node:assert/strict";
import { test } from "node:test";

import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue, webAuth, webAuthAllowPending } from "../../src/kundenkonto/web-auth.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { startRouterApp } from "../operator-route-app.js";
import { AUFTRAEGE, E164, FREMDER_MANDANT, MANDANT, NUMMERN, VERMERK, aufbau, eineGekaufteNummer } from "./zwei-server-hilfen.js";

const SITZUNG_GEHEIMNIS = "kaufvermerk-web-secret-0123456789";
const SITZUNG_S = 3600;
const ANMELDUNG = MANDANT.replace(/^t_/, "");
const GRENZE_ERREICHT = { status: 429, error: "global_cap" };
const NICHT_GESPEICHERT = { status: 503, error: "persist_error" };
const VERMERKT = [{ grund: "global_cap", mit_zeitpunkt: true }];
const OHNE_VERMERK = [{ grund: null, mit_zeitpunkt: false }];

const VERMERK_SPERREN = `
  CREATE FUNCTION test_vermerk_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: Vermerk gesperrt'; END $$;
  CREATE TRIGGER test_vermerk_sperre BEFORE UPDATE OF number_provision_skip_reason, number_provision_skip_at ON tenant
    FOR EACH ROW EXECUTE FUNCTION test_vermerk_sperre();`;
const VERMERK_FREIGEBEN = "DROP TRIGGER test_vermerk_sperre ON tenant";
const NUMMER_FREIGEBEN = "UPDATE number SET status = 'released', e164 = NULL";

const plattformVoll = ({ anlegen }) =>
  anlegen({ numbers: [{ id: "num_fremd", tenantId: FREMDER_MANDANT, status: "active", e164: E164 }] }, FREMDER_MANDANT);
const plattformFrei = ({ ausfuehren }) => ausfuehren(NUMMER_FREIGEBEN, FREMDER_MANDANT);

async function kontoAnsicht(t, { runner }, { store }) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: ANMELDUNG, email: `${ANMELDUNG}@kunde.invalid` });
  assert.equal(tenantId, MANDANT, "Testaufbau: die Anmeldung gehoert zum Kunden");
  const { id } = await sessions.create({ sub: ANMELDUNG, tenantId, ttlSeconds: SITZUNG_S });
  const zugang = { secret: SITZUNG_GEHEIMNIS, sessions, accounts };
  const app = await startRouterApp(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth(zugang),
      webAuthPendingMw: webAuthAllowPending(zugang),
      audit: () => {},
      config: withConfigNamespaces({ paymentEnabled: false }),
      billing: {},
      accounts,
      provision: async () => {},
    }),
  );
  t.after(app.close);
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SITZUNG_GEHEIMNIS))}`;
  return async () => {
    const antwort = await request("GET", `${app.base}/api/self-service/state`, { cookie });
    assert.equal(antwort.status, 200, antwort.body);
    return JSON.parse(antwort.body).agent.numberStatus;
  };
}

const KAUFWEGE = [
  ["den Kaufanstoss", (server) => server.ausloesen()],
  ["die Anmeldung", (server) => server.anmelden()],
];

for (const [weg, kaufen] of KAUFWEGE) {
  test(`Lehnt Server A ${weg} wegen der Plattformgrenze ab, zeigt der schon laufende Server B dem Kunden blocked`, async (t) => {
    const umgebung = await aufbau(t, { maxNumbers: 1 });
    const a = await umgebung.server();
    const statusAufB = await kontoAnsicht(t, umgebung, await umgebung.server());
    await plattformVoll(umgebung);
    assert.equal(await statusAufB(), "none", "Ausgangslage: vor der Ablehnung ist nichts blockiert");

    assert.deepEqual(await kaufen(a), GRENZE_ERREICHT);
    await a.abarbeiten();

    assert.equal(await statusAufB(), "blocked");
  });
}

test("Startet Server B, waehrend der Kunde als abgelehnt vermerkt ist, zeigt er none statt blocked, sobald Server A eine Nummer gekauft hat und sie wieder freigegeben ist", async (t) => {
  const umgebung = await aufbau(t, { maxNumbers: 1 });
  const a = await umgebung.server();
  await plattformVoll(umgebung);
  assert.deepEqual(await a.ausloesen(), GRENZE_ERREICHT);
  await a.abarbeiten();
  const statusAufB = await kontoAnsicht(t, umgebung, await umgebung.server());
  assert.equal(await statusAufB(), "blocked", "Ausgangslage: Server B startet mit dem Vermerk");

  await plattformFrei(umgebung);
  const gekauft = await a.ausloesen();
  await a.abarbeiten();
  await eineGekaufteNummer(umgebung, gekauft);
  assert.equal(await statusAufB(), "active");
  await umgebung.ausfuehren(NUMMER_FREIGEBEN);

  assert.equal(await statusAufB(), "none");
});

test("Laesst sich der alte Ablehnungsvermerk beim Kauf nicht loeschen, entsteht weder Nummer noch Auftrag, und der naechste Anstoss kauft genau eine Nummer", async (t) => {
  const umgebung = await aufbau(t, { maxNumbers: 1 });
  const a = await umgebung.server();
  await plattformVoll(umgebung);
  assert.deepEqual(await a.ausloesen(), GRENZE_ERREICHT);
  await a.abarbeiten();
  await plattformFrei(umgebung);
  await umgebung.ausfuehren(VERMERK_SPERREN);

  const gescheitert = await a.ausloesen();
  await a.abarbeiten();

  assert.deepEqual(gescheitert, NICHT_GESPEICHERT);
  assert.deepEqual(await umgebung.lesen(NUMMERN), []);
  assert.deepEqual(await umgebung.lesen(AUFTRAEGE), []);
  assert.equal(umgebung.telnyx.anfragen, 0, "der Anbieter wird nicht gefragt");

  await umgebung.ausfuehren(VERMERK_FREIGEBEN);
  const gelungen = await a.ausloesen();
  await a.abarbeiten();
  assert.equal(gelungen.status, 200, JSON.stringify(gelungen));
  await eineGekaufteNummer(umgebung, gelungen);
  assert.deepEqual(await umgebung.lesen(VERMERK), OHNE_VERMERK);
});

test("Laesst sich die Ablehnung wegen der Plattformgrenze nicht vermerken, meldet der Anstoss persist_error, und der naechste holt den Vermerk nach", async (t) => {
  const umgebung = await aufbau(t, { maxNumbers: 1 });
  const a = await umgebung.server();
  await plattformVoll(umgebung);
  await umgebung.ausfuehren(VERMERK_SPERREN);

  const gescheitert = await a.ausloesen();
  await a.abarbeiten();

  assert.deepEqual(gescheitert, NICHT_GESPEICHERT);
  assert.deepEqual(await umgebung.lesen(VERMERK), OHNE_VERMERK);

  await umgebung.ausfuehren(VERMERK_FREIGEBEN);
  assert.deepEqual(await a.ausloesen(), GRENZE_ERREICHT);
  await a.abarbeiten();
  assert.deepEqual(await umgebung.lesen(VERMERK), VERMERKT);
  assert.deepEqual(await umgebung.lesen(NUMMERN), []);
});

test("Lehnt die Plattformgrenze die Nummer nach einer Zahlung ab, kehrt der Abo-Abgleich erst zurueck, wenn der Vermerk am Kunden in der Datenbank steht", async (t) => {
  const umgebung = await aufbau(t, { maxNumbers: 1 });
  const a = await umgebung.server();
  await plattformVoll(umgebung);
  const vermerk = a.kaufvermerkAnhalten();
  let zurueck = false;
  const abgleich = a.bezahltesAboAbgleichen().finally(() => {
    zurueck = true;
  });

  await Promise.race([vermerk.erreicht, abgleich]);
  for (let runde = 0; runde < 50; runde += 1) await new Promise((weiter) => setImmediate(weiter));
  assert.equal(zurueck, false, "der Abgleich ist zurueckgekehrt, waehrend der Vermerk noch geschrieben wird");

  vermerk.weiter();
  const { ergebnis } = await abgleich;
  assert.equal(ergebnis, "aktiv");
  assert.deepEqual(await umgebung.lesen(VERMERK), VERMERKT);
});
