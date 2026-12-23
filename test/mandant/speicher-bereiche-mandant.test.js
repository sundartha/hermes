import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";

const {
  speicher: { speicherBereiche },
} = await oeffneFassadeAufPglite();

const KONTO = [
  ["exportTenantDataGelesen", ["t_a"], { calls: [] }],
  ["setPrivateNumber", ["t_a", "+4915112345678"], "+4915112345678"],
];
const ABO_LESER = [
  ["tenantStripe", { customerId: "cus_1", paymentMethodId: "pm_1" }],
  ["tenantSubscription", { planSlug: "starter", zustand: "aktiv" }],
];
const KONTO_SCHLUESSEL = [
  "exportTenantDataGelesen",
  "tenantPrivateNumber",
  "tenantPrivateNumberLesen",
  "setPrivateNumber",
  "tenantStripe",
  "tenantSubscription",
];
const NUMMER_LESER = ["tenantPrivateNumber", "tenantPrivateNumberLesen"];

function attrappe(tabelle) {
  const aufrufe = [];
  const speicher = {};
  for (const [name, , ergebnis] of tabelle) {
    speicher[name] = (...args) => {
      aufrufe.push([name, ...args]);
      return ergebnis;
    };
  }
  return { speicher, aufrufe };
}

test("konto: jede Bereichsfunktion liefert ein Promise mit Argumenten und Ergebnis der Speicherfunktion", async () => {
  const { speicher, aufrufe } = attrappe(KONTO);
  const funktionen = speicherBereiche(speicher).konto;
  assert.deepEqual(Object.keys(funktionen), KONTO_SCHLUESSEL);
  for (const [name, args, ergebnis] of KONTO) {
    const antwort = funktionen[name](...args);
    assert.ok(antwort instanceof Promise, name);
    assert.deepEqual(await antwort, ergebnis, name);
  }
  assert.deepEqual(aufrufe, KONTO.map(([name, args]) => [name, ...args]));
});

for (const [name, erwartet] of ABO_LESER) {
  test(`konto: ${name} liest Abo und Stripe-Daten frisch aus der Datenbank und reicht einen Lesefehler weiter`, async () => {
    const gelesen = [];
    const frisch = {
      aboGelesen: async (tenantId) => {
        gelesen.push(tenantId);
        return { abo: ABO_LESER[1][1], stripe: ABO_LESER[0][1] };
      },
      tenantStripe: () => assert.fail("tenantStripe liest die Kopie im Speicher"),
      tenantSubscription: () => assert.fail("tenantSubscription liest die Kopie im Speicher"),
    };
    assert.deepEqual(await speicherBereiche(frisch).konto[name]("t_a"), erwartet);
    assert.deepEqual(gelesen, ["t_a"]);

    const kaputt = { aboGelesen: async () => Promise.reject(new Error("Datenbank weg")) };
    await assert.rejects(() => speicherBereiche(kaputt).konto[name]("t_a"), /Datenbank weg/);
  });
}

for (const name of NUMMER_LESER) {
  test(`konto: ${name} liest die eigene Nummer frisch aus der Kundenzeile und reicht einen Lesefehler weiter`, async () => {
    const gelesen = [];
    const speicher = {
      kunde: (tenantId) => {
        gelesen.push(tenantId);
        return { privateNumber: "+4915112345678" };
      },
    };
    const konto = speicherBereiche(speicher).konto;
    assert.equal(await konto[name]("t_a"), "+4915112345678");
    assert.deepEqual(gelesen, ["t_a"]);
    speicher.kunde = () => {
      throw new Error("lesen kaputt");
    };
    await assert.rejects(konto[name]("t_a"), /lesen kaputt/);
  });
}

test("konto: Speicherfunktionen werden erst beim Aufruf gelesen und ein Wurf wird zur Ablehnung", async () => {
  const { speicher } = attrappe(KONTO);
  const funktionen = speicherBereiche(speicher).konto;
  speicher.aboGelesen = async () => ({ abo: {}, stripe: "spaet" });
  assert.equal(await funktionen.tenantStripe("t_a"), "spaet");
  speicher.aboGelesen = () => {
    throw new Error("kaputt");
  };
  await assert.rejects(funktionen.tenantStripe("t_a"), /kaputt/);
});

const NUMMER = "+4915112345678";

async function starteSelbstbedienung(store) {
  const audits = [];
  const mw = (_req, _res, next) => next();
  const router = makeSelfServiceRoutes({
    store,
    webAuthMw: mw,
    webAuthPendingMw: mw,
    audit: (aktion, _req, detail) => audits.push([aktion, detail]),
    config: withConfigNamespaces({
      paymentEnabled: true,
      paymentCurrency: "eur",
      numberSetupFeeCents: 0,
      minutenJeTarif: { starter: 100, business: 300 },
    }),
    billing: {},
    accounts: null,
  });
  const app = express();
  app.request.tenant = { tenantId: "t_a", sub: "sub_a", status: "active" };
  app.use(express.json());
  app.use(router);
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
    audits,
  };
}

function post(app, pfad, body) {
  return abrufMitFrist(`${app.base}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function mitApp(store, lauf) {
  const app = await starteSelbstbedienung(store);
  try {
    await lauf(app);
  } finally {
    await app.close();
  }
}

test("private-number: Speichern meldet gesetzt, die Nummer geht unveraendert an den Speicher", async () => {
  const gesetzt = [];
  const store = {
    setPrivateNumber: (tenant, nummer) => {
      gesetzt.push([tenant, nummer]);
      return NUMMER;
    },
    tenantPrivateNumber: () => null,
    kunde: () => ({ privateNumber: null }),
  };
  await mitApp(store, async (app) => {
    const antwort = await post(app, "/api/self-service/private-number", { privateNumber: NUMMER });
    assert.equal(antwort.status, 200);
    assert.deepEqual(await antwort.json(), { ok: true, hasPrivateNumber: true });
    assert.deepEqual(gesetzt, [["t_a", NUMMER]]);
    assert.deepEqual(app.audits, [["self_service_private_number", "outcome=set"]]);
  });
});

test("private-number: Loeschen meldet nicht gesetzt", async () => {
  const store = { setPrivateNumber: () => null, tenantPrivateNumber: () => null, kunde: () => ({ privateNumber: null }) };
  await mitApp(store, async (app) => {
    const antwort = await post(app, "/api/self-service/private-number", { privateNumber: "" });
    assert.deepEqual(await antwort.json(), { ok: true, hasPrivateNumber: false });
    assert.deepEqual(app.audits, [["self_service_private_number", "outcome=cleared"]]);
  });
});

test("private-number: scheitert das Speichern an der Datenbank, antwortet die Route 503 statt ungueltiger Eingabe", async () => {
  const store = {
    setPrivateNumber: async () => {
      throw new Error("Datenbank weg");
    },
    tenantPrivateNumber: () => null,
    kunde: () => ({ privateNumber: null }),
  };
  await mitApp(store, async (app) => {
    const antwort = await post(app, "/api/self-service/private-number", { privateNumber: NUMMER });
    assert.equal(antwort.status, 503);
    assert.deepEqual(await antwort.json(), { error: "private_number_not_saved" });
  });
});

function abrechnungsSpeicher(ueberschreibung = {}) {
  return mitAboGelesen({
    load: () => ({ tenants: [], numbers: [] }),
    nummernbildVon: async () => ({ numbers: [], provisioningJobs: [] }),
    tenantStripe: () => ({ customerId: "cus_1", paymentMethodId: "pm_1" }),
    tenantSubscription: () => ({ planSlug: "business" }),
    ...ueberschreibung,
  });
}

test("billing/status: Karte, Plan und Waehrung kommen aus den Mandanten-Bereichsfunktionen", async () => {
  await mitApp(abrechnungsSpeicher(), async (app) => {
    const antwort = await abrufMitFrist(`${app.base}/api/self-service/billing/status`);
    assert.equal(antwort.status, 200);
    const koerper = await antwort.json();
    assert.equal(koerper.hasCard, true);
    assert.equal(koerper.planSlug, "business");
    assert.equal(koerper.status, "active");
    assert.equal(koerper.currency, "eur");
  });
});

test("billing/status: ohne Karte und ohne Plan", async () => {
  const store = abrechnungsSpeicher({ tenantStripe: () => ({}), tenantSubscription: () => ({ planSlug: null }) });
  await mitApp(store, async (app) => {
    const koerper = await (await abrufMitFrist(`${app.base}/api/self-service/billing/status`)).json();
    assert.equal(koerper.hasCard, false);
    assert.equal(koerper.planSlug, null);
  });
});

test("billing/status: ein Wurf beim Lesen wird zum Serverfehler statt zum haengenden Aufruf", async () => {
  const store = abrechnungsSpeicher({
    tenantSubscription: () => {
      throw new Error("abo kaputt");
    },
  });
  await mitApp(store, async (app) => {
    const antwort = await abrufMitFrist(`${app.base}/api/self-service/billing/status`);
    assert.equal(antwort.status, 500);
  });
});
