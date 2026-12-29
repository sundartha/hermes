import { createHash, randomBytes, randomUUID } from "node:crypto";

import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from "jose";

import {
  antworteJson,
  HOECHSTENS_KUNDEN,
  HTTP_ANGELEGT,
  HTTP_FEHLER,
  HTTP_NICHT_GEFUNDEN,
  HTTP_NICHT_VERARBEITBAR,
  HTTP_OK,
  HTTP_UNGUELTIG,
  HTTP_ZU_VIELE,
  jsonVon,
  musterVon,
  weg,
} from "./hilfe.mjs";

const HTTP_UMLEITUNG = 302;
const CODE_BYTES = 24;
const CODE_MINUTEN = 5;
const MS_JE_MINUTE = 60_000;
const CODE_GUELTIG_MS = CODE_MINUTEN * MS_JE_MINUTE;
const CODES_HOECHSTENS = 10_000;
const TOKEN_STUNDEN = 12;
const SEKUNDEN_JE_STUNDE = 3600;
const TOKEN_GUELTIG = `${TOKEN_STUNDEN}h`;
const WORKOS_TOKEN_GUELTIG = "1h";
const KENNUNG_VORSATZ = "user_";
const ERSATZ_DOMAIN = "ersatz.invalid";
const STANDARD_SCOPES = "openid email offline_access";
const ERSATZ_NAME = Object.freeze({ first_name: "Erika", last_name: "Lastkunde" });
const ERSATZ_ZEITPUNKT = "2026-01-01T00:00:00.000Z";
const nutzerVon = (id, email) => ({
  object: "user",
  id,
  email,
  email_verified: true,
  ...ERSATZ_NAME,
  profile_picture_url: null,
  external_id: null,
  last_sign_in_at: null,
  created_at: ERSATZ_ZEITPUNKT,
  updated_at: ERSATZ_ZEITPUNKT,
});

const AUTHORIZE_PFAD = "/user_management/authorize";
const AUTHENTICATE_PFAD = "/user_management/authenticate";
const LOGOUT_PFAD = "/user_management/sessions/logout";
const NUTZER_LISTE_PFAD = "/user_management/users";
const NUTZER_VORLAGE = "/user_management/users/{id}";
const NUTZER_MUSTER = musterVon(NUTZER_VORLAGE);
const NACH_KENNUNG_VORLAGE = "/user_management/users/external_id/{external_id}";
const NACH_KENNUNG_MUSTER = musterVon(NACH_KENNUNG_VORLAGE);
const LISTE_HOECHSTENS = 10;
const DISCOVERY_PFADE = Object.freeze(["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"]);
const JWKS_PFAD = "/jwks";
const OAUTH_AUTHORIZE_PFAD = "/oauth/authorize";
const OAUTH_TOKEN_PFAD = "/oauth/token";

export const nutzerKennung = (email) => `${KENNUNG_VORSATZ}${Buffer.from(email.trim().toLowerCase()).toString("base64url")}`;

function emailAusKennung(kennung) {
  if (!kennung.startsWith(KENNUNG_VORSATZ)) return null;
  const email = Buffer.from(kennung.slice(KENNUNG_VORSATZ.length), "base64url").toString("utf8");
  return email.includes("@") && nutzerKennung(email) === kennung ? email : null;
}

const kleinschrift = (email) => String(email ?? "").trim().toLowerCase();

const pkceGueltig = (herausforderung, pruefwert) =>
  !herausforderung || (typeof pruefwert === "string" && createHash("sha256").update(pruefwert).digest("base64url") === herausforderung);

function formularOderJson(roh, kopf) {
  if ((kopf["content-type"] ?? "").includes("application/json")) {
    try {
      const wert = JSON.parse(roh || "{}");
      return wert && typeof wert === "object" ? wert : {};
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(roh));
}

function erzeugeCodeSpeicher() {
  const codes = new Map();
  return {
    lege(daten) {
      const jetzt = Date.now();
      for (const [altCode, eintrag] of codes) {
        if (eintrag.ablauf > jetzt) break;
        codes.delete(altCode);
      }
      if (codes.size >= CODES_HOECHSTENS) return null;
      const code = randomBytes(CODE_BYTES).toString("base64url");
      codes.set(code, { ...daten, ablauf: jetzt + CODE_GUELTIG_MS });
      return code;
    },
    loese(code) {
      const eintrag = codes.get(code);
      codes.delete(code);
      return eintrag && eintrag.ablauf > Date.now() ? eintrag : null;
    },
  };
}

const nichtGefunden = (antwort) => antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { fehler: "Nutzer unbekannt" });
const lehneAb = (antwort, code, weiteres) => antworteJson(antwort, HTTP_UNGUELTIG, { code, message: code, ...weiteres });

function erzeugeNutzerBestand() {
  const nutzer = new Map();
  const mitEmail = (email) => [...nutzer.values()].find((einer) => einer.email === email);
  const mitKennung = (externalId) => [...nutzer.values()].find((einer) => einer.external_id === externalId);

  function lege(antwort, felder) {
    const email = kleinschrift(felder.email);
    if (!email) return antworteJson(antwort, HTTP_NICHT_VERARBEITBAR, { code: "invalid_request_parameters", message: "email fehlt" });
    if (mitEmail(email)) return lehneAb(antwort, "user_creation_error", { errors: [{ code: "email_not_available" }] });
    if (felder.external_id && mitKennung(felder.external_id)) return lehneAb(antwort, "external_id_already_used");
    if (nutzer.size >= HOECHSTENS_KUNDEN) return voll(antwort);
    const neu = {
      ...nutzerVon(`${KENNUNG_VORSATZ}${randomUUID().replaceAll("-", "")}`, email),
      email_verified: false,
      first_name: felder.first_name ?? null,
      last_name: felder.last_name ?? null,
      external_id: felder.external_id ?? null,
    };
    nutzer.set(neu.id, neu);
    return antworteJson(antwort, HTTP_ANGELEGT, neu);
  }

  function aendere(antwort, id, felder) {
    const einer = nutzer.get(id);
    if (!einer) return nichtGefunden(antwort);
    const email = kleinschrift(felder.email ?? einer.email);
    if (email !== einer.email && einer.email_verified) return lehneAb(antwort, "email_already_verified");
    if ((mitEmail(email) ?? einer) !== einer) return lehneAb(antwort, "email_not_available");
    Object.assign(einer, { email, email_verified: felder.email_verified ?? einer.email_verified });
    return antworteJson(antwort, HTTP_OK, einer);
  }

  function zeige(antwort, id) {
    const angelegt = nutzer.get(id);
    if (angelegt) return antworteJson(antwort, HTTP_OK, angelegt);
    const email = emailAusKennung(id);
    return email ? antworteJson(antwort, HTTP_OK, nutzerVon(id, email)) : nichtGefunden(antwort);
  }

  function zeigeNachKennung(antwort, externalId) {
    const einer = mitKennung(externalId);
    return einer ? antworteJson(antwort, HTTP_OK, einer) : nichtGefunden(antwort);
  }

  function liste(antwort, abfrage) {
    const email = kleinschrift(abfrage.get("email"));
    const treffer = email ? [mitEmail(email)].filter(Boolean) : [...nutzer.values()].slice(0, LISTE_HOECHSTENS);
    return antworteJson(antwort, HTTP_OK, { object: "list", data: treffer, list_metadata: { before: null, after: null } });
  }

  function meldetAn(email) {
    const angelegt = mitEmail(email);
    if (!angelegt) return nutzerVon(nutzerKennung(email), email);
    angelegt.email_verified = true;
    return angelegt;
  }

  return { lege, aendere, zeige, zeigeNachKennung, liste, meldetAn };
}

function leiteUm(antwort, ziel) {
  antwort.writeHead(HTTP_UMLEITUNG, { location: ziel.toString() });
  antwort.end();
}

const rueckleitung = (adresse, { code, state }) => {
  const ziel = new URL(adresse);
  ziel.searchParams.set("code", code);
  if (state !== null) ziel.searchParams.set("state", state);
  return ziel;
};

const emailVon = (abfrage) => {
  const hinweis = (abfrage.get("login_hint") ?? "").trim().toLowerCase();
  return hinweis.includes("@") ? hinweis : `kunde-${randomUUID()}@${ERSATZ_DOMAIN}`;
};

const voll = (antwort) => antworteJson(antwort, HTTP_ZU_VIELE, { fehler: "Ersatz: Bestand voll" });

function dekodiere(kennung) {
  try {
    return decodeURIComponent(kennung);
  } catch {
    return "";
  }
}

function keinKoerper(antwort) {
  antwort.writeHead(HTTP_OK);
  antwort.end();
}

function meldeAb(antwort, abfrage, hermes) {
  const ziel = abfrage.get("return_to");
  if (!ziel || !URL.canParse(ziel) || !URL.canParse(hermes ?? "")) return keinKoerper(antwort);
  const url = new URL(ziel);
  if (url.origin !== new URL(hermes).origin) return keinKoerper(antwort);
  return leiteUm(antwort, url);
}

export function erzeugeWorkos(umgebung) {
  const adresse = (umgebung.ERSATZ_ADRESSE ?? `http://127.0.0.1:${umgebung.PORT}`).replace(/\/+$/, "");
  const schluessel = generateKeyPair("RS256", { extractable: true }).then(async (paar) => ({
    ...paar,
    kennung: await calculateJwkThumbprint(await exportJWK(paar.publicKey)),
  }));
  const workosCodes = erzeugeCodeSpeicher();
  const ausstellerCodes = erzeugeCodeSpeicher();
  const nutzer = erzeugeNutzerBestand();

  const signiere = async (ansprueche, { aussteller, publikum, gueltig }) => {
    const { privateKey, kennung } = await schluessel;
    const kopf = new SignJWT(ansprueche).setProtectedHeader({ alg: "RS256", kid: kennung });
    const jwt = kopf.setIssuer(aussteller).setIssuedAt().setExpirationTime(gueltig);
    return (publikum ? jwt.setAudience(publikum) : jwt).sign(privateKey);
  };

  const zeigeJwks = async (antwort) => {
    const { publicKey, kennung } = await schluessel;
    const jwk = await exportJWK(publicKey);
    antworteJson(antwort, HTTP_OK, { keys: [{ ...jwk, kid: kennung, alg: "RS256", use: "sig" }] });
  };

  const zeigeDiscovery = (antwort) =>
    antworteJson(antwort, HTTP_OK, {
      issuer: adresse,
      jwks_uri: `${adresse}${JWKS_PFAD}`,
      authorization_endpoint: `${adresse}${OAUTH_AUTHORIZE_PFAD}`,
      token_endpoint: `${adresse}${OAUTH_TOKEN_PFAD}`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: STANDARD_SCOPES.split(" "),
      id_token_signing_alg_values_supported: ["RS256"],
      subject_types_supported: ["public"],
    });

  const workosAuthorize = (antwort, abfrage) => {
    const ziel = abfrage.get("redirect_uri");
    if (!ziel || !URL.canParse(ziel)) return antworteJson(antwort, HTTP_UNGUELTIG, { fehler: "redirect_uri fehlt" });
    const code = workosCodes.lege({ email: emailVon(abfrage), herausforderung: abfrage.get("code_challenge") });
    if (!code) return voll(antwort);
    return leiteUm(antwort, rueckleitung(ziel, { code, state: abfrage.get("state") }));
  };

  const workosAuthenticate = async (antwort, roh, kopf) => {
    const koerper = formularOderJson(roh, kopf);
    const eintrag = workosCodes.loese(koerper.code);
    if (!eintrag || !pkceGueltig(eintrag.herausforderung, koerper.code_verifier)) return antworteJson(antwort, HTTP_UNGUELTIG, { fehler: "invalid_grant" });
    const user = nutzer.meldetAn(eintrag.email);
    const sid = `session_${randomUUID()}`;
    const accessToken = await signiere({ sid, sub: user.id }, { aussteller: adresse, gueltig: WORKOS_TOKEN_GUELTIG });
    return antworteJson(antwort, HTTP_OK, { user, access_token: accessToken, refresh_token: randomUUID() });
  };

  const ausstellerAuthorize = (antwort, abfrage) => {
    const ziel = abfrage.get("redirect_uri");
    if (!ziel || !URL.canParse(ziel)) return antworteJson(antwort, HTTP_UNGUELTIG, { error: "invalid_request" });
    const code = ausstellerCodes.lege({ email: emailVon(abfrage), herausforderung: abfrage.get("code_challenge"), scope: abfrage.get("scope"), resource: abfrage.get("resource"), redirectUri: ziel });
    if (!code) return voll(antwort);
    return leiteUm(antwort, rueckleitung(ziel, { code, state: abfrage.get("state") }));
  };

  const ausstellerToken = async (antwort, roh, kopf) => {
    const koerper = formularOderJson(roh, kopf);
    const eintrag = koerper.grant_type === "authorization_code" ? ausstellerCodes.loese(koerper.code) : null;
    if (!eintrag || !eintrag.herausforderung || !pkceGueltig(eintrag.herausforderung, koerper.code_verifier)) return antworteJson(antwort, HTTP_UNGUELTIG, { error: "invalid_grant" });
    const scope = eintrag.scope || koerper.scope || STANDARD_SCOPES;
    const token = await signiere({ scope, email: eintrag.email, sub: nutzer.meldetAn(eintrag.email).id }, { aussteller: adresse, publikum: koerper.resource || eintrag.resource || adresse, gueltig: TOKEN_GUELTIG });
    return antworteJson(antwort, HTTP_OK, { access_token: token, token_type: "Bearer", expires_in: TOKEN_STUNDEN * SEKUNDEN_JE_STUNDE, scope });
  };

  const wege = [
    ["GET", AUTHORIZE_PFAD, ({ antwort, abfrage }) => workosAuthorize(antwort, abfrage)],
    ["POST", AUTHENTICATE_PFAD, ({ antwort, roh, anfrage }) => workosAuthenticate(antwort, roh, anfrage.headers)],
    ["GET", NUTZER_LISTE_PFAD, ({ antwort, abfrage }) => nutzer.liste(antwort, abfrage)],
    ["POST", NUTZER_LISTE_PFAD, ({ antwort, roh }) => nutzer.lege(antwort, jsonVon(roh))],
    ["GET", LOGOUT_PFAD, ({ antwort, abfrage }) => meldeAb(antwort, abfrage, umgebung.HERMES_ADRESSE)],
    ["GET", JWKS_PFAD, ({ antwort }) => zeigeJwks(antwort)],
    ["GET", OAUTH_AUTHORIZE_PFAD, ({ antwort, abfrage }) => ausstellerAuthorize(antwort, abfrage)],
    ["POST", OAUTH_TOKEN_PFAD, ({ antwort, roh, anfrage }) => ausstellerToken(antwort, roh, anfrage.headers)],
  ];
  const nutzerWege = [
    ["GET", NACH_KENNUNG_VORLAGE, NACH_KENNUNG_MUSTER, ({ antwort }, kennung) => nutzer.zeigeNachKennung(antwort, kennung)],
    ["GET", NUTZER_VORLAGE, NUTZER_MUSTER, ({ antwort }, id) => nutzer.zeige(antwort, id)],
    ["PUT", NUTZER_VORLAGE, NUTZER_MUSTER, ({ antwort, roh }, id) => nutzer.aendere(antwort, id, jsonVon(roh))],
    ...DISCOVERY_PFADE.map((pfad) => ["GET", pfad, musterVon(pfad), ({ antwort }) => zeigeDiscovery(antwort)]),
  ];
  const alleWege = [...wege.map(([methode, pfad, ziel]) => [methode, pfad, musterVon(pfad), ziel]), ...nutzerWege];

  return {
    name: "workos",
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { fehler: "Ersatz: erfundener Fehler" }),
    wege: alleWege.map(([methode, vorlage]) => weg(methode, vorlage)),
    behandle(kontext) {
      const { methode, pfad, antwort } = kontext;
      const [, , muster, ziel] = alleWege.find(([wegMethode, , wegMuster]) => wegMethode === methode && wegMuster.test(pfad));
      Promise.resolve()
        .then(() => ziel(kontext, dekodiere(muster.exec(pfad)[1] ?? "")))
        .catch((fehler) => {
          console.error("[ersatz] workos fehlgeschlagen:", fehler.message);
          if (!antwort.headersSent) antworteJson(antwort, HTTP_FEHLER, { fehler: "Ersatz konnte die Anfrage nicht verarbeiten" });
        });
    },
  };
}
