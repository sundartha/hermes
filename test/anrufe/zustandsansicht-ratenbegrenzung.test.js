import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { kundeAttrappe, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";

const HTTP_OK = 200;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_FEHLER = 500;
const GRENZE = 3;
const LESE_E164 = "+49111";
const VERGANGENER_TERMIN = { id: "alt", end: "2000-01-01T00:00:00.000Z" };
const ZWOELF_KOMMENDE_TERMINE = Array.from({ length: 12 }, (_, nummer) => ({ id: `e${nummer}`, end: `2999-01-${String(nummer + 10)}T10:00:00.000Z` }));

const auszug = () => ({
  calls: [{ id: "call_1", tenantId: BOOTSTRAP_TENANT_ID, transcript: [], streamToken: "geheim" }],
  actionItems: [{ id: "a_1" }, { id: "a_2" }],
  notifications: [{ id: "n_1" }],
});

function speicher(ueberschreibung = {}) {
  return mitAboGelesen({
    nummernbildVon: async () => ({ numbers: [{ tenantId: BOOTSTRAP_TENANT_ID, status: "active", provider: "telnyx", e164: LESE_E164 }], provisioningJobs: [] }),
    kundeOderRueckfall: async () => kundeAttrappe({ settings: {}, ownerName: "Jonas" }),
    kunde: async () => kundeAttrappe({ settings: {}, ownerName: "Jonas" }),
    exportTenantDataGelesen: async () => auszug(),
    anrufeFuerAnsicht: async () => auszug(),
    zaehleAnrufeSeit: () => 0,
    usageOf: () => ({ inputTokens: 1, outputTokens: 2, costCents: 3, calls: 4 }),
    tenantSubscription: () => ({ planSlug: null, currentPeriodStart: null, currentPeriodEnd: null, periodCreditRevoked: false }),
    getCalendar: () => [VERGANGENER_TERMIN, ...ZWOELF_KOMMENDE_TERMINE],
    ...ueberschreibung,
  });
}

async function mitApp(store, lauf) {
  const audits = [];
  const app = express();
  app.use(
    makeReadRoutes({
      store,
      config: withConfigNamespaces({ llmModel: "claude-haiku-4-5", voiceEngine: "budget" }),
      audit: (...args) => audits.push(args),
      tenant: {
        requestTenant: () => BOOTSTRAP_TENANT_ID,
        requireTenant: () => BOOTSTRAP_TENANT_ID,
        tenantOwnsCall: () => true,
      },
    }),
  );
  const server = await new Promise((fertig) => {
    const s = app.listen(0, "127.0.0.1", () => fertig(s));
  });
  try {
    await lauf({ base: `http://127.0.0.1:${server.address().port}`, audits });
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

const statusFolge = async (url, anzahl, optionen = {}) => {
  const folge = [];
  for (let nummer = 0; nummer < anzahl; nummer += 1) {
    const antwort = await abrufMitFrist(url, optionen);
    await antwort.text();
    folge.push(antwort.status);
  }
  return folge;
};

test("am echten Server: RATE_LIMIT_PER_MIN begrenzt auch die lokalen Aufrufe von Zustandsansicht und Export", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: { RATE_LIMIT_PER_MIN: String(GRENZE) },
    seed: seedState({}),
  });
  try {
    for (const pfad of ["/api/state", "/api/tenant-data/export"]) {
      const url = `${srv.localUrl}${pfad}`;
      const mandant = (id) => ({ headers: { "x-internal-tenant": id } });
      const a = await statusFolge(url, GRENZE + 1, mandant(`${pfad}-a`));
      assert.ok(a.slice(0, GRENZE).every((status) => status !== HTTP_TOO_MANY_REQUESTS), `${pfad} ${a}`);
      assert.equal(a[GRENZE], HTTP_TOO_MANY_REQUESTS, pfad);
      const b = await statusFolge(url, 1, mandant(`${pfad}-b`));
      assert.notEqual(b[0], HTTP_TOO_MANY_REQUESTS, `${pfad}: anderer Mandant bleibt frei`);
    }
    assert.deepEqual(await statusFolge(`${srv.localUrl}/api/state`, 1, { headers: { "x-internal-tenant": "/api/tenant-data/export-a" } }), [HTTP_OK]);
  } finally {
    await srv.stop();
  }
});

for (const [pfad, name, quelle] of [
  ["/api/state", "kundeMitAbo", "Kunde und Abo"],
  ["/api/state", "anrufeFuerAnsicht", "Anrufe"],
  ["/api/tenant-data/export", "exportTenantDataGelesen", "Export"],
  ["/api/tenant-data/export", "kunde", "Kunde"],
]) {
  test(`${pfad}: Scheitert das Lesen aus der Datenbank (${quelle}), kommt 500, und es ist kein Export vermerkt`, async () => {
    const store = speicher();
    store[name] = () => Promise.reject(new Error("speicher spaet kaputt"));
    await mitApp(store, async ({ base, audits }) => {
      const antwort = await abrufMitFrist(`${base}${pfad}`);
      assert.equal(antwort.status, HTTP_SERVER_FEHLER);
      assert.match(await antwort.text(), /speicher spaet kaputt/);
      assert.deepEqual(audits, [], "ein gescheiterter Export steht nicht im Protokoll");
    });
  });
}

test("GET /api/state: Der Kunde sieht seine Nummer, ihren Status und das eingestellte Modell (#3400)", async () => {
  await mitApp(speicher(), async ({ base }) => {
    const antwort = await abrufMitFrist(`${base}/api/state`);
    assert.equal(antwort.status, HTTP_OK);
    const { number, numberStatus, model, voiceEngine } = (await antwort.json()).agent;
    assert.deepEqual({ number, numberStatus, model, voiceEngine }, { number: LESE_E164, numberStatus: "active", model: "claude-haiku-4-5", voiceEngine: "budget" });
  });
});

test("GET /api/state: Der Kalender zeigt die naechsten zehn Termine und keinen vergangenen", async () => {
  await mitApp(speicher(), async ({ base }) => {
    const { calendar } = await (await abrufMitFrist(`${base}/api/state`)).json();
    assert.deepEqual(calendar.map(({ id }) => id), ["e0", "e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9"]);
  });
});

test("GET /api/state: ein Kunde, der noch keinen Namen hinterlegt hat, bekommt einen leeren Namen", async () => {
  const store = speicher({ kundeOderRueckfall: async () => kundeAttrappe({ ownerName: null }) });
  await mitApp(store, async ({ base }) => {
    const body = await (await abrufMitFrist(`${base}/api/state`)).json();
    assert.equal(body.agent.owner, "");
  });
});

test("GET /api/tenant-data/export: Audit-Zeile mit den Zahlen, Anrufe ohne interne Felder (#3400)", async () => {
  await mitApp(speicher(), async ({ base, audits }) => {
    const body = await (await abrufMitFrist(`${base}/api/tenant-data/export`)).json();
    assert.equal("streamToken" in body.calls[0], false);
    assert.equal(audits.length, 1);
    assert.equal(audits[0][0], "data_export");
    assert.equal(audits[0][2], "calls=1 actionItems=2 notifications=1");
  });
});
