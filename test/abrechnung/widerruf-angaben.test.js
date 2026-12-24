import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import {
  angaben,
  neuerAnschluss,
  starteHermesMitMail,
  widerrufe,
  widerrufeAlsFormular,
} from "./widerruf-hilfen.js";

const ANGABEN_PFAD = "/api/widerruf/angaben";
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const VERSUCHE_JE_ANSCHLUSS = 10;
const WEBSITES = ["https://sundartha.com", "https://www.sundartha.com"];
const LABOR = "https://hermes-web-staging.onrender.com";
const FREMDE_SEITE = "https://fremd.example";
const FREIGABE = "access-control-allow-origin";
const MIT_COOKIES = "access-control-allow-credentials";

const KUNDEN = Object.freeze({
  starter: {
    mandant: "t_angaben_starter",
    status: "active",
    name: "Erika Beispiel",
    tarif: "starter",
    email: "erika@angaben.example",
  },
  pro: {
    mandant: "t_angaben_pro",
    status: "active",
    name: null,
    tarif: "business",
    email: "ohne-name@angaben.example",
  },
  ohneTarif: {
    mandant: "t_angaben_ohne_tarif",
    status: "active",
    name: "Max Muster",
    tarif: null,
    email: "max@angaben.example",
  },
  gesperrt: {
    mandant: "t_angaben_gesperrt",
    status: "suspended",
    name: "Gesa Gesperrt",
    tarif: "starter",
    email: "gesa@angaben.example",
  },
});

const sitzungVon = (schluessel) => `sitzung-angaben-${schluessel}`;
const cookieVon = (schluessel) =>
  `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzungVon(schluessel), WEB_SITZUNGS_GEHEIMNIS))}`;

const BESTAND = Object.entries(KUNDEN).flatMap(([schluessel, kunde]) => [
  {
    text: `INSERT INTO tenant (id, status, owner_name, stripe_plan_slug, abo_zustand)
      VALUES ($1, $2, $3, $4, CASE WHEN $4::text IS NULL THEN NULL ELSE 'aktiv' END)`,
    werte: [kunde.mandant, kunde.status, kunde.name, kunde.tarif],
  },
  {
    text: "INSERT INTO account (sub, email, tenant_id, role) VALUES ($1, $2, $3, 'owner')",
    werte: [`sub-${kunde.mandant}`, kunde.email, kunde.mandant],
  },
  {
    text: "INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, '2030-01-01T00:00:00Z')",
    werte: [sitzungVon(schluessel), `sub-${kunde.mandant}`, kunde.mandant],
  },
]);

let hermes;
before(async () => {
  hermes = await starteHermesMitMail({ vorStart: BESTAND });
});
after(() => hermes?.beenden());

async function holeAngaben({ cookie, origin, von = neuerAnschluss() } = {}) {
  const antwort = await abrufMitFrist(`${hermes.srv.localUrl}${ANGABEN_PFAD}`, {
    headers: {
      "x-forwarded-for": von,
      ...(cookie ? { cookie } : {}),
      ...(origin ? { origin } : {}),
    },
  });
  const text = await antwort.text();
  return { status: antwort.status, text, kopf: (name) => antwort.headers.get(name) };
}

function alsJson(antwort) {
  try {
    return JSON.parse(antwort.text);
  } catch {
    assert.fail(`die Antwort ist kein JSON: ${antwort.text}`);
  }
}

test("GET /api/widerruf/angaben gibt einem angemeldeten Kunden genau Name, Vertrag und Kontoadresse zum Vorausfüllen", async () => {
  const antwort = await holeAngaben({ cookie: cookieVon("starter") });
  assert.equal(antwort.status, HTTP_OK, antwort.text);
  assert.deepEqual(alsJson(antwort), {
    name: "Erika Beispiel",
    vertrag: "Hermes Starter",
    email: KUNDEN.starter.email,
  });
});

test("GET /api/widerruf/angaben nennt den Tarif Pro als „Hermes Pro“ und einen fehlenden Namen als leeren Text", async () => {
  const antwort = await holeAngaben({ cookie: cookieVon("pro") });
  assert.equal(antwort.status, HTTP_OK, antwort.text);
  assert.deepEqual(alsJson(antwort), { name: "", vertrag: "Hermes Pro", email: KUNDEN.pro.email });
});

test("GET /api/widerruf/angaben nennt bei einem Kunden ohne Tarif den Vertrag „Hermes“", async () => {
  const antwort = await holeAngaben({ cookie: cookieVon("ohneTarif") });
  assert.equal(antwort.status, HTTP_OK, antwort.text);
  assert.deepEqual(alsJson(antwort), {
    name: "Max Muster",
    vertrag: "Hermes",
    email: KUNDEN.ohneTarif.email,
  });
});

test("GET /api/widerruf/angaben gibt auch einem gesperrten Kunden (etwa nach offener Zahlung) seine Angaben", async () => {
  const antwort = await holeAngaben({ cookie: cookieVon("gesperrt") });
  assert.equal(antwort.status, HTTP_OK, antwort.text);
  assert.deepEqual(alsJson(antwort), {
    name: "Gesa Gesperrt",
    vertrag: "Hermes Starter",
    email: KUNDEN.gesperrt.email,
  });
});

test("GET /api/widerruf/angaben ohne oder mit gefälschter Sitzung ergibt 401 und keine Kundendaten", async () => {
  const gefaelscht = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzungVon("starter"), "ein-anderes-geheimnis-das-niemand-kennt"))}`;
  for (const [fall, cookie] of [
    ["ohne Sitzung", undefined],
    ["gefälschte Sitzung", gefaelscht],
  ]) {
    const antwort = await holeAngaben({ cookie, origin: WEBSITES[0] });
    assert.equal(antwort.status, HTTP_UNAUTHORIZED, `${fall}: ${antwort.text}`);
    assert.deepEqual(alsJson(antwort), { error: "unauthorized" }, fall);
    for (const kunde of Object.values(KUNDEN)) {
      assert.ok(!antwort.text.includes(kunde.email), `${fall}: die Antwort verrät ${kunde.email}`);
    }
  }
});

test("GET /api/widerruf/angaben erlaubt nur der eigenen Website das Lesen mit Cookies, nicht dem Labor und keiner fremden Seite", async () => {
  for (const website of WEBSITES) {
    const antwort = await holeAngaben({ cookie: cookieVon("starter"), origin: website });
    assert.equal(antwort.status, HTTP_OK, `${website}: ${antwort.text}`);
    assert.equal(antwort.kopf(FREIGABE), website, `${website} darf die Antwort lesen`);
    assert.equal(antwort.kopf(MIT_COOKIES), "true", `${website} darf mit Cookies lesen`);
    assert.match(antwort.kopf("vary") ?? "", /\borigin\b/i, `${website}: Vary nennt Origin`);
  }

  const labor = await holeAngaben({ cookie: cookieVon("starter"), origin: LABOR });
  assert.equal(labor.kopf(MIT_COOKIES), null, "das Labor bekommt keine Freigabe mit Cookies");
  assert.match(labor.kopf("vary") ?? "", /\borigin\b/i, "Labor: Vary nennt Origin");

  const fremd = await holeAngaben({ cookie: cookieVon("starter"), origin: FREMDE_SEITE });
  assert.equal(fremd.kopf(FREIGABE), null, "eine fremde Seite darf die Kundendaten nicht lesen");
  assert.equal(
    fremd.kopf(MIT_COOKIES),
    null,
    "eine fremde Seite bekommt keine Freigabe mit Cookies",
  );
  assert.match(fremd.kopf("vary") ?? "", /\borigin\b/i, "fremde Seite: Vary nennt Origin");
});

test("Die POST-Routen des Widerrufs geben der Website weiterhin keine Freigabe mit Cookies", async () => {
  for (const website of WEBSITES) {
    const widerruf = await widerrufeAlsFormular(
      hermes.srv,
      angaben({ email: "freigabe@angaben.example" }),
      { origin: website },
    );
    assert.equal(widerruf.status, HTTP_OK, `Testaufbau: der Widerruf von ${website} geht ein`);
    assert.equal(
      widerruf.kopf(FREIGABE),
      website,
      `POST /api/widerruf: ${website} darf die Antwort weiterhin lesen`,
    );
    assert.equal(
      widerruf.kopf(MIT_COOKIES),
      null,
      `POST /api/widerruf: ${website} bekommt kein Allow-Credentials`,
    );
  }
  const ruecknahme = await abrufMitFrist(`${hermes.srv.localUrl}/api/widerruf/rueckgaengig`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": neuerAnschluss(),
      origin: WEBSITES[0],
    },
    body: "schluessel=",
  });
  await ruecknahme.text();
  assert.equal(
    ruecknahme.headers.get(MIT_COOKIES),
    null,
    "POST /api/widerruf/rueckgaengig bekommt kein Allow-Credentials",
  );
});

test("Abrufe der Angaben verbrauchen keinen der 10 Versuche je 15 Minuten: nach 10 Abrufen geht ein Widerruf vom selben Anschluss noch durch", async () => {
  const von = neuerAnschluss();
  for (let abruf = 1; abruf <= VERSUCHE_JE_ANSCHLUSS; abruf += 1) {
    const antwort = await holeAngaben({ cookie: cookieVon("ohneTarif"), von });
    assert.equal(antwort.status, HTTP_OK, `Abruf ${abruf}: ${antwort.text}`);
  }
  const widerruf = await widerrufe(hermes.srv, angaben({ email: KUNDEN.ohneTarif.email }), { von });
  assert.equal(
    widerruf.status,
    HTTP_OK,
    `der Widerruf nach 10 Abrufen wird angenommen: ${JSON.stringify(widerruf.koerper)}`,
  );
});
