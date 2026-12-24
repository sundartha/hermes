import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { anstossImProbelauf } from "../helpers/anstoss-im-probelauf.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const SPALTEN_SQL = `SELECT number_provision_skip_reason, number_provision_skip_at, number_release_pending,
  workos_delete_pending, cancellation_mail_pending, cancellation_mail_received_at FROM tenant WHERE id = $1`;
const GLOBALE_DECKE = "global_cap";
const NICHT_GESPEICHERT = { ok: false, fehler: "persist_error" };
const EINGANG = "2026-11-18T10:00:00.000Z";

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await pgliteAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

const konfiguration = (maxNumbers) =>
  withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    provisioningEnabled: false,
    geoEnabled: false,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    maxNumbers,
    maxNumbersPerTenant: 5,
  });

async function zweiInstanzen(vorQuery, zeilenSpalten = "") {
  laufendeNummer += 1;
  const sub = `sub-rest-${laufendeNummer}`;
  const tenant = tenantIdForSubject(sub);
  await gemeinsam.query(`INSERT INTO tenant (id, status, country) VALUES ($1, 'active', 'DE')`, [tenant]);
  if (zeilenSpalten) await gemeinsam.query(`UPDATE tenant SET ${zeilenSpalten} WHERE id = $1`, [tenant]);
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam, vorQuery));
  return { a, b, tenant, sub };
}

async function onboard(speicher, koerper, maxNumbers) {
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store: speicher,
      config: konfiguration(maxNumbers),
      audit: () => {},
      provisioning: {},
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((fertig) => {
    const s = app.listen(0, "127.0.0.1", () => fertig(s));
  });
  try {
    return await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ country: "DE", ...koerper }),
    });
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

const gespeichert = async (tenantId) => (await gemeinsam.query(SPALTEN_SQL, [tenantId])).rows[0];

async function mitScheiterndemKaufvermerk(t) {
  const datenbank = { kaputt: false };
  const { b, tenant } = await zweiInstanzen((text) => {
    if (datenbank.kaputt && /^\s*UPDATE tenant SET[^;]*\bnumber_provision_skip_reason = /.test(text)) throw new Error("Datenbank weg");
  });
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const unbehandelt = [];
  const merken = (grund) => unbehandelt.push(grund);
  process.on("unhandledRejection", merken);
  t.after(() => process.off("unhandledRejection", merken));
  datenbank.kaputt = true;

  async function nurGemeldet() {
    await b.drainFlushes();
    await new Promise((weiter) => setImmediate(weiter));
    assert.deepEqual(unbehandelt, [], "der gescheiterte Kaufvermerk darf den Prozess nicht gefährden");
    assert.ok(
      fehlerausgabe.mock.calls.some(({ arguments: teile }) => teile.join(" ").includes("Datenbank weg")),
      "der gescheiterte Kaufvermerk muss in der Fehlerausgabe stehen",
    );
  }
  return { datenbank, speicher: b, tenant, nurGemeldet };
}

async function letzteFlushs(...speicher) {
  for (const s of speicher) {
    await s.drainFlushes();
    s.save();
    await s.drainFlushes();
  }
}

test("Kriterium 1+2: der Freigabe-Vermerk von A steht nach den letzten Flushs beider Instanzen in der Zeile, ein Vermerk zur Login-Löschung nicht", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setContractEndCleanupPending(tenant, { numberReleasePending: true, workosDeletePending: true });
  await letzteFlushs(a, b);

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(zeile.workos_delete_pending, null, "der Vermerk zur Login-Löschung wird nicht mehr geschrieben");
});

test("Kriterium 1+2: Kuendigungsmail-Vermerk samt Eingangszeit von A steht nach den letzten Flushs beider Instanzen in der Zeile", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setCancellationMailPending(tenant, { pending: true, receivedAt: EINGANG });
  await letzteFlushs(a, b);

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.cancellation_mail_pending, true);
  assert.equal(new Date(zeile.cancellation_mail_received_at).toISOString(), EINGANG);
});

test("Kriterium 1+2: der Ueberspringgrund der globalen Decke samt Zeitpunkt aus dem Onboarding steht nach den letzten Flushs beider Instanzen in der Zeile", async () => {
  const { a, b, tenant, sub } = await zweiInstanzen();

  await onboard(a, { idpSubject: sub }, 0);
  await letzteFlushs(a, b);

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_provision_skip_reason, GLOBALE_DECKE);
  assert.ok(zeile.number_provision_skip_at);
});

test("Kriterium 1: ein erfolgreiches Onboarding loescht den Ueberspringgrund in der Zeile", async () => {
  const { a, b, tenant, sub } = await zweiInstanzen(
    undefined,
    "number_provision_skip_reason = 'global_cap', number_provision_skip_at = now()",
  );

  assert.equal((await onboard(a, { idpSubject: sub }, 10)).status, 200);
  await letzteFlushs(a, b);

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_provision_skip_reason, null);
  assert.equal(zeile.number_provision_skip_at, null);
});

test("Kriterium 1+2: der Ueberspringgrund der Plattformgrenze aus dem Webhook-Nummernkauf von A steht nach den letzten Flushs beider Instanzen in der Zeile", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  assert.deepEqual(await anstossImProbelauf(a, { maxNumbers: 0 })(tenant), { ok: false, fehler: GLOBALE_DECKE });
  await letzteFlushs(a, b);

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_provision_skip_reason, GLOBALE_DECKE);
  assert.ok(zeile.number_provision_skip_at);
});

test("Kriterium 2: ein letzter Flush der veralteten Instanz setzt vorhandene Vermerke nicht auf NULL oder false zurueck", async () => {
  const { b, tenant } = await zweiInstanzen();
  await gemeinsam.query(
    `UPDATE tenant SET number_release_pending = true, workos_delete_pending = true, cancellation_mail_pending = true,
       cancellation_mail_received_at = $2, number_provision_skip_reason = 'global_cap', number_provision_skip_at = $2 WHERE id = $1`,
    [tenant, EINGANG],
  );

  await letzteFlushs(b);

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(zeile.workos_delete_pending, true);
  assert.equal(zeile.cancellation_mail_pending, true);
  assert.equal(new Date(zeile.cancellation_mail_received_at).toISOString(), EINGANG);
  assert.equal(zeile.number_provision_skip_reason, GLOBALE_DECKE);
  assert.ok(zeile.number_provision_skip_at);
});

test("Kriterium 3: scheitert das gezielte Schreiben der Vermerke, bekommt der Aufrufer den Fehler und die Zeile bleibt unveraendert", async (t) => {
  const zustand = { kaputt: false };
  const { b, tenant } = await zweiInstanzen((text) => {
    if (zustand.kaputt && /^UPDATE tenant SET (number_release_pending|cancellation_mail_pending)/.test(text))
      throw new Error("Datenbank weg");
  });
  t.mock.method(console, "error", () => {});

  zustand.kaputt = true;
  await assert.rejects(b.setContractEndCleanupPending(tenant, { numberReleasePending: true }), /Datenbank weg/);
  await assert.rejects(b.setCancellationMailPending(tenant, { pending: true }), /Datenbank weg/);
  zustand.kaputt = false;
  await b.drainFlushes();

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, null);
  assert.equal(zeile.cancellation_mail_pending, null);
});

test("Kriterium 3: nur die gesetzten Vermerke eines Teil-Patches werden geschrieben", async () => {
  const abfragen = [];
  const { b, tenant } = await zweiInstanzen((text) => abfragen.push(text));
  abfragen.length = 0;

  await b.setContractEndCleanupPending(tenant, { workosDeletePending: true });
  await b.setCancellationMailPending(tenant, { receivedAt: EINGANG });
  await b.drainFlushes();

  const gezielt = abfragen.filter((text) => /^UPDATE tenant SET/.test(text));
  assert.equal(gezielt.length, 1, "ein Vermerk zur Login-Löschung wird nicht mehr geschrieben");
  assert.ok(/SET cancellation_mail_received_at = \$2 WHERE/.test(gezielt[0]));
});

test("Kriterium 3: ein Aufruf ohne Patch wirft nicht und laesst die Zeile unveraendert", async () => {
  const abfragen = [];
  const { a, b, tenant } = await zweiInstanzen(
    (text) => abfragen.push(text),
    "number_release_pending = true, cancellation_mail_pending = true",
  );
  abfragen.length = 0;

  await b.setContractEndCleanupPending(tenant, undefined);
  await b.setCancellationMailPending(tenant, undefined);
  await b.drainFlushes();

  assert.equal(abfragen.filter((text) => /^UPDATE tenant SET/.test(text)).length, 0);
  await letzteFlushs(a);
  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(zeile.cancellation_mail_pending, true);
});

test("Kriterium 3: ein Patch ohne bekanntes Feld loest keinen Schreibzugriff auf die Mandantenzeile aus", async (t) => {
  const abfragen = [];
  const { a, b, tenant } = await zweiInstanzen(
    (text) => abfragen.push(text),
    "workos_delete_pending = true, cancellation_mail_received_at = '2026-11-18T10:00:00.000Z'",
  );
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  abfragen.length = 0;

  await b.setContractEndCleanupPending(tenant, {});
  await b.setContractEndCleanupPending(tenant, { unbekannt: true });
  await b.setCancellationMailPending(tenant, {});
  await b.setCancellationMailPending(tenant, { unbekannt: true });
  await b.drainFlushes();

  assert.equal(abfragen.filter((text) => /^UPDATE tenant SET/.test(text)).length, 0);
  assert.equal(fehlerausgabe.mock.calls.length, 0);
  await letzteFlushs(a);
  const zeile = await gespeichert(tenant);
  assert.equal(zeile.workos_delete_pending, true);
  assert.equal(new Date(zeile.cancellation_mail_received_at).toISOString(), EINGANG);
});

test("Kriterium 1+2: lehnt der Webhook-Nummernkauf aus einem anderen Grund ab, bleibt der Ueberspringgrund in der Zeile leer", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  assert.deepEqual(await anstossImProbelauf(a, { maxNumbersPerTenant: 0 })(tenant), { ok: false, fehler: "tenant_cap" });
  await letzteFlushs(a, b);

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_provision_skip_reason, null);
  assert.equal(zeile.number_provision_skip_at, null);
});

test("lehnt der Nummernkauf wegen der Plattformgrenze ab und scheitert das Schreiben des Grundes, meldet der Anstoss persist_error und der naechste holt den Grund nach", async (t) => {
  const { datenbank, speicher, tenant, nurGemeldet } = await mitScheiterndemKaufvermerk(t);
  const kaufAnstossen = anstossImProbelauf(speicher, { maxNumbers: 0 });

  assert.deepEqual(await kaufAnstossen(tenant), NICHT_GESPEICHERT);
  await nurGemeldet();
  assert.equal((await gespeichert(tenant)).number_provision_skip_reason, null);

  datenbank.kaputt = false;
  assert.deepEqual(await kaufAnstossen(tenant), { ok: false, fehler: GLOBALE_DECKE });
  await speicher.drainFlushes();
  assert.equal((await gespeichert(tenant)).number_provision_skip_reason, GLOBALE_DECKE);
});

test("scheitert beim Nummernkauf das Loeschen des Ueberspringgrundes, entsteht keine Nummer und der naechste Anstoss legt genau eine an", async (t) => {
  const { datenbank, speicher, tenant, nurGemeldet } = await mitScheiterndemKaufvermerk(t);
  await gemeinsam.query("UPDATE tenant SET number_provision_skip_reason = $2, number_provision_skip_at = now() WHERE id = $1", [tenant, GLOBALE_DECKE]);
  const kaufAnstossen = anstossImProbelauf(speicher);

  assert.deepEqual(await kaufAnstossen(tenant), NICHT_GESPEICHERT);
  await nurGemeldet();
  assert.deepEqual((await speicher.nummernbildVon(tenant)).numbers, []);

  datenbank.kaputt = false;
  assert.equal((await kaufAnstossen(tenant)).ok, true);
  assert.equal((await speicher.nummernbildVon(tenant)).numbers.length, 1);
  assert.equal((await gespeichert(tenant)).number_provision_skip_reason, null);
});
