import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { speicherBereiche } from "../../src/store.js";
import { makeSelfServiceRoutes } from "../../src/self-service-routes.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore } from "../pg-helpers.js";
import { kundeAusZustand } from "../helpers.js";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";

const NOW_MS = Date.parse("2026-11-14T08:00:00.000Z");
const OFFEN_MS = 60_000;
const EINRICHTUNG_RUFNUMMER_CENT = 200;

function zustand() {
  return {
    tenants: [
      { id: "t_a", country: "FR", ownerName: "" },
      { id: "t_b", ownerName: "Vorhanden Schon" },
    ],
    numbers: [{ tenantId: "t_a", status: "active" }],
    settings: {},
    calls: [],
  };
}

function speicherMit(state) {
  const speicherungen = [];
  const speicher = {
    load: () => state,
    save: () => speicherungen.push("save"),
    kunde: async (tenantId) => kundeAusZustand(state, tenantId),
  };
  return { speicher, speicherungen };
}

test("mandant: das Profil-Bereich fuehrt keine Mandantensprache mehr", () => {
  const { speicher } = speicherMit(zustand());
  const bereiche = speicherBereiche(speicher);
  assert.deepEqual(Object.keys(bereiche.mandantProfil), ["tenantGeo", "identitaetSetzen", "onboardingErgaenzen"]);
});

test("mandant: tenantGeo liefert das Land des Mandanten, ohne Mandanten null", async () => {
  const { speicher } = speicherMit(zustand());
  const bereiche = speicherBereiche(speicher);
  const antwort = bereiche.mandantProfil.tenantGeo("t_a");
  assert.ok(antwort instanceof Promise);
  assert.deepEqual(await antwort, { country: "FR" });
  assert.deepEqual(await bereiche.mandantProfil.tenantGeo("t_x"), { country: null });
});

async function pgAufbau() {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ('t_a', 'active', ''), ('t_b', 'active', 'Vorhanden Schon')`);
  const speicherungen = [];
  const echtesSave = store.save;
  store.save = (...args) => {
    speicherungen.push("save");
    return echtesSave.apply(store, args);
  };
  return { db, speicherungen, bereiche: speicherBereiche(store) };
}

async function nameVon(db, id) {
  const { rows } = await db.query(`SELECT owner_name, first_name FROM tenant WHERE id = $1`, [id]);
  return rows[0];
}

test("mandant: identitaetSetzen traegt den Namen nur bei leerem Namen in die Kundenzeile ein, ohne den Gesamtzustand zu speichern", async () => {
  const { db, speicherungen, bereiche } = await pgAufbau();
  const antwort = bereiche.mandantProfil.identitaetSetzen("t_a", { firstName: "Ada", lastName: "Lovelace" });
  assert.ok(antwort instanceof Promise);
  await antwort;
  assert.deepEqual(await nameVon(db, "t_a"), { owner_name: "Ada Lovelace", first_name: "Ada" });
  await bereiche.mandantProfil.identitaetSetzen("t_a", { firstName: "Neu", lastName: "Name" });
  await bereiche.mandantProfil.identitaetSetzen("t_b", { firstName: "Neu", lastName: "Name" });
  assert.equal((await nameVon(db, "t_a")).owner_name, "Ada Lovelace");
  assert.equal((await nameVon(db, "t_b")).owner_name, "Vorhanden Schon");
  assert.deepEqual(speicherungen, []);
});

function anrufMit(consults) {
  return { id: "c_1", status: "active", answeredAt: "2026-11-14T07:00:00.000Z", consults };
}

test("rueckfrage: verwaisteSchliessen laesst offene Rueckfragen verfallen und speichert genau einmal", async () => {
  const state = zustand();
  state.calls.push(
    anrufMit([
      { id: "q_1", status: "open", askedAt: "2026-11-14T07:30:00.000Z" },
      { id: "q_2", status: "answered", askedAt: "2026-11-14T07:31:00.000Z" },
      { id: "q_3", status: "open", askedAt: "2026-11-14T07:59:50.000Z" },
    ]),
  );
  const { speicher, speicherungen } = speicherMit(state);
  const antwort = speicherBereiche(speicher).rueckfrageAbschluss.verwaisteSchliessen("c_1", {
    nowMs: NOW_MS,
    openMs: OFFEN_MS,
  });
  assert.ok(antwort instanceof Promise);
  await antwort;
  const [anruf] = state.calls;
  assert.deepEqual(
    anruf.consults.map((consult) => consult.status),
    ["expired", "answered", "expired"],
  );
  assert.deepEqual(
    anruf.consults.map((consult) => consult.orphanedAt !== undefined),
    [false, false, true],
  );
  assert.deepEqual(speicherungen, ["save"]);
});

test("rueckfrage: verwaisteSchliessen speichert nicht, wenn nichts offen ist oder der Anruf fehlt", async () => {
  const state = zustand();
  state.calls.push(anrufMit([{ id: "q_2", status: "answered", askedAt: "2026-11-14T07:31:00.000Z" }]));
  const { speicher, speicherungen } = speicherMit(state);
  const bereiche = speicherBereiche(speicher);
  await bereiche.rueckfrageAbschluss.verwaisteSchliessen("c_1", { nowMs: NOW_MS, openMs: OFFEN_MS });
  await bereiche.rueckfrageAbschluss.verwaisteSchliessen("c_fehlt", { nowMs: NOW_MS, openMs: OFFEN_MS });
  assert.deepEqual(speicherungen, []);
});

async function mitSelbstbedienung({ store, zahlung }, lauf) {
  const mw = (_req, _res, next) => next();
  const router = makeSelfServiceRoutes({
    store,
    webAuthMw: mw,
    webAuthPendingMw: mw,
    audit: () => {},
    config: withConfigNamespaces({
      paymentEnabled: zahlung,
      paymentCurrency: "eur",
      minutenJeTarif: { starter: 100, business: 300 },
    }),
    billing: {},
    accounts: null,
  });
  const app = express();
  app.request.tenant = { tenantId: "t_a", sub: "sub_a", status: "active" };
  app.use(router);
  const server = await new Promise((aufloesen) => {
    const s = app.listen(0, "127.0.0.1", () => aufloesen(s));
  });
  try {
    await lauf(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((aufloesen) => server.close(aufloesen));
  }
}

function routenSpeicher(state, ueberschreibung = {}) {
  return mitAboGelesen({
    load: () => state,
    nummernbildVon: async (tenantId) => ({
      numbers: state.numbers.filter((nummer) => nummer.tenantId === tenantId),
      provisioningJobs: [],
    }),
    tenantStripe: () => ({ customerId: "cus_1", paymentMethodId: "pm_1" }),
    tenantSubscription: () => ({ planSlug: "business" }),
    ...ueberschreibung,
  });
}

test("billing/status: der Preis Einrichtung Rufnummer kommt aus dem Katalog, auch mit ausgeschaltetem Zahlungsschalter", async () => {
  const gebuehr = async (zahlung) => {
    let koerper = null;
    await mitSelbstbedienung({ store: routenSpeicher(zustand()), zahlung }, async (basis) => {
      koerper = await (await abrufMitFrist(`${basis}/api/self-service/billing/status`)).json();
    });
    return koerper.numberSetupFeeCents;
  };
  assert.equal(await gebuehr(true), EINRICHTUNG_RUFNUMMER_CENT, "der Zahlungsstatus nennt den Preis Einrichtung Rufnummer aus dem Katalog");
  assert.equal(await gebuehr(false), EINRICHTUNG_RUFNUMMER_CENT, "der Preis Einrichtung Rufnummer steht auch mit ausgeschaltetem Zahlungsschalter im Zahlungsstatus");
});

test("newsletter/confirm und unsubscribe: die Seite folgt der Sprachangabe, nicht dem Land des Mandanten", async () => {
  const state = zustand();
  state.tenants[0].country = "US";
  state.numbers = [];
  const store = routenSpeicher(state, {
    confirmNewsletterRecipientByToken: () => ({ tenantId: "t_a", email: "a@example.com" }),
    unsubscribeNewsletterRecipientByToken: () => ({ tenantId: "t_a", email: "a@example.com" }),
  });
  await mitSelbstbedienung({ store, zahlung: false }, async (basis) => {
    for (const pfad of ["/newsletter/confirm?token=abc&sprache=de", "/newsletter/unsubscribe?token=abc&sprache=de"]) {
      const antwort = await abrufMitFrist(`${basis}${pfad}`);
      assert.equal(antwort.status, 200, pfad);
      assert.match(await antwort.text(), /<html lang="de">/, pfad);
    }
  });
});

test("newsletter/confirm: ein werfender Speicher liefert eine 500-Antwort statt die Anfrage haengen zu lassen", async () => {
  const store = routenSpeicher(zustand(), {
    confirmNewsletterRecipientByToken: () => {
      throw new Error("speicher_ausgefallen");
    },
  });
  await mitSelbstbedienung({ store, zahlung: false }, async (basis) => {
    const antwort = await abrufMitFrist(`${basis}/newsletter/confirm?token=abc`);
    assert.equal(antwort.status, 500);
  });
});

test("newsletter/unsubscribe: ein werfender Speicher liefert eine 500-Antwort statt die Anfrage haengen zu lassen", async () => {
  const store = routenSpeicher(zustand(), {
    unsubscribeNewsletterRecipientByToken: () => {
      throw new Error("speicher_ausgefallen");
    },
  });
  await mitSelbstbedienung({ store, zahlung: false }, async (basis) => {
    const antwort = await abrufMitFrist(`${basis}/newsletter/unsubscribe?token=abc`);
    assert.equal(antwort.status, 500);
  });
});
