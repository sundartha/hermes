import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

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
  ANBIETER,
  antwortVon,
  beschreibeBefunde,
  findeOperation,
  ladeFassung,
  ladeFassungen,
  OAUTH_STANDARDS,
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
const ANTHROPIC_TEST = new URL("./ersatz-anthropic.test.js", import.meta.url);
const ERZEUGER = fileURLToPath(new URL("./anbieter-beschreibungen/erzeugen.mjs", import.meta.url));
const WEGGELASSEN = new Set(["description", "example", "examples", "default", "title", "summary"]);
const NAMENS_KARTEN = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "schemas",
  "responses",
  "headers",
  "content",
  "paths",
  "webhooks",
  "parameters",
  "requestBodies",
  "securitySchemes",
  "callbacks",
  "links",
  "encoding",
]);
const WOERTLICH = new Set(["enum", "const", "required", "mapping"]);
const PLATZHALTER = /\{[^/{}]+\}/g;
const RUECKRUF = "http://127.0.0.1:9/rueckruf";
const CLIENT_ID = "client_ersatz_beschreibung";
const BREVO_KOPF = Object.freeze({ "api-key": ERSATZ_ZUGANG_TESTWERT, "content-type": "application/json" });
const KUNDEN_MAIL = "kundin.beschreibung@last.invalid";
const ZUSTAND = "zustand-beschreibung";
const ERFUNDENER_WEG = Object.freeze({
  dienst: "telnyx",
  methode: "GET",
  vorlage: "/v2/calls/{call_control_id}/erfunden",
});
const ERFUNDENER_DIENST = Object.freeze({
  dienst: "erfunden",
  methode: "GET",
  vorlage: "/erfunden",
});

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

const laufeAus = promisify(execFile);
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

function weggelasseneSchluessel(wert, teile = [], alsKarte = false) {
  if (Array.isArray(wert))
    return wert.flatMap((eintrag, stelle) => weggelasseneSchluessel(eintrag, [...teile, stelle]));
  if (wert === null || typeof wert !== "object") return [];
  return Object.entries(wert).flatMap(([schluessel, inhalt]) => {
    if (alsKarte) return weggelasseneSchluessel(inhalt, [...teile, schluessel]);
    if (WEGGELASSEN.has(schluessel) || schluessel.startsWith("x-"))
      return [[...teile, schluessel].join("/")];
    if (WOERTLICH.has(schluessel)) return [];
    return weggelasseneSchluessel(inhalt, [...teile, schluessel], NAMENS_KARTEN.has(schluessel));
  });
}

function felderOhneTypOderAbschnitt(wert, teile = []) {
  if (wert === null || typeof wert !== "object") return [];
  const eigene = Object.entries(wert.properties ?? {})
    .filter(([, feld]) => !feld.type || !feld.abschnitt)
    .map(([name]) => [...teile, "properties", name].join("/"));
  const pflichtOhneFeld =
    wert.properties && Array.isArray(wert.required)
      ? wert.required
          .filter((name) => !(name in wert.properties))
          .map((name) => `${teile.join("/")} required ${name}`)
      : [];
  const tiefer = Object.entries(wert)
    .filter(([schluessel]) => schluessel !== "if")
    .flatMap(([schluessel, inhalt]) => felderOhneTypOderAbschnitt(inhalt, [...teile, schluessel]));
  return [...eigene, ...pflichtOhneFeld, ...tiefer];
}

const BEISPIEL_ORIGINAL = Object.freeze({
  openapi: "3.1.0",
  info: { title: "Beispiel", version: "9.9.9" },
  servers: [{ url: "https://api.beispiel.invalid/basis/" }],
  paths: {
    "/search": {
      post: {
        summary: "Suche",
        requestBody: { content: { "application/json": { schema: { type: "object" } } } },
        responses: {
          200: {
            description: "OK",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Antwort" } } },
          },
          default: {
            description: "Fehler",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Fehler" } } },
          },
        },
      },
    },
    "/nicht-benutzt": {
      get: {
        responses: {
          200: {
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/NichtBenutzt" } },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Antwort: {
        type: "object",
        title: "Antwort",
        "x-intern": true,
        required: ["description"],
        properties: {
          description: { type: "string", description: "Feld heißt description", example: "x" },
          art: { type: "string", enum: ["a", "b"], default: "a" },
        },
      },
      Fehler: { type: "object", properties: { code: { type: "integer" } } },
      NichtBenutzt: { type: "object" },
    },
  },
});

async function erzeugeZweimal(t) {
  const ordner = await mkdtemp(join(tmpdir(), "anbieter-beschreibung-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const original = join(ordner, "original.json");
  const roh = JSON.stringify(BEISPIEL_ORIGINAL);
  await writeFile(original, roh);
  const ziele = [join(ordner, "eins.json"), join(ordner, "zwei.json")];
  for (const ziel of ziele)
    await laufeAus(process.execPath, [
      ERZEUGER,
      "exa",
      original,
      "https://quelle.beispiel.invalid/spec.json",
      "2026-01-02",
      ziel,
    ]);
  const [eins, zwei] = await Promise.all(ziele.map((ziel) => readFile(ziel)));
  return { eins, zwei, sha256: createHash("sha256").update(roh).digest("hex") };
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
    const anthropicTest = await readFile(ANTHROPIC_TEST, "utf8");
    assert.match(
      anthropicTest,
      /from "@anthropic-ai\/sdk"/,
      "anthropic wird über die offizielle Bibliothek @anthropic-ai/sdk geprüft",
    );
  },
);

test(
  "ERSATZ-BESCHREIBUNG-3: für jeden Dienst aus GET /ersatz/pfade liegt eine feste Fassung mit Herkunft vor, erzeugt ohne Uhr und ohne Netz",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const dienste = [...new Set((await holePfade(ersatz)).map((eintrag) => eintrag.dienst))].filter(
      (dienst) => !UEBER_BIBLIOTHEK.has(dienst) && dienst !== HILFSDIENST,
    );
    assert.deepEqual(
      dienste.filter((dienst) => !ANBIETER.includes(dienst)),
      [],
      "jeder Dienst ausser anthropic hat eine feste Fassung",
    );
    for (const name of ANBIETER) {
      const fassung = ladeFassung(name);
      assert.ok(
        typeof fassung.quelle === "string" && fassung.quelle.length > 0,
        `${name}.json nennt die quelle`,
      );
      assert.match(
        fassung.abgerufen ?? "",
        /^\d{4}-\d{2}-\d{2}$/,
        `${name}.json nennt das Abrufdatum`,
      );
      assert.match(
        fassung.sha256 ?? "",
        /^[0-9a-f]{64}$/,
        `${name}.json nennt sha256 der Originaldatei`,
      );
      assert.equal(typeof fassung.basisPfad, "string", `${name}.json nennt den basisPfad`);
      assert.deepEqual(
        weggelasseneSchluessel(fassung),
        [],
        `${name}.json enthält keine description, example(s), default, title, summary oder x-*`,
      );
    }
    const standards = ladeFassung(OAUTH_STANDARDS);
    assert.deepEqual(
      felderOhneTypOderAbschnitt(standards),
      [],
      "jedes Feld in oauth-standards.json hat Typ und Abschnitt, jedes Pflichtfeld steht unter properties",
    );
    const { eins, zwei, sha256 } = await erzeugeZweimal(t);
    assert.ok(eins.equals(zwei), "zweimal erzeugt mit denselben Argumenten ergibt dieselben Bytes");
    const beispiel = JSON.parse(eins);
    assert.deepEqual(
      {
        quelle: beispiel.quelle,
        abgerufen: beispiel.abgerufen,
        sha256: beispiel.sha256,
        basisPfad: beispiel.basisPfad,
      },
      {
        quelle: "https://quelle.beispiel.invalid/spec.json",
        abgerufen: "2026-01-02",
        sha256,
        basisPfad: "/basis",
      },
      "quelle und abgerufen kommen aus den Argumenten, sha256 aus der Originaldatei, basisPfad aus servers[0].url",
    );
    const { paths: pfade, components: bestandteile } = beispiel;
    assert.deepEqual(Object.keys(pfade), ["/search"], "nur die Operationen der Ersatz-Wege");
    assert.deepEqual(
      Object.keys(bestandteile.schemas).sort(),
      ["Antwort", "Fehler"],
      "die transitive Hülle der $ref, nichts sonst",
    );
    const { responses: antworten } = pfade["/search"].post;
    assert.ok(antworten.default, "die Antwort default bleibt erhalten");
    assert.deepEqual(
      bestandteile.schemas.Antwort,
      {
        type: "object",
        required: ["description"],
        properties: { description: { type: "string" }, art: { type: "string", enum: ["a", "b"] } },
      },
      "weggelassen sind nur die Schlüsselwörter, ein Feld namens description bleibt",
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

const ohneFeld = (eintrag, name) =>
  Object.fromEntries(Object.entries(eintrag).filter(([schluessel]) => schluessel !== name));
const mitErstemEintrag = (wert, liste, aendere) => ({
  ...wert,
  [liste]: [aendere(wert[liste][0]), ...wert[liste].slice(1)],
});

const ECHTE_ANTWORTEN = Object.freeze({
  exa: {
    anbieter: "exa",
    liste: "results",
    methode: "POST",
    vorlage: "/search",
    hole: AUFRUFE["POST /search"],
  },
  telnyx: {
    anbieter: "telnyx",
    liste: "data",
    methode: "GET",
    vorlage: "/v2/available_phone_numbers",
    hole: (ersatz) =>
      ersatz.hole("/v2/available_phone_numbers?filter[country_code]=DE", { headers: ZUGANGS_KOPF }),
  },
});

const ROTPROBEN = Object.freeze([
  ["entferntes Pflichtfeld", "exa", (eintrag) => ohneFeld(eintrag, "url"), "/results/0/url"],
  ["falscher Typ", "exa", (eintrag) => ({ ...eintrag, title: 49 }), "/results/0/title"],
  [
    "Wert ausserhalb der Aufzählung",
    "telnyx",
    (eintrag) => ({ ...eintrag, record_type: "erfunden" }),
    "/data/0/record_type",
  ],
  [
    "erfundenes Feld",
    "exa",
    (eintrag) => ({ ...eintrag, erfunden_feld: "x" }),
    "/results/0/erfunden_feld",
  ],
]);

async function echteAntworten(ersatz) {
  const ergebnis = {};
  for (const [name, { anbieter, methode, vorlage, hole }] of Object.entries(ECHTE_ANTWORTEN)) {
    const antwort = await antwortVon(await hole(ersatz));
    const ziel = { fassung: ladeFassung(anbieter), methode, vorlage };
    assert.deepEqual(
      pruefeAntwort({ ...ziel, ...antwort }),
      [],
      `die echte Antwort von ${methode} ${vorlage} ist ohne Befund, bevor sie verfälscht wird`,
    );
    ergebnis[name] = { ziel, antwort };
  }
  return ergebnis;
}

test(
  "ERSATZ-BESCHREIBUNG-6: Rotprobe, jede absichtlich falsche Antwort und jeder erfundene Weg ergibt einen Befund mit Zeiger oder Weg",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const liste = await holePfade(ersatz);
    const discovery = await holeDiscovery(ersatz);
    const fassungen = fassungenFuer(discovery);
    const wegBefunde = pruefeAbdeckung([...liste, ERFUNDENER_WEG, ERFUNDENER_DIENST], {
      fassungen,
      ueberBibliothek: UEBER_BIBLIOTHEK,
    });
    assert.ok(
      wegBefunde.some((befund) => befund.startsWith("telnyx GET /v2/calls/{call_control_id}/erfunden")),
      `ein erfundener Weg ergibt einen Befund mit Dienst, Methode und Pfad:\n${beschreibeBefunde(wegBefunde)}`,
    );
    assert.ok(
      wegBefunde.some((befund) => befund.startsWith("erfunden:")),
      `ein Dienst ohne Fassung ergibt einen Befund mit seinem Namen:\n${beschreibeBefunde(wegBefunde)}`,
    );
    const echt = await echteAntworten(ersatz);
    for (const [art, quelle, verfaelsche, zeiger] of ROTPROBEN) {
      const { ziel, antwort } = echt[quelle];
      const wert = mitErstemEintrag(
        JSON.parse(antwort.text),
        ECHTE_ANTWORTEN[quelle].liste,
        verfaelsche,
      );
      const befunde = pruefeAntwort({ ...ziel, ...antwort, text: JSON.stringify(wert) });
      assert.ok(
        befunde.some((befund) => befund.zeiger === zeiger),
        `${art} ergibt einen Befund mit ${zeiger}:\n${beschreibeBefunde(befunde)}`,
      );
    }
    const token = await antwortVon(await ausstellerToken(ersatz, discovery));
    const oauth = {
      fassung: fassungen.workos[1],
      methode: "POST",
      vorlage: new URL(discovery.token_endpoint).pathname,
    };
    const ohneTokenTyp = ohneFeld(JSON.parse(token.text), "token_type");
    const tokenBefunde = pruefeAntwort({ ...oauth, ...token, text: JSON.stringify(ohneTokenTyp) });
    assert.ok(
      tokenBefunde.some((befund) => befund.zeiger === "/token_type"),
      `POST /oauth/token ohne token_type ergibt einen Befund mit /token_type:\n${beschreibeBefunde(tokenBefunde)}`,
    );
  },
);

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
