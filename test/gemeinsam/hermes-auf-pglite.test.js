import assert from "node:assert/strict";
import { test } from "node:test";

import * as pgHilfen from "../pg-helpers.js";
import { TELNYX_TEST_PEER_NUMBER, placeCall, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "./erfundene-geheimnisse.js";
import { starteErfolgreicheAttrappe, vorspannSeedNummer } from "./vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_ZAHLUNG_NOETIG = 402;
const HTTP_NICHT_GEFUNDEN = 404;
const WORKOS_BASIS = "https://workos.hermes-pglite.invalid";
const MANDANTEN = Object.freeze(["tenant_a", "tenant_b", "tenant_c"]);
const ANFRAGEN_JE_MANDANT = 21;
const WIEDERHOLUNGEN = 20;
const PROBE_WARTEZEIT_MS = 20_000;
const DECKE_CENT = 500;
const BEGINN = "2026-09-15T08:00:00.000Z";
const ENDE = "2026-09-15T08:01:00.000Z";

async function mitHermes(optionen, aktion) {
  assert.equal(typeof pgHilfen.starteHermesAufPglite, "function", "die Testhilfe starteHermesAufPglite fehlt");
  const hermes = await pgHilfen.starteHermesAufPglite(optionen);
  try {
    return await aktion(hermes);
  } finally {
    await hermes.stop();
  }
}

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

const alsMandant = (hermes, mandant, { pfad, method = "GET" }) =>
  abrufMitFrist(
    `${hermes.localUrl}${pfad}`,
    { method, headers: { "x-internal-tenant": mandant } },
    { wartezeitMs: PROBE_WARTEZEIT_MS },
  );

test("Hermes auf pglite: eine Route liefert den gesaeten Anruf, und der gesaete Bestand ist wertgleich lesbar", async () => {
  const bestand = mandantenBestand();
  await mitHermes({ seed: bestand }, async (hermes) => {
    const antwort = await alsMandant(hermes, "tenant_a", { pfad: "/api/calls/call_tenant_a" });
    assert.equal(antwort.status, HTTP_OK);
    assert.equal((await antwort.json()).goal, "Ziel von tenant_a");

    const gelesen = await hermes.leseSpeicher();
    for (const gesaet of bestand.calls) {
      const anruf = gelesen.calls.find((eintrag) => eintrag.id === gesaet.id);
      assert.equal(anruf.tenantId, gesaet.tenantId);
      assert.equal(anruf.goal, gesaet.goal);
      assert.equal(anruf.startedAt, BEGINN);
      assert.deepEqual(anruf.transcript, gesaet.transcript);
      assert.deepEqual(anruf.actionItemIds, [`punkt_${gesaet.tenantId}`]);
    }
    const eigeneNummer = gelesen.numbers.find((nummer) => nummer.id === "num_tenant_b");
    assert.equal(eigeneNummer.e164, nummernEndung(1));
    assert.equal(gelesen.tenants.find((mandant) => mandant.id === "tenant_c").ownerName, "Inhaber tenant_c");
    assert.equal(gelesen.numbers.find((nummer) => nummer.id === "num_owner_seed").tenantId, BOOTSTRAP_TENANT_ID);
    assert.equal(gelesen.settings[BOOTSTRAP_TENANT_ID].agentName, "Hermes");
    assert.equal("reservations" in gelesen, false, "nicht aus der Datenbank gelesene Bereiche liefert leseSpeicher nicht");
  });
});

test("Hermes auf pglite: eine Schreibwirkung ueber eine Route steht nach leseSpeicher als Zeile in Postgres", async () => {
  await mitHermes({ seed: seedState({ calls: [seedCall({ id: "call_laufend" })] }) }, async (hermes) => {
    const zeile = () => hermes.sql("SELECT status FROM call WHERE id = $1", ["call_laufend"]);
    assert.deepEqual((await zeile()).rows, [{ status: "active" }]);

    const antwort = await alsMandant(hermes, BOOTSTRAP_TENANT_ID, { pfad: "/api/calls/call_laufend/cancel", method: "POST" });
    assert.equal(antwort.status, HTTP_OK);

    const gelesen = await hermes.leseSpeicher();
    assert.deepEqual((await zeile()).rows, [{ status: "cancelled" }]);
    assert.equal(gelesen.calls.find((anruf) => anruf.id === "call_laufend").status, "cancelled");
  });
});

test("Hermes auf pglite: die Anmeldung leitet weiter und die Datenbankrolle sieht keine fremden Mandantenzeilen", async () => {
  const env = { SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS, WORKOS_API_BASE: WORKOS_BASIS };
  await mitHermes({ env, seed: mandantenBestand() }, async (hermes) => {
    const anmeldung = await abrufMitFrist(`${hermes.localUrl}/auth/login`, { redirect: "manual" });
    assert.equal(anmeldung.status, HTTP_WEITERLEITUNG);
    assert.equal(new URL(anmeldung.headers.get("location")).origin, WORKOS_BASIS);

    const rolle = await hermes.sqlAlsHermes(
      undefined,
      "SELECT current_setting('is_superuser') AS superuser, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(rolle.rows, [{ superuser: "off", rolsuper: false, rolbypassrls: false }]);

    for (const tabelle of ["call", "number", "action_item", "notification", "transcript_segment"]) {
      const sichtbar = await hermes.sqlAlsHermes("tenant_a", `SELECT DISTINCT tenant_id FROM ${tabelle}`);
      assert.deepEqual(sichtbar.rows, [{ tenant_id: "tenant_a" }], tabelle);
    }
    const ohneMandant = await hermes.sqlAlsHermes("", "SELECT tenant_id FROM call");
    assert.deepEqual(ohneMandant.rows, []);
    const alle = await hermes.sql("SELECT DISTINCT tenant_id FROM call ORDER BY tenant_id");
    assert.deepEqual(alle.rows.map((zeile) => zeile.tenant_id), [...MANDANTEN]);
  });
});

const PROBEN = [
  async (hermes, mandant) => {
    const antwort = await alsMandant(hermes, mandant, { pfad: "/api/state" });
    const zustand = await antwort.json();
    return [antwort.status, zustand.calls?.map((anruf) => anruf.id), zustand.agent?.number, zustand.agent?.owner];
  },
  async (hermes, mandant) => {
    const antwort = await alsMandant(hermes, mandant, { pfad: "/api/tenant-data/export" });
    const auszug = await antwort.json();
    const ids = (liste) => liste?.map((eintrag) => eintrag.id);
    return [antwort.status, ids(auszug.calls), ids(auszug.actionItems), ids(auszug.notifications), auszug.tenantId];
  },
  async (hermes, mandant) => {
    const nachbar = MANDANTEN[(MANDANTEN.indexOf(mandant) + 1) % MANDANTEN.length];
    const eigen = await alsMandant(hermes, mandant, { pfad: `/api/calls/call_${mandant}` });
    const fremd = await alsMandant(hermes, mandant, { pfad: `/api/calls/call_${nachbar}` });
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

test("Hermes auf pglite: gleichzeitige Anfragen dreier Mandanten liefern in 20 Wiederholungen nur die eigenen Daten", async () => {
  await mitHermes({ env: { RATE_LIMIT_PER_MIN: "100000" }, seed: mandantenBestand() }, async (hermes) => {
    const anfragen = anfragenDerRunde();
    assert.equal(anfragen.length, MANDANTEN.length * ANFRAGEN_JE_MANDANT);
    for (let runde = 0; runde < WIEDERHOLUNGEN; runde += 1) {
      const bekommen = await Promise.all(anfragen.map(({ mandant, art }) => PROBEN[art](hermes, mandant)));
      assert.deepEqual(bekommen, anfragen.map(({ mandant, art }) => ERWARTET[art](mandant)), `Runde ${runde}`);
    }
    assert.doesNotMatch(hermes.stdout, /\[pg\] .*fehlgeschlagen|unexpected parseComplete|portal "[^"]*" does not exist/);
  });
});

function bestandMitVerbrauch(costCents) {
  const bestand = seedState();
  bestand.usage = { [BOOTSTRAP_TENANT_ID]: { inputTokens: 0, outputTokens: 0, costCents, calls: 1 } };
  return bestand;
}

async function anrufBeiVerbrauch(costCents) {
  const attrappe = await starteErfolgreicheAttrappe("pglite", [BOOTSTRAP_TENANT_ID]);
  const env = { ...attrappe.env, DEFAULT_TENANT_BUDGET_CENTS: String(DECKE_CENT) };
  try {
    return await mitHermes({ env, seed: bestandMitVerbrauch(costCents) }, async (hermes) => {
      const antwort = await placeCall(hermes);
      await antwort.arrayBuffer();
      const gelesen = await hermes.leseSpeicher();
      return { status: antwort.status, anrufe: gelesen.calls.filter((anruf) => anruf.to === TELNYX_TEST_PEER_NUMBER).length };
    });
  } finally {
    await attrappe.close();
  }
}

test("Hermes auf pglite: gesaeter Verbrauch an der Kostendecke fuehrt auf POST /api/calls zu 402 ohne Anruf", async () => {
  assert.deepEqual(await anrufBeiVerbrauch(DECKE_CENT), { status: HTTP_ZAHLUNG_NOETIG, anrufe: 0 });
});

test("Hermes auf pglite: gesaeter Verbrauch knapp unter der Kostendecke laesst den Anruf auf POST /api/calls zu", async () => {
  assert.deepEqual(await anrufBeiVerbrauch(DECKE_CENT - 1), { status: HTTP_OK, anrufe: 1 });
});

test("Hermes auf pglite: Verbrauch in der alten Euro-Form des Bestands zaehlt in Cent", async () => {
  const bestand = seedState();
  bestand.usage = { inputTokens: 0, outputTokens: 0, costEur: 1.23, calls: 1 };
  await mitHermes({ seed: bestand }, async (hermes) => {
    const gelesen = await hermes.leseSpeicher();
    assert.equal(gelesen.usage[BOOTSTRAP_TENANT_ID].costCents, 123);
  });
});

async function startScheitertMit(seed, muster) {
  await assert.rejects(mitHermes({ seed }, async () => {}), muster);
}

test("Hermes auf pglite: ein Feld ohne Spalte bricht den Start ab und nennt das Feld", async () => {
  await startScheitertMit(seedState({ calls: [seedCall({ gibtEsNicht: "x" })] }), /calls\.0\.gibtEsNicht/);
});

test("Hermes auf pglite: ein Wert, der nicht wertgleich lesbar ist, bricht den Start ab und nennt das Feld", async () => {
  await startScheitertMit(seedState({ settings: { language: "fr" } }), new RegExp(`settings\\.${BOOTSTRAP_TENANT_ID}\\.language`));
});

test("Hermes auf pglite: ein Bereich, den die Hilfe nicht saeen kann, bricht den Start ab und nennt ihn", async () => {
  const bestand = seedState();
  bestand.usageEvents = [{ id: "ue_1", tenantId: BOOTSTRAP_TENANT_ID }];
  await startScheitertMit(bestand, /usageEvents/);
});
