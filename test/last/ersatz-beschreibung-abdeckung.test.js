import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  ERSATZ_ZUGANG_TESTWERT,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  antwortVon,
  beschreibeBefunde,
  findeOperation,
  ladeFassung,
  ladeFassungen,
  oauthFassung,
  pruefeAbdeckung,
  pruefeAntwort,
  TELNYX_PORTAL,
} from "./anbieter-pruefung.js";
import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";
import { bezahleUeberStripe } from "./kundenweg-gegen-ersatz.js";

const ZEITGRENZE_MS = 120_000;
const HERMES_ZEITGRENZE_MS = 180_000;
const HTTP_WEITERLEITUNG = 302;
const HTTP_NICHT_ERREICHBAR = 502;
const SITZUNGS_COOKIE = "__Host-session";
const NICHT_DURCHGELEITET = new Set(["host", "content-length", "connection", "transfer-encoding"]);
const HTTP_OK = 200;
const HTTP_NICHT_UMGESETZT = 501;
const PKCE_BYTES = 32;
const PFADE_PFAD = "/ersatz/pfade";
const DISCOVERY_PFAD = "/.well-known/openid-configuration";
const DIENSTE = Object.freeze(["telnyx", "elevenlabs", "anthropic", "workos", "stripe", "exa", "brevo"]);
const HILFSDIENST = "ersatz";
const EIGENE_WEGE = Object.freeze(["GET /status", "GET /ersatz/pfade", "POST /ersatz/kasse-bezahlen", "POST /ersatz/stripe-bestand", "POST /ersatz/stripe-monatswechsel", "POST /ersatz/stripe-zahlung-abschliessen", "POST /ersatz/einstellungen"]);
const METHODEN = Object.freeze(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const UEBER_BIBLIOTHEK = new Set(["anthropic"]);
const PLATZHALTER = /\{[^/{}]+\}/g;
const RUECKRUF = "http://127.0.0.1:9/rueckruf";
const CLIENT_ID = "client_ersatz_beschreibung";
const BREVO_KOPF = Object.freeze({ "api-key": ERSATZ_ZUGANG_TESTWERT, "content-type": "application/json" });
const KUNDEN_MAIL = "kundin.beschreibung@last.invalid";
const ZUSTAND = "zustand-beschreibung";
const FEHLGRIFFE = Object.freeze([
  ["GET", "/v2/calls"],
  ["GET", "/v2/gibt-es-nicht"],
  ["PUT", "/v1/customers"],
  ["POST", "/v1/convai/agents/probe"],
  ["POST", "/v2/calls/probe/zwei/actions/hangup"],
  ["POST", "/status"],
  ["DELETE", "/status"],
  ["POST", "/ersatz/pfade"],
]);

const ohneHilfswege = (eintrag) =>
  eintrag.vorlage !== "/status" && !eintrag.vorlage.startsWith("/ersatz/");
const konkret = (vorlage) => vorlage.replaceAll(PLATZHALTER, "probe");
const schluesselVon = ({ methode, vorlage }) => `${methode} ${vorlage}`;

async function holePfade(ersatz) {
  const antwort = await ersatz.hole(PFADE_PFAD);
  const text = await antwort.text();
  assert.equal(
    antwort.status,
    HTTP_OK,
    `GET ${PFADE_PFAD} soll 200 mit der Liste der Wege antworten, war ${antwort.status}: ${text.slice(0, 200)}`,
  );
  assert.match(
    antwort.headers.get("content-type") ?? "",
    /^application\/json/,
    `GET ${PFADE_PFAD} antwortet mit content-type application/json`,
  );
  const liste = JSON.parse(text);
  assert.ok(
    Array.isArray(liste) && liste.length > 0,
    `GET ${PFADE_PFAD} liefert eine nicht leere Liste, war ${text.slice(0, 200)}`,
  );
  return liste;
}

async function holeDiscovery(ersatz) {
  const antwort = await ersatz.hole(DISCOVERY_PFAD);
  assert.equal(antwort.status, HTTP_OK, `GET ${DISCOVERY_PFAD} antwortet 200`);
  return antwort.json();
}

function fassungenFuer(discovery) {
  const fassungen = ladeFassungen();
  return {
    telnyx: [fassungen.telnyx, ladeFassung(TELNYX_PORTAL)],
    elevenlabs: [fassungen.elevenlabs],
    stripe: [fassungen.stripe],
    exa: [fassungen.exa],
    brevo: [fassungen.brevo],
    workos: [fassungen.workos, oauthFassung(discovery)],
  };
}

function neuesPkce() {
  const pruefwert = randomBytes(PKCE_BYTES).toString("base64url");
  return { pruefwert, herausforderung: createHash("sha256").update(pruefwert).digest("base64url") };
}

function anmeldeAbfrage(pkce, weitere = {}) {
  return new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: RUECKRUF,
    code_challenge: pkce.herausforderung,
    code_challenge_method: "S256",
    state: ZUSTAND,
    login_hint: KUNDEN_MAIL,
    ...weitere,
  });
}

async function codeAus(ersatz, { pfad, pkce, weitere }) {
  const antwort = await ersatz.hole(`${pfad}?${anmeldeAbfrage(pkce, weitere)}`, {
    redirect: "manual",
  });
  await antwort.arrayBuffer();
  const ort = antwort.headers.get("location");
  assert.ok(ort, `GET ${pfad} leitet mit location weiter, war ${antwort.status}`);
  return new URL(ort).searchParams.get("code");
}

async function workosAnmeldung(ersatz) {
  const pkce = neuesPkce();
  const code = await codeAus(ersatz, {
    pfad: "/user_management/authorize",
    pkce,
    weitere: { provider: "authkit" },
  });
  return ersatz.hole("/user_management/authenticate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      code_verifier: pkce.pruefwert,
      client_id: CLIENT_ID,
    }),
  });
}

async function ausstellerToken(ersatz, discovery) {
  const pkce = neuesPkce();
  const code = await codeAus(ersatz, {
    pfad: new URL(discovery.authorization_endpoint).pathname,
    pkce,
    weitere: { scope: "openid email offline_access" },
  });
  return ersatz.hole(new URL(discovery.token_endpoint).pathname, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: pkce.pruefwert,
      client_id: CLIENT_ID,
      redirect_uri: RUECKRUF,
    }).toString(),
  });
}

let angelegteNutzer = 0;

function legeNutzerAn(ersatz) {
  angelegteNutzer += 1;
  return ersatz.hole("/user_management/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: `nutzer-${angelegteNutzer}@last.invalid`,
      first_name: "Max",
      last_name: "Muster",
      external_id: `cus_beschreibung_${angelegteNutzer}`,
    }),
  });
}

const AUFRUFE = Object.freeze({
  "POST /search": (ersatz) =>
    ersatz.hole("/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "exa-schluessel-beliebig" },
      body: JSON.stringify({
        query: "Öffnungszeiten Bürgeramt Mitte",
        type: "auto",
        numResults: 2,
        contents: { highlights: true },
      }),
    }),
  "POST /v3/smtp/email": (ersatz) =>
    ersatz.hole("/v3/smtp/email", {
      method: "POST",
      headers: BREVO_KOPF,
      body: JSON.stringify({
        sender: { email: "absender@last.invalid" },
        to: [{ email: KUNDEN_MAIL }],
        subject: "Willkommen",
        textContent: "Ihr Konto ist angelegt.",
      }),
    }),
  "GET /v3/account": (ersatz) => ersatz.hole("/v3/account", { headers: BREVO_KOPF }),
  "GET /user_management/authorize": (ersatz) =>
    ersatz.hole(
      `/user_management/authorize?${anmeldeAbfrage(neuesPkce(), { provider: "authkit" })}`,
      { redirect: "manual" },
    ),
  "POST /user_management/authenticate": (ersatz) => workosAnmeldung(ersatz),
  "GET /user_management/sessions/logout": (ersatz) =>
    ersatz.hole("/user_management/sessions/logout?session_id=session_beschreibung", {
      redirect: "manual",
    }),
  "GET /user_management/users/{id}": async (ersatz) => {
    const { user } = await (await workosAnmeldung(ersatz)).json();
    return ersatz.hole(`/user_management/users/${encodeURIComponent(user.id)}`);
  },
  "POST /user_management/users": (ersatz) => legeNutzerAn(ersatz),
  "GET /user_management/users": async (ersatz) => {
    const { email } = await (await legeNutzerAn(ersatz)).json();
    return ersatz.hole(`/user_management/users?${new URLSearchParams({ email })}`);
  },
  "GET /user_management/users/external_id/{external_id}": async (ersatz) => {
    const { external_id: kennung } = await (await legeNutzerAn(ersatz)).json();
    return ersatz.hole(`/user_management/users/external_id/${encodeURIComponent(kennung)}`);
  },
  "PUT /user_management/users/{id}": async (ersatz) => {
    const { id, email } = await (await legeNutzerAn(ersatz)).json();
    return ersatz.hole(`/user_management/users/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `neu-${email}`, email_verified: false }),
    });
  },
  "GET /.well-known/openid-configuration": (ersatz) =>
    ersatz.hole("/.well-known/openid-configuration"),
  "GET /.well-known/oauth-authorization-server": (ersatz) =>
    ersatz.hole("/.well-known/oauth-authorization-server"),
  "GET /jwks": (ersatz) => ersatz.hole("/jwks"),
  "GET /oauth/authorize": (ersatz) =>
    ersatz.hole(
      `/oauth/authorize?${anmeldeAbfrage(neuesPkce(), { scope: "openid email offline_access" })}`,
      { redirect: "manual" },
    ),
  "POST /oauth/token": (ersatz, { discovery }) => ausstellerToken(ersatz, discovery),
});

async function pruefeAntwortenDesDiensts(ersatz, dienst) {
  const eintraege = (await holePfade(ersatz)).filter(
    (eintrag) => eintrag.dienst === dienst && ohneHilfswege(eintrag),
  );
  assert.ok(eintraege.length > 0, `GET ${PFADE_PFAD} nennt Wege des Diensts ${dienst}`);
  const discovery = await holeDiscovery(ersatz);
  const kandidaten = fassungenFuer(discovery)[dienst];
  const befunde = Object.keys(AUFRUFE)
    .filter((schluessel) => {
      const [methode, vorlage] = schluessel.split(" ");
      return findeOperation(kandidaten[0], methode, vorlage) && !eintraege.some((eintrag) => schluesselVon(eintrag) === schluessel);
    })
    .map((schluessel) => `${dienst} ${schluessel}: Weg fehlt in GET ${PFADE_PFAD} des Ersatz`);
  for (const eintrag of eintraege) {
    const aufruf = AUFRUFE[schluesselVon(eintrag)];
    if (!aufruf) {
      befunde.push(`${dienst} ${schluesselVon(eintrag)}: keine Antwortprüfung`);
      continue;
    }
    const fassung =
      kandidaten.find((kandidat) => findeOperation(kandidat, eintrag.methode, eintrag.vorlage)) ??
      kandidaten[0];
    befunde.push(
      ...pruefeAntwort({
        fassung,
        methode: eintrag.methode,
        vorlage: eintrag.vorlage,
        ...(await antwortVon(await aufruf(ersatz, { discovery }))),
      }),
    );
  }
  return befunde;
}

test(
  "ERSATZ-BESCHREIBUNG-1: GET /ersatz/pfade nennt je Weg dienst, methode und vorlage, und die Weiche nimmt genau diese Wege an",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const liste = await holePfade(ersatz);
    for (const eintrag of liste) {
      assert.ok(
        DIENSTE.includes(eintrag.dienst) || eintrag.dienst === HILFSDIENST,
        `dienst ist einer von ${[...DIENSTE, HILFSDIENST].join(", ")}: ${JSON.stringify(eintrag)}`,
      );
      assert.ok(
        eintrag.dienst !== HILFSDIENST || !ohneHilfswege(eintrag),
        `unter dienst ${HILFSDIENST} stehen nur /status und /ersatz/*: ${JSON.stringify(eintrag)}`,
      );
      assert.ok(
        METHODEN.includes(eintrag.methode),
        `methode ist eine HTTP-Methode: ${JSON.stringify(eintrag)}`,
      );
      assert.match(eintrag.vorlage, /^\/\S*$/, `vorlage ist ein Pfad: ${JSON.stringify(eintrag)}`);
    }
    assert.deepEqual(
      [...new Set(liste.map((eintrag) => eintrag.dienst))]
        .filter((dienst) => dienst !== HILFSDIENST)
        .sort(),
      [...DIENSTE].sort(),
      "jeder Dienst des Ersatzes steht mit mindestens einem Weg in der Liste",
    );
    const schluessel = liste.map(schluesselVon);
    assert.deepEqual(
      EIGENE_WEGE.filter((weg) => !schluessel.includes(weg)),
      [],
      "auch die eigenen Wege des Ersatzes stehen in der Liste, die Weiche hat keinen Weg ausserhalb",
    );
    for (const eintrag of liste) {
      const antwort = await ersatz.hole(konkret(eintrag.vorlage), {
        method: eintrag.methode,
        redirect: "manual",
        ...(eintrag.methode === "GET"
          ? {}
          : { headers: { "content-type": "application/json" }, body: "{}" }),
      });
      await antwort.arrayBuffer();
    }
    for (const [methode, pfad] of FEHLGRIFFE) {
      const antwort = await ersatz.hole(pfad, {
        method: methode,
        ...(methode === "GET"
          ? {}
          : { headers: { "content-type": "application/json", ...ZUGANGS_KOPF }, body: "{}" }),
      });
      await antwort.arrayBuffer();
      assert.equal(
        antwort.status,
        HTTP_NICHT_UMGESETZT,
        `${methode} ${pfad} passt zu keinem Eintrag der Liste und antwortet 501`,
      );
    }
    const unbekannt = (await ersatz.status()).unbekanntePfade.map(
      ({ methode, pfad }) => `${methode} ${pfad}`,
    );
    const angenommen = liste
      .map((eintrag) => `${eintrag.methode} ${konkret(eintrag.vorlage)}`)
      .filter((weg) => unbekannt.includes(weg));
    assert.deepEqual(
      angenommen,
      [],
      "jeder Weg der Liste wird von der Weiche angenommen und zählt nicht unter unbekanntePfade",
    );
    assert.deepEqual(
      FEHLGRIFFE.map(([methode, pfad]) => `${methode} ${pfad}`).filter(
        (weg) => !unbekannt.includes(weg),
      ),
      [],
      "jeder Pfad ausserhalb der Liste steht unter unbekanntePfade",
    );
  },
);

test(
  "ERSATZ-BESCHREIBUNG-2: jeder Weg aus GET /ersatz/pfade hat eine Operation in der festen Fassung seines Anbieters oder der Standards",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const liste = await holePfade(ersatz);
    const discovery = await holeDiscovery(ersatz);
    const befunde = pruefeAbdeckung(liste, {
      fassungen: fassungenFuer(discovery),
      ueberBibliothek: UEBER_BIBLIOTHEK,
    });
    assert.deepEqual(
      befunde,
      [],
      `Wege ohne Gegenstück in einer Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
  },
);

test(
  "ERSATZ-BESCHREIBUNG-4: exa antwortet auf jedem Weg so, wie die Beschreibung von Exa es sagt, und liefert mindestens einen für Hermes lesbaren Treffer",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const befunde = await pruefeAntwortenDesDiensts(ersatz, "exa");
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
    const antwort = await AUFRUFE["POST /search"](ersatz);
    const { results } = await antwort.json();
    const lesbar = results.filter((eintrag) => eintrag.title && eintrag.highlights?.[0]);
    assert.ok(
      lesbar.length > 0,
      `Hermes liest title und highlights[0], kein Treffer hat beides: ${JSON.stringify(results)}`,
    );
  },
);

test(
  "ERSATZ-BESCHREIBUNG-5: workos und der OAuth-Aussteller antworten auf jedem Weg so, wie die Beschreibung von WorkOS und die Normen es sagen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const befunde = await pruefeAntwortenDesDiensts(ersatz, "workos");
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
  },
);

test(
  "ERSATZ-BESCHREIBUNG-8: brevo antwortet auf jedem Weg so, wie die Beschreibung von Brevo es sagt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const befunde = await pruefeAntwortenDesDiensts(ersatz, "brevo");
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
  },
);

const mitJsonKopf = (wert) => ({ status: HTTP_OK, kopf: new Headers({ "content-type": "application/json" }), text: JSON.stringify(wert) });
const EXA_SUCHE = Object.freeze({ fassung: ladeFassung("exa"), methode: "POST", vorlage: "/search" });
const NUMMERN_SUCHE = Object.freeze({ fassung: ladeFassung("telnyx"), methode: "GET", vorlage: "/v2/available_phone_numbers" });
const TOKEN_AUSSTELLEN = Object.freeze({
  fassung: oauthFassung({ token_endpoint: "https://aussteller.last.invalid/oauth/token" }),
  methode: "POST",
  vorlage: "/oauth/token",
});
const EXA_TREFFER = Object.freeze({ id: "https://buergeramt.last.invalid/", url: "https://buergeramt.last.invalid/", title: "Bürgeramt Mitte", highlights: ["Montag 8 bis 15 Uhr"] });

const VERFAELSCHTE_ANTWORTEN = Object.freeze([
  ["eine Exa-Antwort ohne das Pflichtfeld url", EXA_SUCHE, { results: [{ ...EXA_TREFFER, url: undefined }] }, "/results/0/url"],
  ["eine Exa-Antwort mit einer Zahl als title", EXA_SUCHE, { results: [{ ...EXA_TREFFER, title: 49 }] }, "/results/0/title"],
  ["eine Exa-Antwort mit einem erfundenen Feld", EXA_SUCHE, { results: [{ ...EXA_TREFFER, erfunden_feld: "x" }] }, "/results/0/erfunden_feld"],
  ["eine Telnyx-Antwort mit einem Wert ausserhalb der Aufzählung", NUMMERN_SUCHE, { data: [{ phone_number: "+4930555000321", record_type: "erfunden" }] }, "/data/0/record_type"],
  ["eine Token-Antwort ohne token_type", TOKEN_AUSSTELLEN, { access_token: "zugriff-beispiel", expires_in: 300 }, "/token_type"],
]);

const gemeldeteFelder = (ziel, wert) => pruefeAntwort({ ...ziel, ...mitJsonKopf(wert) }).map((befund) => befund.zeiger);

test("ERSATZ-BESCHREIBUNG-6: die Prüfung meldet nichts für eine Exa-Antwort, wie Exa sie beschreibt", () => {
  assert.deepEqual(gemeldeteFelder(EXA_SUCHE, { results: [EXA_TREFFER] }), []);
});

for (const [antwort, ziel, wert, feld] of VERFAELSCHTE_ANTWORTEN) {
  test(`ERSATZ-BESCHREIBUNG-6: die Prüfung nennt für ${antwort} das Feld ${feld}`, () => {
    const felder = gemeldeteFelder(ziel, wert);
    assert.ok(felder.includes(feld), `erwartet ${feld}, gemeldet: ${felder.join(", ") || "nichts"}`);
  });
}

const BEKANNT = Object.freeze({ fassungen: { telnyx: [ladeFassung("telnyx")] }, ueberBibliothek: UEBER_BIBLIOTHEK });
const WEGE = Object.freeze([
  ["einen Weg, den Telnyx beschreibt", { dienst: "telnyx", methode: "POST", vorlage: "/v2/calls" }, []],
  [
    "einen Weg, den Telnyx nicht beschreibt",
    { dienst: "telnyx", methode: "GET", vorlage: "/v2/calls/{call_control_id}/erfunden" },
    ["telnyx GET /v2/calls/{call_control_id}/erfunden: keine Operation in der Beschreibung"],
  ],
  [
    "einen Dienst ohne Beschreibung",
    { dienst: "erfunden", methode: "GET", vorlage: "/erfunden" },
    ["erfunden: keine feste Fassung und keine Prüfung über die offizielle Bibliothek"],
  ],
]);

for (const [weg, eintrag, befunde] of WEGE) {
  test(`ERSATZ-BESCHREIBUNG-6: die Prüfung meldet ${befunde.length === 0 ? "nichts für" : "mit Dienst und Weg"} ${weg}`, () => {
    assert.deepEqual(pruefeAbdeckung([eintrag], BEKANNT), befunde);
  });
}

async function starteStripeMitschnitt(t, ziel) {
  const anfragen = [];
  const server = await starteAttrappe((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", async () => {
      anfragen.push({
        methode: anfrage.method,
        pfad: anfrage.url.split("?")[0],
        version: anfrage.headers["stripe-version"] ?? null,
      });
      const kopf = Object.fromEntries(
        Object.entries(anfrage.headers).filter(([name]) => !NICHT_DURCHGELEITET.has(name)),
      );
      try {
        const weiter = await abrufMitFrist(`${ziel}${anfrage.url}`, {
          method: anfrage.method,
          headers: kopf,
          body: anfrage.method === "GET" ? undefined : Buffer.concat(teile),
        });
        antwort.writeHead(weiter.status, {
          "content-type": weiter.headers.get("content-type") ?? "text/plain",
        });
        antwort.end(Buffer.from(await weiter.arrayBuffer()));
      } catch {
        antwort.writeHead(HTTP_NICHT_ERREICHBAR);
        antwort.end();
      }
    });
  });
  t.after(() => server.close());
  return { url: server.url, anfragen: () => anfragen.map((eintrag) => ({ ...eintrag })) };
}

function hermesUmgebung({ ersatz, stripe }) {
  return {
    MULTI_TENANT: "true",
    SELF_SERVICE_ENABLED: "true",
    SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
    WORKOS_API_BASE: ersatz.url,
    DEV_LOGIN_ENABLED: "false",
    STRIPE_API_BASE: stripe.url,
    STRIPE_SECRET_KEY: ERSATZ_ZUGANG_TESTWERT,
    STRIPE_PUBLISHABLE_KEY: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    STRIPE_WEBHOOK_SECRET: ERSATZ_STRIPE_TESTGEHEIMNIS,
    ...PLAN_PRICE_BOOT_ENV,
    STRIPE_NUMBER_SETUP_PRICE_ID: "price_test_einrichtung_beschreibung",
    TELNYX_API_BASE: ersatz.url,
    TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  };
}

const cookiePaare = (antwort) =>
  antwort.headers.getSetCookie().map((eintrag) => eintrag.split(";")[0]);

async function meldeBeiHermesAn(hermes) {
  const start = await hermes("/auth/login");
  await start.arrayBuffer();
  assert.equal(
    start.status,
    HTTP_WEITERLEITUNG,
    "der Login-Eingang von Hermes leitet zum WorkOS-Ersatz weiter",
  );
  const zumErsatz = new URL(start.headers.get("location"));
  zumErsatz.searchParams.set("login_hint", KUNDEN_MAIL);
  const vomErsatz = await abrufMitFrist(zumErsatz, { redirect: "manual" });
  await vomErsatz.arrayBuffer();
  const zurueck = new URL(vomErsatz.headers.get("location"));
  const rueckruf = await hermes(`${zurueck.pathname}${zurueck.search}`, {
    headers: { cookie: cookiePaare(start).join("; ") },
  });
  await rueckruf.arrayBuffer();
  const sitzung = cookiePaare(rueckruf).find(
    (paar) => paar.startsWith(`${SITZUNGS_COOKIE}=`) && paar.length > SITZUNGS_COOKIE.length + 1,
  );
  assert.ok(sitzung, "nach der Rückleitung ist das Sitzungs-Cookie gesetzt");
  return sitzung;
}

const passtAufVorlage = (vorlage, pfad) =>
  new RegExp(
    `^${vorlage.replaceAll(/[.*+?^$()|[\]\\]/g, String.raw`\$&`).replaceAll(PLATZHALTER, "[^/]+")}$`,
  ).test(pfad);

test(
  "ERSATZ-BESCHREIBUNG-7: jede Anfrage, die Hermes an Stripe schickt, trifft einen Stripe-Weg aus GET /ersatz/pfade und trägt die Stripe-Version der festen Fassung",
  { timeout: HERMES_ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const stripeWege = (await holePfade(ersatz)).filter((eintrag) => eintrag.dienst === "stripe");
    const stripe = await starteStripeMitschnitt(t, ersatz.url);
    const srv = await starteHermesAufTestdatenbank({ env: hermesUmgebung({ ersatz, stripe }) });
    try {
      const hermes = (pfad, optionen = {}) =>
        abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });
      const sitzung = await meldeBeiHermesAn(hermes);
      await bezahleUeberStripe(hermes, ersatz, sitzung);
    } finally {
      await srv.stop();
    }
    const anfragen = stripe.anfragen();
    assert.ok(anfragen.length > 0, "Hermes hat beim Kauf Stripe angefragt");
    const ohneWeg = anfragen.filter(
      ({ methode, pfad }) =>
        !stripeWege.some(
          (eintrag) => eintrag.methode === methode && passtAufVorlage(eintrag.vorlage, pfad),
        ),
    );
    assert.deepEqual(
      ohneWeg,
      [],
      "jede Anfrage von Hermes an Stripe trifft einen Stripe-Weg aus GET /ersatz/pfade",
    );
    const version = ladeFassung("stripe").info.version;
    assert.deepEqual(
      anfragen.filter((anfrage) => anfrage.version !== version),
      [],
      `jede Anfrage von Hermes an Stripe trägt Stripe-Version ${version} wie die feste Fassung; sonst ist die Fassung neu zu erzeugen`,
    );
  },
);
