import assert from "node:assert/strict";
import { after, test } from "node:test";

import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { angaben, neuerAnschluss, starteHermesAmNachbau, widerrufe } from "./widerruf-hilfen.js";

const ANGABEN_PFAD = "/api/widerruf/angaben";
const HTTP_OK = 200;
const VERSUCHE_JE_ANSCHLUSS = 10;
const WEBSITE = "https://sundartha.com";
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
  ohneName: {
    mandant: "t_angaben_ohne_name",
    status: "active",
    name: null,
    tarif: "business",
    email: "ohne-name@angaben.example",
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

const { srv } = await starteHermesAmNachbau({ after }, BESTAND);

async function holeAngaben({ cookie, origin, von = neuerAnschluss() } = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${ANGABEN_PFAD}`, {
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

test("GET /api/widerruf/angaben gibt einem Kunden ohne hinterlegten Namen einen leeren Namen", async () => {
  const antwort = await holeAngaben({ cookie: cookieVon("ohneName") });
  assert.equal(antwort.status, HTTP_OK, antwort.text);
  assert.deepEqual(alsJson(antwort), { name: "", vertrag: "Hermes Pro", email: KUNDEN.ohneName.email });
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

test("GET /api/widerruf/angaben: unsere Website darf die Kundenangaben mit Cookies lesen", async () => {
  const antwort = await holeAngaben({ cookie: cookieVon("starter"), origin: WEBSITE });
  assert.equal(antwort.status, HTTP_OK, antwort.text);
  assert.deepEqual([antwort.kopf(FREIGABE), antwort.kopf(MIT_COOKIES)], [WEBSITE, "true"]);
  assert.match(antwort.kopf("vary") ?? "", /\borigin\b/i, "sonst liefert ein Zwischenspeicher die Freigabe für eine andere Seite aus");
});

for (const { fall, seite } of [
  { fall: "unsere Staging-Seite", seite: LABOR },
  { fall: "eine fremde Seite", seite: FREMDE_SEITE },
]) {
  test(`GET /api/widerruf/angaben: ${fall} darf die Kundenangaben nicht lesen`, async () => {
    const antwort = await holeAngaben({ cookie: cookieVon("starter"), origin: seite });
    assert.deepEqual([antwort.kopf(FREIGABE), antwort.kopf(MIT_COOKIES)], [null, null]);
    assert.match(antwort.kopf("vary") ?? "", /\borigin\b/i, "sonst bekommt unsere Website aus einem Zwischenspeicher die Antwort ohne Freigabe");
  });
}

test("Abrufe der Angaben verbrauchen keinen der 10 Versuche je 15 Minuten: nach 10 Abrufen geht ein Widerruf vom selben Anschluss noch durch", async () => {
  const von = neuerAnschluss();
  for (let abruf = 1; abruf <= VERSUCHE_JE_ANSCHLUSS; abruf += 1) {
    const antwort = await holeAngaben({ cookie: cookieVon("starter"), von });
    assert.equal(antwort.status, HTTP_OK, `Abruf ${abruf}: ${antwort.text}`);
  }
  const widerruf = await widerrufe(srv, angaben({ email: KUNDEN.starter.email }), { von });
  assert.equal(
    widerruf.status,
    HTTP_OK,
    `der Widerruf nach 10 Abrufen wird angenommen: ${JSON.stringify(widerruf.koerper)}`,
  );
});
