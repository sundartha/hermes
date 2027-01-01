import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { ANRUFPAUSE_PATH } from "../../src/begriffe/betriebswege.ts";
import { DEPLOY_TOKEN_MIN_LENGTH } from "../../src/betrieb/routen/intern-anrufe-laufend.ts";
import { makeInternAnrufpauseRoutes } from "../../src/betrieb/routen/intern-anrufpause.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitRoutenServer } from "./routen-server.js";
import { nummernIn, oeffneFassadeAufTestdatenbank, warteBis } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ZEITGRENZE_MS = 120_000;
const PAUSEN_TABELLE = "platform_anrufpause";
const PAUSEN_TABELLE_VERSTECKT = "platform_anrufpause_versteckt";
const GESPEICHERTE_PAUSE_SQL = `SELECT an FROM ${PAUSEN_TABELLE} WHERE id = 1`;
const TOKEN = "p".repeat(DEPLOY_TOKEN_MIN_LENGTH);
const FALSCHES_TOKEN = "q".repeat(DEPLOY_TOKEN_MIN_LENGTH);
const FEHLERDETAIL = "speicher_v6_kaputt";
const KEIN_ZWISCHENSPEICHER = "no-store";
const UNGUELTIG = Object.freeze({ error: "invalid_body" });
const NICHT_GESPEICHERT = Object.freeze({ error: "persist_failed" });
const UNGUELTIGE_KOERPER = Object.freeze([
  ["fehlt", undefined],
  ["leer", {}],
  ["Text statt Boolean", { an: "true" }],
  ["Zahl statt Boolean", { an: 1 }],
  ["null statt Boolean", { an: null }],
  ["zusaetzlicher Schluessel", { an: true, grund: "wartung" }],
  ["Liste", [true]],
  ["leere Liste", []],
  ["null", null],
  ["Zahl", 7],
  ["Text", "an"],
]);
const MILDER_PARSER = Object.freeze({ strict: false });
const { config } = await import("../../src/config.ts");
const { speicher, db } = await oeffneFassadeAufTestdatenbank();

async function gespeicherterWert() {
  const { rows } = await db.query(GESPEICHERTE_PAUSE_SQL);
  return rows[0]?.an ?? false;
}

const pausenTabelleVerstecken = () =>
  db.exec(`ALTER TABLE ${PAUSEN_TABELLE} RENAME TO ${PAUSEN_TABELLE_VERSTECKT}`);
const pausenTabelleWiederherstellen = () =>
  db.exec(`ALTER TABLE ${PAUSEN_TABELLE_VERSTECKT} RENAME TO ${PAUSEN_TABELLE}`);

async function mitMitschnitt(arbeit) {
  const zeilen = [];
  const { log, warn, error } = console;
  console.log = console.warn = console.error = (...teile) => zeilen.push(teile.join(" "));
  try {
    return { ergebnis: await arbeit(), zeilen };
  } finally {
    Object.assign(console, { log, warn, error });
  }
}

function attrappenSpeicher({ wirft = false, sofort = false } = {}) {
  const attrappe = { an: false, aufrufe: [], freigeben: null, ereignisse: new EventEmitter() };
  attrappe.anrufpauseGelesen = async () => attrappe.an;
  attrappe.setzeAnrufpause = (an) => {
    attrappe.aufrufe.push(an);
    return new Promise((fertig, scheitern) => {
      attrappe.freigeben = () => (wirft ? scheitern(new Error(FEHLERDETAIL)) : fertig(an));
      if (sofort) attrappe.freigeben();
      attrappe.ereignisse.emit("aenderung", "setzen");
    }).then(() => {
      attrappe.an = an;
    });
  };
  return attrappe;
}

function routen(store) {
  return makeInternAnrufpauseRoutes({ config: { auth: { deployToken: TOKEN } }, store });
}

function aufruf(basis, { method, koerper, authorization = `Bearer ${TOKEN}` }) {
  return abrufMitFrist(`${basis}${ANRUFPAUSE_PATH}`, {
    method,
    headers: { authorization, "content-type": "application/json" },
    body: koerper === undefined ? undefined : JSON.stringify(koerper),
  });
}

async function pausenAntwort(antwort) {
  return {
    status: antwort.status,
    kopf: antwort.headers.get("cache-control"),
    koerper: await antwort.json().catch(() => undefined),
  };
}

function setzen(store, koerper, authorization) {
  return mitRoutenServer(
    routen(store),
    async (basis) => pausenAntwort(await aufruf(basis, { method: "POST", koerper, authorization })),
    MILDER_PARSER,
  );
}

async function setzenUndFreigeben(t, store, koerper) {
  return mitMitschnitt(() =>
    mitRoutenServer(routen(store), async (basis) => {
      let vorFreigabe;
      const laeuft = aufruf(basis, { method: "POST", koerper }).then(pausenAntwort);
      laeuft.then((antwort) => {
        vorFreigabe = antwort;
        store.ereignisse.emit("aenderung", "antwort");
      });
      await warteBis(
        t,
        { quellen: [store.ereignisse] },
        () => store.freigeben !== null || vorFreigabe !== undefined,
      );
      const zweiteAnfrage = await aufruf(basis, { method: "GET" }).then(pausenAntwort);
      assert.equal(zweiteAnfrage.status, HTTP_OK, "die zweite Anfrage ist vollstaendig beantwortet");
      const frueheAntwort = vorFreigabe;
      store.freigeben?.();
      return { antwort: await laeuft, vorFreigabe: frueheAntwort };
    }),
  );
}

test("Anrufpause: POST ohne genau {an: <boolean>} gibt 400 und setzt nichts", async () => {
  for (const [fall, koerper] of UNGUELTIGE_KOERPER) {
    const store = attrappenSpeicher({ sofort: true });
    const antwort = await setzen(store, koerper);
    assert.equal(antwort.status, HTTP_BAD_REQUEST, fall);
    assert.deepEqual(antwort.koerper, UNGUELTIG, fall);
    assert.equal(antwort.kopf, KEIN_ZWISCHENSPEICHER, fall);
    assert.deepEqual(store.aufrufe, [], fall);
  }
});

test("Anrufpause: POST mit falschem Token gibt 401 und setzt nichts, auch bei ungueltigem Koerper", async () => {
  for (const koerper of [{ an: true }, {}]) {
    const store = attrappenSpeicher({ sofort: true });
    const { ergebnis: antwort } = await mitMitschnitt(() =>
      setzen(store, koerper, `Bearer ${FALSCHES_TOKEN}`),
    );
    assert.equal(antwort.status, HTTP_UNAUTHORIZED);
    assert.equal(antwort.kopf, KEIN_ZWISCHENSPEICHER);
    assert.deepEqual(store.aufrufe, []);
  }
});

test("Anrufpause: GET mit falschem Token gibt 401 mit no-store", async () => {
  const store = attrappenSpeicher();
  const antwort = await mitRoutenServer(routen(store), async (basis) =>
    pausenAntwort(await aufruf(basis, { method: "GET", authorization: `Bearer ${FALSCHES_TOKEN}` })),
  );
  assert.equal(antwort.status, HTTP_UNAUTHORIZED);
  assert.equal(antwort.kopf, KEIN_ZWISCHENSPEICHER);
});

test("Anrufpause: gueltiges POST antwortet erst nach dem Speichern, und zwar mit genau {an}", { timeout: ZEITGRENZE_MS }, async (t) => {
  for (const an of [true, false]) {
    const store = attrappenSpeicher();
    const { ergebnis } = await setzenUndFreigeben(t, store, { an });
    assert.equal(ergebnis.vorFreigabe, undefined);
    assert.deepEqual(ergebnis.antwort, { status: HTTP_OK, kopf: KEIN_ZWISCHENSPEICHER, koerper: { an } });
    assert.equal(store.an, an);
  }
});

test("Anrufpause: scheitert das Setzen, antwortet POST mit 503 persist_failed, und das Token steht weder in der Antwort noch im Protokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const store = attrappenSpeicher({ wirft: true });
  const { ergebnis, zeilen } = await setzenUndFreigeben(t, store, { an: true });
  assert.equal(ergebnis.vorFreigabe, undefined);
  assert.deepEqual(ergebnis.antwort, { status: HTTP_SERVICE_UNAVAILABLE, kopf: KEIN_ZWISCHENSPEICHER, koerper: NICHT_GESPEICHERT });
  assert.equal(store.an, false);
  assert.ok(!JSON.stringify([ergebnis.antwort, zeilen]).includes(TOKEN), "das Token wurde ausgegeben");
});

test("Anrufpause: der Speicher liest die Pause frisch und schreibt sie in die Datenbank", async () => {
  assert.equal(await speicher.anrufpauseGelesen(), false);
  assert.equal(await speicher.setzeAnrufpause(true), true);
  assert.equal(await speicher.anrufpauseGelesen(), true);
  assert.equal(await gespeicherterWert(), true);
  await speicher.setzeAnrufpause(false);
  assert.equal(await speicher.anrufpauseGelesen(), false);
  assert.equal(await gespeicherterWert(), false);
});

test("Anrufpause: scheitert das Schreiben in die Datenbank, wirft das Setzen und der alte Wert bleibt", async () => {
  assert.equal(await speicher.anrufpauseGelesen(), false);
  await pausenTabelleVerstecken();
  try {
    await assert.rejects(() => speicher.setzeAnrufpause(true));
  } finally {
    await pausenTabelleWiederherstellen();
  }
  assert.equal(await speicher.anrufpauseGelesen(), false);
  assert.equal(await gespeicherterWert(), false);
});

const { postJson } = await import("./routen-server.js");
const { makeOnboardRoutes } = await import("../../src/kundenkonto/eingang.ts");
const { mandantZuAnmeldungIn } = await import("../helpers/mandant-zu-anmeldung.js");
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const VIELE = 1000;
const KEINE = 0;
const UNGUELTIGE_TENANT_ID = { error: "invalid_tenant_id" };
const KEIN_SUBSCRIBER = { error: "no_verified_subscriber" };
const DURCHLASS = (_anfrage, _antwort, weiter) => weiter();
const OPERATOR_FREI = { webAuthMw: DURCHLASS, adminMw: DURCHLASS };
const ONBOARD_ABLEHNUNGEN = [
  ["tenant_inactive", { maxNumbersPerTenant: VIELE }, HTTP_FORBIDDEN],
  ["tenant_cap", { maxNumbersPerTenant: KEINE }, HTTP_CONFLICT],
];
function onboardRouten({ provisioning = {}, nummern = {}, geoAn = false, kaufAn = false } = {}) {
  return makeOnboardRoutes({
    store: speicher,
    mandantZuAnmeldung: mandantZuAnmeldungIn(speicher),
    config: {
      ...config,
      provisioning: {
        ...config.provisioning,
        geoEnabled: geoAn,
        provisioningEnabled: kaufAn,
        forceNumberCountry: "",
        maxNumbersPerTenant: VIELE,
        ...nummern,
      },
    },
    audit: () => {},
    provisioning,
    operatorAuth: OPERATOR_FREI,
  });
}

async function antwortVon(antwort) {
  return { status: antwort.status, koerper: await antwort.json() };
}

function onboardAntwort(router, pfad, koerper) {
  return mitRoutenServer(router, async (basis) =>
    antwortVon(await postJson(`${basis}${pfad}`, koerper)),
  );
}

test("Onboarding: ohne Geo-Treffer legt POST /api/onboard den Kunden und seine Nummer an", async () => {
  const router = onboardRouten({ geoAn: true });
  const tenantId = "t_fehlerantwort_ohne_geo";
  const { status, koerper } = await onboardAntwort(router, "/api/onboard", { tenantId });
  assert.equal(status, HTTP_OK);
  assert.equal(koerper.provisioning, "disabled");
  const { rows: kunden } = await db.query("SELECT id FROM tenant WHERE id = $1", [tenantId]);
  assert.deepEqual(kunden.map(({ id }) => id), [tenantId]);
  const { rows: nummern } = await db.query("SELECT id FROM number WHERE tenant_id = $1", [tenantId]);
  assert.deepEqual(nummern.map(({ id }) => id), [koerper.numberId]);
});

test("Onboarding: Wiederholung ohne aktiven Subscriber antwortet 403 mit der Kennung no_verified_subscriber", async () => {
  const router = onboardRouten();
  const tenantId = "t_fehlerantwort_fremd";
  const ergebnis = await onboardAntwort(router, "/api/onboard/retry", { tenantId });
  assert.deepEqual(ergebnis, { status: HTTP_FORBIDDEN, koerper: KEIN_SUBSCRIBER }, "Kennung statt Satz");
});

test("[NIE1] ein geschlossenes Konto bekommt beim Onboarding 403, ein Kunde an der Hoechstzahl seiner Nummern 409", async () => {
  for (const [grund, nummern, erwartet] of ONBOARD_ABLEHNUNGEN) {
    const tenantId = `t_fehlerantwort_nie1_${grund}`;
    if (grund === "tenant_inactive") await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'closed')", [tenantId]);
    const router = onboardRouten({ nummern });
    const ergebnis = await onboardAntwort(router, "/api/onboard", { tenantId });
    assert.deepEqual(
      ergebnis,
      { status: erwartet, koerper: { error: grund } },
      `error ist der Grund ${grund}`,
    );
  }
});

test("[NIE2] eine tenantId mit Leerzeichen gibt 400 mit der Kennung invalid_tenant_id und legt nichts an", async () => {
  const kaeufe = [];
  const provisioning = {
    queueProvisioning: async (...auftrag) => {
      kaeufe.push(auftrag);
      return { ok: true, wert: { jobId: "job_nie2" } };
    },
    runProvisioningDrainExclusive: async () => {},
  };
  const router = onboardRouten({ provisioning, kaufAn: true });
  const tenantId = "t_fehlerantwort nie2";
  const nummernVorher = await nummernIn(db);
  const ergebnis = await onboardAntwort(router, "/api/onboard", { tenantId });
  assert.deepEqual(ergebnis, { status: HTTP_BAD_REQUEST, koerper: UNGUELTIGE_TENANT_ID }, "Kennung statt Satz");
  const { rows: angelegt } = await db.query("SELECT id FROM tenant WHERE id = $1", [tenantId]);
  assert.deepEqual(angelegt, [], "der abgelehnte Kunde steht nicht in der Datenbank");
  assert.deepEqual(await nummernIn(db), nummernVorher);
  assert.deepEqual(kaeufe, []);
});
