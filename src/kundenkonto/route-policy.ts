import { APP_PATH, LEGACY_PORTAL_PATH, LOGIN_ALIAS_PATHS, APP_ALIAS_PATHS } from "./portal-paths.ts";
import {
  ELEVENLABS_INIT_PATH,
  ELEVENLABS_MELDUNGEN_PATH,
  ANRUFE_LAUFEND_PATH,
  ANRUFPAUSE_PATH,
  STATUS_PATH,
  WIDERRUF_PATH,
  WIDERRUF_RUECKGAENGIG_PATH,
  WUNSCH_PATH,
} from "../begriffe/eingang.ts";
import { COOKIE_CONSENT_PATH } from "./cookie-consent-log.ts";

interface Ausnahme {
  method: string;
  path: string;
  reason: string;
}

export const AUTH_MIDDLEWARE_NAMES: readonly string[] = Object.freeze([
  "webAuthGateMiddleware",
  "adminOnlyMiddleware",
  "mcpAuth",
  "internalOnly",
]);

export const ROUTE_CLASS = Object.freeze({
  AUTH: "auth",
  PUBLIC: "public",
  GATE_ONLY: "gate_only",
  UNPROTECTED: "unprotected",
});

const VOICE_SIGNATURE_REASON =
  "PRAEFIX-MIDDLEWARE (Runbook-Fall 3): Provider-Signaturpruefung (Telnyx Ed25519, " +
  "fail-closed) sitzt vor allen /voice-Handlern, nicht an der einzelnen Route.";
const MCP_METHOD_NOT_ALLOWED_REASON =
  "Fester 405 (der Transport ist POST-only). Kein Zustand, kein Inhalt.";
const ALIAS_REASON =
  "302-Umleitung einer von Hand getippten Adresse (AUTH-P7). Liefert keine Daten, liest " +
  "keinen Zustand, reicht keinen Query weiter; das Ziel ist eine Konstante, nie eine " +
  "Eingabe. Die Sicherung liegt am ZIEL, nicht hier.";

export const PUBLIC_ROUTES: readonly Ausnahme[] = Object.freeze([
  {
    method: "POST",
    path: WIDERRUF_PATH,
    reason:
      "Widerrufsfunktion nach § 356a BGB, muss ohne Anmeldung erreichbar sein. Speichert nur die Erklaerung " +
      "und verschickt Mails. Beendet kein Abo und erstattet nichts. Die Antwort verraet nie, ob es zu " +
      "einer E-Mail-Adresse ein Konto gibt. Drossel je IP und Obergrenze je Adresse und Tag.",
  },
  {
    method: "POST",
    path: WIDERRUF_RUECKGAENGIG_PATH,
    reason:
      "Rueckgaengigmachen aus der Eingangsbestaetigung, ohne Anmeldung: Ausweis ist der nicht erratbare " +
      "Schluessel aus der Mail, gueltig fuer genau einen Widerruf. Wer ihn hat, erfaehrt hoechstens, dass " +
      "das Abo beendet ist. Beendet kein Abo und erstattet nichts. Drossel je IP, gemeinsam mit dem Widerruf.",
  },
  {
    method: "POST",
    path: WUNSCH_PATH,
    reason:
      "Kundenwunsch von der Startseite, Besucher haben dort noch kein Konto. Speichert nur den Text, die freiwillige " +
      "E-Mail-Adresse und die Sprache; lesen koennen das nur Betreiber. Ein Hinweis ohne Inhalt geht an unsere feste " +
      "Kontaktadresse, nie an eine eingetragene Adresse. Liest keine Kundendaten. Drossel je IP und Obergrenze am Tag " +
      "fuer alle zusammen, damit niemand die Tabelle fuellt oder das Mailkontingent aufbraucht.",
  },
  {
    method: "POST",
    path: "/api/self-service/billing/checkout-session",
    reason:
      "Kauf ohne Anmeldung (#8687): Besucher ohne Konto oeffnen die Kasse. Legt nur eine Checkout-Sitzung bei " +
      "Stripe an, kein Konto und keinen Kunden; Tarif und Preis kommen vom Server. Eine vorhandene Sitzung wird " +
      "gelesen und ihr Mandant wie bisher behandelt. Herkunftspruefung, ohne Sitzung eigene Drossel je IP.",
  },
  {
    method: "POST",
    path: "/api/self-service/billing/checkout-bereit",
    reason:
      "Kauf ohne Anmeldung (#8687): Knopf vor dem Bezahlen. Die Antwort account_exists verraet, ob es zu einer " +
      "E-Mail ein Konto gibt; das Issue verlangt sie. Deshalb nur mit dem signierten Kauf-Cookie einer offenen " +
      "Kasse, mit Herkunftspruefung und ohne Sitzung mit eigener Drossel je IP. Meldet niemanden an.",
  },
  {
    method: "POST",
    path: "/api/self-service/billing/checkout-pruefung",
    reason:
      "Kauf ohne Anmeldung (#10819): fragt vor Apple Pay, ob dem Kauf etwas entgegensteht. Dieselbe Pruefung mit " +
      "denselben Antworten wie checkout-bereit, auch account_exists, und dieselbe Drossel je IP im selben Topf. " +
      "Nur mit dem signierten Kauf-Cookie und mit Herkunftspruefung. Haelt keine Zustimmung fest und aendert " +
      "nichts an der Kasse.",
  },
  {
    method: "GET",
    path: "/healthz",
    reason:
      "Keep-Alive + Deploy-Wahrheit (nur Commit-SHA, seit OpenAI-P10b ohne configHash - " +
      "Preimage-Befund). Kein Rohwert, kein Hash, kein Secret.",
  },
  {
    method: "GET",
    path: "/api/plans",
    reason:
      "Oeffentlicher Tarifkatalog, Spiegel von sundartha.com/preise. Keine Tenant-Daten, kein Schreibpfad.",
  },
  {
    method: "GET",
    path: "/api/minutenverbrauch",
    reason:
      "Oeffentliche Uebersicht vor dem Kauf (#9917): nur Laendercodes und Minuten je Gespraechsminute. " +
      "Kein Preis, keine Kundendaten, kein Schreibpfad, keine Eingabe.",
  },
  {
    method: "GET",
    path: "/.well-known/oauth-protected-resource",
    reason: "OAuth-Metadata - muss per Spezifikation ohne Login erreichbar sein.",
  },
  {
    method: "GET",
    path: "/.well-known/oauth-protected-resource/mcp",
    reason: "OAuth-Metadata (MCP-Variante) - muss ohne Login erreichbar sein.",
  },
  {
    method: "GET",
    path: "/.well-known/openai-apps-challenge",
    reason:
      "Domain-Ownership-Challenge der OpenAI-Einreichung (O-4/O-5) - der Zweck IST die " +
      "unauthentifizierte Abholbarkeit. Liefert einen einzigen, von OpenAI zugewiesenen " +
      "Verifikations-Token als Klartext und sonst nichts: keine Tenant-Daten, kein Zustand, " +
      "kein Schreibpfad, kein Query-Echo. Bei leerer Env antwortet sie 404.",
  },
  {
    method: "GET",
    path: "/.well-known/security.txt",
    reason:
      "RFC 9116 Sicherheitskontakt - muss ohne Login abrufbar sein. Statischer Text " +
      "(Kontakt, Ablaufdatum), keine Tenant-Daten, keine Eingabe.",
  },
  {
    method: "GET",
    path: "/auth/login",
    reason: "Einstieg in den OIDC-Login. Vor der Anmeldung existiert keine Identitaet.",
  },
  {
    method: "GET",
    path: "/auth/callback",
    reason:
      "OIDC-Rueckkehr. Die Sicherung ist der state-/PKCE-/nonce-Abgleich im Handler gegen die " +
      "signierten Login-Cookies - eine Session gibt es an dieser Stelle noch nicht.",
  },
  {
    method: "POST",
    path: "/auth/logout",
    reason:
      "Beendet ausschliesslich die Session des Aufrufers und merkt in seinem Browser Tarif und " +
      "Gutschein fuer die naechste Anmeldung. Ohne Session bleibt nur dieses Merken; ein " +
      "Auth-Zwang wuerde nur das Aufraeumen einer kaputten Session verhindern.",
  },
  {
    method: "POST",
    path: "/webhooks/stripe",
    reason:
      "HANDLER-INTERNE AUTH: Stripe kann keine Credentials senden. Sicherung ist die " +
      "HMAC-Signaturpruefung gegen STRIPE_WEBHOOK_SECRET (fail-closed).",
  },
  {
    method: "POST",
    path: "/webhooks/elevenlabs/consult",
    reason:
      "HANDLER-INTERNE AUTH (Runbook-Fall 2): der ElevenLabs-Agent ruft das Werkzeug " +
      "get_consult serverseitig, kann keinen Session-Cookie senden - und ElevenLabs " +
      "SIGNIERT Werkzeug-Webhooks nicht (nur frei konfigurierbare Header). Absicherung im " +
      "Handler: timing-sicherer Vergleich (safeEqual) des Headers x-hermes-tool-token gegen " +
      "ELEVENLABS_TOOL_TOKEN, leerer Wert lehnt JEDEN Aufruf ab; danach Bindung an einen " +
      "laufenden Anruf UND an dessen Mandanten (SEC-P4: der Anrufstart gibt dem Agenten " +
      "einen aus dem Mandanten abgeleiteten Wert mit, den die Werkzeug-Definition " +
      "zurueckschickt; ein Aufruf fuer Mandant A passt an keinem Anruf von Mandant B), " +
      "Consult-Faehigkeits-Gate und die pro-Tenant-Kostendecke. Jede dieser drei " +
      "Ablehnungen antwortet mit demselben Grund (404), nur das Log unterscheidet sie.",
  },
  {
    method: "POST",
    path: "/webhooks/elevenlabs/lookup",
    reason:
      "HANDLER-INTERNE AUTH, wortgleiche Bauart wie /webhooks/elevenlabs/consult darueber " +
      "(Thema B, 2026-08-19): derselbe timing-sichere x-hermes-tool-token-Vergleich " +
      "(fail-closed bei leerem Wert), dieselbe Bindung an einen " +
      "laufenden Anruf UND an dessen Mandanten (SEC-P4: der Anrufstart gibt dem Agenten " +
      "einen aus dem Mandanten abgeleiteten Wert mit, den die Werkzeug-Definition " +
      "zurueckschickt; ein Aufruf fuer Mandant A passt an keinem Anruf von Mandant B), " +
      "danach das Recherche-Gate (EXA_API_KEY + " +
      "Status aktiv, elevenlabs/research/registry.ts); nur die Gespraechsdauer begrenzt die Zahl der Suchen. " +
      "Jede dieser Ablehnungen antwortet mit demselben " +
      "Grund (404), nur das Log unterscheidet sie. Egress-Filter sanitizeLookupQuery vor " +
      "jedem Versand.",
  },
  {
    method: "POST",
    path: ELEVENLABS_INIT_PATH,
    reason:
      "HANDLER-INTERNE AUTH (IEL-B6, Conversation-Initiation-Webhook): der Anbieter ruft " +
      "serverseitig, ohne Session und ohne Signatur. Stufe 1: safeEqual des Headers " +
      "x-hermes-init-token gegen ELEVENLABS_INIT_WEBHOOK_TOKEN; leer oder kuerzer als " +
      "INIT_WEBHOOK_TOKEN_MIN_LENGTH -> 403 fuer JEDEN Aufruf. Der Header beweist nur das " +
      "Anbieter-Konto, nicht die Zugehoerigkeit zu einem Anruf - Barriere ist Stufe 2: " +
      "Zuordnung NUR ueber das 16-Byte-Bindungs-Token an einen aktiven, wartenden " +
      "Inbound-EL-Anruf (oder die identische Wiederholung binnen " +
      "EL_INIT_WIEDERHOLUNG_FRIST_MS), dann Schalter/Allowlist, dann set-once-Bindung. Jede " +
      "Ablehnung 404 mit konstantem Koerper ohne Daten. Loest selbst keinen Anruf aus.",
  },
  {
    method: "POST",
    path: ELEVENLABS_MELDUNGEN_PATH,
    reason:
      "HANDLER-INTERNE AUTH: ElevenLabs meldet serverseitig, ohne Sitzung. Sicherung ist die " +
      "HMAC-Signaturpruefung (hmacSignaturGueltig, hoechstens 30 Minuten alt) gegen " +
      "ELEVENLABS_WEBHOOK_SECRET; leer -> 403 fuer JEDEN Aufruf, SKIP_TWILIO_SIGNATURE_CHECK wirkt " +
      "hier nicht. Geprueft wird vor dem Parsen, der Koerper ist auf 5 MB begrenzt. Eine Meldung kann nur " +
      "einen laufenden ausgehenden Anruf ohne Leitungskennung beenden oder einem beendeten Anruf sein " +
      "ausstehendes Ergebnis geben, nie einen Anruf ausloesen. Antwort und Log ohne Rufnummern und Inhalte.",
  },
  {
    method: "GET",
    path: ANRUFE_LAUFEND_PATH,
    reason:
      "HANDLER-INTERNE AUTH (Paket 15, Deploy-Weg): der Deploy-Workflow fragt vor dem Umschalten, ob Anrufe laufen, und hat keine Sitzung. Absicherung im Handler: safeEqual des ganzen Authorization-Headers gegen 'Bearer <HERMES_DEPLOY_TOKEN>'; leer oder kuerzer als DEPLOY_TOKEN_MIN_LENGTH -> JEDER Aufruf abgelehnt. Jede Ablehnung 401 mit konstantem Koerper, egal ob das Token gesetzt ist (gleiche Probe-Erwartung auf Staging und Produktion). Drossel ist der globale Per-IP-Limiter. Antwort nur {laufend: <zahl>} mit no-store - keine Nummer, keine Kennung, kein Inhalt. Liest nur, schreibt nichts, loest nichts aus.",
  },
  {
    method: "GET",
    path: ANRUFPAUSE_PATH,
    reason:
      "HANDLER-INTERNE AUTH (Paket V6, Anrufpause): der Betreiber fragt ohne Sitzung, ob ausgehende Anrufe pausiert sind. Dieselbe Pruefung wie GET /intern/anrufe-laufend (deployTokenAbgewiesen): safeEqual des ganzen Authorization-Headers gegen 'Bearer <HERMES_DEPLOY_TOKEN>'; leer oder kuerzer als DEPLOY_TOKEN_MIN_LENGTH -> JEDER Aufruf 401 mit konstantem Koerper und Audit. Antwort nur {an: <boolean>} mit no-store. Liest nur, schreibt nichts, loest nichts aus.",
  },
  {
    method: "POST",
    path: ANRUFPAUSE_PATH,
    reason:
      "HANDLER-INTERNE AUTH (Paket V6, Anrufpause): der Betreiber schaltet die Pause ausgehender Anrufe ohne Neustart und ohne Sitzung. Dieselbe Token-Pruefung wie GET /intern/anrufe-laufend (deployTokenAbgewiesen), vor jeder Koerperpruefung; ohne gueltiges Token 401 und nichts aendert sich. Koerper genau {an: <boolean>}, sonst 400 und nichts aendert sich. Die Route kann nur SPERREN: an=true laesst das Gate outbound_frozen jeden neuen Anruf ablehnen, an=false hebt nur die Pause auf, nie OUTBOUND_FROZEN. Sie startet keinen Anruf, beruehrt keinen laufenden Anruf, antwortet erst nach dem dauerhaften Schreiben; scheitert das Schreiben, gilt der alte Wert weiter und die Antwort ist 503 {error: 'persist_failed'} ohne Fehlerdetails (Audit anrufpause_fehlgeschlagen). no-store, Audit ohne Personenbezug. Drossel ist der globale Per-IP-Limiter.",
  },
  {
    method: "GET",
    path: STATUS_PATH,
    reason:
      "HANDLER-INTERNE AUTH (Paket B2, Statusroute fuer die Wache): Better Stack und OpenClaw fragen ohne Sitzung, ob die Datenbank antwortet. Eigener Nur-Lese-Schluessel, nicht das Deploy-Token: safeEqual des ganzen Authorization-Headers gegen 'Bearer <HERMES_STATUS_TOKEN>'; leer oder kuerzer als STATUS_TOKEN_MIN_LENGTH -> JEDER Aufruf 401 mit konstantem Koerper und Audit. Antwort nur {datenbank: <boolean>, commit} mit no-store, 200 wenn die Datenbank binnen 2 s antwortet, sonst 503; nie ein Fehlertext. Liest nur, schreibt nichts, loest nichts aus. Drossel: eigener Begrenzer der Route vor der Schluesselpruefung, 30 Abrufe je Minute und Adresse.",
  },
  {
    method: "POST",
    path: "/intern/probe/mcp",
    reason:
      "HANDLER-INTERNE AUTH (Anrufprobe auf Staging): Staging nimmt an /mcp nur JWTs des Anmeldedienstes an, die die Probe nicht bekommt. Eigener Schluessel, nicht das Deploy- oder Status-Token: safeEqual des ganzen Authorization-Headers gegen 'Bearer <HERMES_PROBE_TOKEN>'; leer oder kuerzer als PROBE_TOKEN_MIN_LENGTH -> JEDER Aufruf 401 mit konstantem Koerper und Audit, auf Live ist der Wert nie gesetzt. Der Aufruf gehoert fest dem Bootstrap-Mandanten, kein Header, Koerper oder Parameter aendert das. Nur die Werkzeuge der Positivliste PROBE_WERKZEUGE sind registriert; daneben liest nur die Methode probe/voraussetzungen den Bootstrap-Mandanten und antwortet auf Sollwerte im Koerper (Schema, sonst 400) ausschliesslich mit Maengelnamen aus fester Liste, nie mit Ist- oder Sollwert. Alle Gates der Werkzeuge (Verifikation, OUTBOUND_FROZEN, Denylist/Land, Stundenlimit, Kostendecke, Max-Dauer, Offenlegung) bleiben unveraendert. Drossel: eigener Begrenzer der Route vor der Schluesselpruefung, 30 Aufrufe je Minute und Adresse.",
  },
  {
    method: "GET",
    path: LEGACY_PORTAL_PATH,
    reason:
      "302 auf /app (Altpfad-Umleitung fuer Bookmarks und vor dem Deploy geoeffnete " +
      "Stripe-Sessions). Liefert keine Daten.",
  },
  {
    method: "GET",
    path: `${APP_PATH}/*`,
    reason:
      "SPA-Fallback auf die statische App-Shell. Statisches HTML/JS ohne Tenant-Daten; jede " +
      "Tenant-Sicht laedt erst ueber /api/self-service/* hinter der Session.",
  },
  {
    method: "GET",
    path: "/voice/tts/:token",
    reason:
      "HANDLER-INTERNE AUTH (Runbook-Fall 1): Einmal-Token mit TTL, im Handler per takeOnce " +
      "verbraucht. Liegt bewusst VOR der Signatur-Middleware, weil der Provider das Audio " +
      "ohne Signatur abholt.",
  },
  {
    method: "POST",
    path: COOKIE_CONSENT_PATH,
    reason:
      "Cookie-Einwilligungs-Protokoll (Nachweis Art. 7 Abs. 1 DSGVO): Besucher der " +
      "Marketing-Seite haben keine Sitzung, der Beleg entsteht VOR jeder Identitaet. " +
      "Schreibt ausschliesslich eine anonyme, append-only Zeile (Zufalls-UUID des " +
      "Browsers, Banner-Version, zwei Booleans, Host aus dem Origin) - keine IP, kein " +
      "Tenant, kein Account. Liest nichts, liefert nichts zurueck (204), loest weder " +
      "Anruf noch SMS noch Zahlung aus. Strikte Eingabepruefung (UUID-v4, Ganzzahl-" +
      "Version, echte Booleans, 1-kB-Body), sonst 400; die Schreibrate deckelt der " +
      "globale Per-IP-Rate-Limiter.",
  },
  {
    method: "POST",
    path: "/voice/incoming",
    reason: VOICE_SIGNATURE_REASON,
  },
  {
    method: "POST",
    path: "/voice/status",
    reason: VOICE_SIGNATURE_REASON,
  },
  {
    method: "POST",
    path: "/voice/el-rueckfall",
    reason: VOICE_SIGNATURE_REASON,
  },
  {
    method: "POST",
    path: "/voice/el-bein",
    reason: VOICE_SIGNATURE_REASON,
  },
  {
    method: "POST",
    path: "/voice/vorspann",
    reason: VOICE_SIGNATURE_REASON,
  },
  {
    method: "GET",
    path: "/mcp",
    reason: MCP_METHOD_NOT_ALLOWED_REASON,
  },
  {
    method: "DELETE",
    path: "/mcp",
    reason: MCP_METHOD_NOT_ALLOWED_REASON,
  },
  ...LOGIN_ALIAS_PATHS.map((path) => ({ method: "GET", path, reason: ALIAS_REASON })),
  ...APP_ALIAS_PATHS.map((path) => ({ method: "GET", path, reason: ALIAS_REASON })),
]);

export const GATE_ONLY_ROUTES: readonly Ausnahme[] = Object.freeze([]);

export const routeKey = (method: string, path: string): string => `${method.toUpperCase()} ${path}`;

const PUBLIC_KEYS = new Set(PUBLIC_ROUTES.map((route) => routeKey(route.method, route.path)));
const GATE_ONLY_KEYS = new Set(GATE_ONLY_ROUTES.map((route) => routeKey(route.method, route.path)));

export function classifyRoute({ method, path, handlerNames = [] }: { method: string; path: string; handlerNames?: string[] }): string {
  if (handlerNames.some((name) => AUTH_MIDDLEWARE_NAMES.includes(name))) return ROUTE_CLASS.AUTH;
  const key = routeKey(method, path);
  if (PUBLIC_KEYS.has(key)) return ROUTE_CLASS.PUBLIC;
  if (GATE_ONLY_KEYS.has(key)) return ROUTE_CLASS.GATE_ONLY;
  return ROUTE_CLASS.UNPROTECTED;
}
