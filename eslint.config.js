import js from "@eslint/js";
import globals from "globals";
import sonarjs from "eslint-plugin-sonarjs";
import unicornPlugin from "eslint-plugin-unicorn";
import * as espree from "espree";
import { builtinRules } from "eslint/use-at-your-own-risk";
import tseslint from "typescript-eslint";

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { ANRUF_FELDER_NUR_IN, anrufendeEintraege } from "./tools/eslint-rules/anrufende.js";

const ZEITGLIEDER_BESTAND_DATEI = new URL(
  "./tools/basis/zeitglieder-bestand.json",
  import.meta.url,
);
const SELBSTPRUEFUNG = JSON.parse(
  readFileSync(new URL("./tools/basis/selbstpruefung.json", import.meta.url), "utf8"),
);
const zeitgliederBestand = existsSync(ZEITGLIEDER_BESTAND_DATEI)
  ? JSON.parse(readFileSync(ZEITGLIEDER_BESTAND_DATEI, "utf8"))
  : {};
const ENDUNGEN_LISTE = ["js", "mjs", "cjs", "ts", "mts", "cts"];
const ENDUNGEN = `{${ENDUNGEN_LISTE.join(",")}}`;
const ENDUNGEN_OHNE_JS = `{${ENDUNGEN_LISTE.filter((endung) => endung !== "js").join(",")}}`;
const TS_ENDUNGEN = "{ts,mts,cts}";
const PROCESS_ENV_REGEL = {
  object: "process",
  property: "env",
  message:
    "process.env nur in src/config.ts verwenden (G35, CLAUDE.md). Neue Konfiguration braucht drei Schritte: den Schlüssel in rawConfig und im passenden Namensraum von CONFIG_NAMESPACES in src/config.ts anlegen, die Variable in .env.example eintragen und render.yaml prüfen.",
};
const UHR_MELDUNG =
  "Uhr als Wert übergeben: Fachlogik im Anrufbereich liest die Uhr nicht selbst (Date.now, new Date(), performance.now, setTimeout, setInterval, setImmediate, node:timers, sleep und defaultSetTimer aus utils/uhr-warten), sondern bekommt sie vom Aufrufer. Tests steuern die Zeit mit t.mock.timers oder einem übergebenen now-Wert.";
const UHR_BESTAND = SELBSTPRUEFUNG.uhrBestand;
const SPEICHER_ORDNER = ["store", "kundendaten", "anrufdaten", "nummern", "consult", "posteingang", "betrieb", "billing"];
const UHR_QUELLEN_ORDNER = [...SPEICHER_ORDNER, "routes", "queue", "worker", "conversation", "anrufe/routen", "mcp/routen", "kundenkonto/routen"];
const UHR_QUELLEN_BESTAND = SELBSTPRUEFUNG.uhrQuellenBestand;
const UHR_DATUM_REGEL = { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: UHR_MELDUNG };
const SPEICHER_QUELLEN = SPEICHER_ORDNER.map((ordner) => `src/${ordner}/**/*.${ENDUNGEN}`);
const QUELL_DATEIEN = `src/**/*.${ENDUNGEN}`;
export const HERMES_REGELN_DATEI = new URL("./tools/eslint-rules/index.js", import.meta.url);
const QUELLTEXT_BESTAND = "tools/basis/quelltext-als-text.json";
const MODULWEITE_SAMMLUNG_BESTAND = "tools/basis/modulweite-sammlung.json";
const WURZEL = new URL("./", import.meta.url);
const vorhanden = (datei) => existsSync(new URL(datei, WURZEL));
function vorhandenerPfad(datei) {
  const zwilling = datei.replace(/\.js$/, ".ts");
  return !vorhanden(datei) && vorhanden(zwilling) ? zwilling : datei;
}
const ANRUFSTART = "src/begriffe/anrufstart.ts";
const quellDateienIn = (ordner) =>
  readdirSync(new URL(ordner, WURZEL), { recursive: true })
    .filter((datei) => ENDUNGEN_LISTE.includes(datei.split(".").pop()))
    .map((datei) => `${ordner}${datei.replaceAll("\\", "/")}`);
const I18N_DATEIEN = quellDateienIn("src/i18n/");
const SPEICHER_DATEIEN = ["src/store/", "src/anrufdaten/"].flatMap(quellDateienIn);
const EROEFFNUNG_NUR_IN = [ANRUFSTART, ...I18N_DATEIEN];
const WORT_NUR_IN_EINTRAEGE = [
  {
    name: "eroeffnung-platzhalter",
    nurIn: EROEFFNUNG_NUR_IN,
    meldung:
      "Die Platzhalter {{eroeffnung}} und {{opening_line}} der ersten Äußerung kommen nur aus src/begriffe/anrufstart.ts (anrufStart) und src/i18n; andere Stellen beziehen die Eröffnung von dort.",
  },
  {
    name: "eroeffnung-schreiben",
    art: "schluessel",
    nurIn: EROEFFNUNG_NUR_IN,
    meldung:
      "first_message und opening_line schreibt nur src/begriffe/anrufstart.ts (anrufStart) und src/i18n; Lesen bleibt überall erlaubt, geschrieben wird an keiner zweiten Stelle.",
  },
  {
    name: "offenlegung-lesen",
    art: "aufruf",
    nurIn: EROEFFNUNG_NUR_IN,
    meldung:
      "Den Offenlegungssatz liest nur src/begriffe/anrufstart.ts oder src/i18n über LOCALES.<lang>.disclosure; andere Stellen beziehen ihn als Ausfuhr von dort (CLAUDE.md Regel 2: keine zweite Stelle).",
  },
  {
    name: "anrufsprache",
    nurIn: [
      ...EROEFFNUNG_NUR_IN,
      "src/mcp/mcp-no-tenant.js",
      "src/mcp/anruf-ergebnis.js",
      "src/mcp/kontext.js",
      "src/kundenkonto/routen/self-service-routes.ts",
      "src/anrufe/outbound-gates.ts",
    ],
    meldung:
      "Die Sprache eines Anrufs kommt nur aus src/begriffe/anrufstart.ts oder kundentext(call.language, …) aus src/i18n/kundentext.ts; die Dateien dieser Liste lesen nur die Mandantensprache oder eine feste Sprache, die Liste schrumpft nur.",
  },
  ...anrufendeEintraege(SPEICHER_DATEIEN),
  {
    name: "zustand-aktiv",
    art: "zeichenkette",
    nurIn: ["src/begriffe/anruf-zustand.ts", "src/begriffe/mandant.ts", "src/begriffe/nummern.ts", "src/billing/webhook.ts"],
    meldung:
      "Den Zustandswert für laufend nennen unter src/ nur die Begriffsdateien und src/billing/webhook.ts (Wortschatz von Stripe); beziehe ANRUF_AKTIV aus src/begriffe/anruf-zustand.ts, TENANT_STATUS.ACTIVE aus src/begriffe/mandant.ts oder NUMBER_STATUS.ACTIVE und NUMBER_DISPLAY_STATUS.ACTIVE aus src/begriffe/nummern.ts.",
  },
  {
    name: "telnyx-belegabruf",
    nurIn: [],
    meldung:
      "Hermes ruft unter src/ keine Kostenbelege von Telnyx ab. Ein neuer Nutzer braucht einen Eintrag in eslint.config.js mit Freigabe der Owner.",
  },
  {
    name: "kein-anrufzeit-gate",
    nurIn: [
      "src/billing/mail-hilfen.ts",
      "src/elevenlabs/claude.ts",
      "src/elevenlabs/inbound-initiation.ts",
      "src/elevenlabs/nanp-area-codes.ts",
      "src/elevenlabs/outbound.js",
      "src/elevenlabs/outbound.ts",
      "src/elevenlabs/time-context.ts",
      "src/kundenkonto/geo/resolve.js",
      "src/store/eingang.js",
      "src/betrieb/kundenkennzahlen-sql.ts",
      "src/begriffe/sprache-zeit.js",
      "src/store/state-ops.js",
      "src/kundendaten/stammdaten.ts",
    ],
    meldung:
      "Zeitzonen und Zeitzonen-Quellen gehören nicht in diese Datei (LAW-07: kein Anrufzeit-Gate). Wer eine Zeitzone braucht, braucht einen Eintrag in der nurIn-Liste dieser Regel in eslint.config.js mit Freigabe der Owner; Gate-Kette, Anrufabschluss und Dauerbegrenzung nie.",
  },
  {
    name: "trunk-beleg-felder",
    nurIn: [
      "src/nummern/nummern-lesen.ts",
      "src/nummern/nummern-schreiben.ts",
      "src/begriffe/nummern.ts",
      "src/begriffe/inbound-path-decision.js",
    ],
    meldung:
      "Die Beleg-Felder des Inbound-Trunks stehen nur in den Nummern-Abfragen und in der Weiche (IEX-A8). Andere Module lesen und schreiben sie über den zusammengesetzten store (trunkBelegSetzen, trunkBelegLoeschen).",
  },
  {
    name: "anthropic-vokabular",
    nurIn: ["src/elevenlabs/llm/adapters/anthropic.ts", "src/elevenlabs/llm/adapters/openai-kompatibel.ts"],
    meldung:
      "Anbieter-Vokabular der LLM-Schnittstelle (input_schema, cache_control, max_tokens, tool_choice) steht nur in den LLM-Adaptern (B3B-1); der übrige Code bleibt anbieterneutral und ruft die Schnittstelle in src/elevenlabs/llm/adapters/anthropic.ts oder openai-kompatibel.ts über den Adapter-Eingang auf.",
  },
  {
    name: "keine-aufnahme",
    nurIn: [],
    meldung:
      "Hermes nimmt keine Gespräche auf, und Audio läuft nie durch MCP (CLAUDE.md, Regel AUDIO); recordingUrl und startRecording gibt es im Code nicht. Brauchst du ein Gesprächsergebnis, nimm das Transkript und den Status über das MCP-Werkzeug get_call_result.",
  },
  {
    name: "tote-wahlwege",
    nurIn: [],
    meldung:
      "originateViaCallControl und originateAiAssistantCall sind stillgelegte Wahlwege ohne Gates (SEC-P6); Anrufe starten nur über originateCall und originateElevenLabsCall in src/anrufe/routen/api-calls.ts.",
  },
  {
    name: "sprachkosten-buchen",
    art: "aufruf",
    nurIn: ["src/billing/metering.ts", "src/store/pg.js"],
    meldung:
      "Sprachkosten bucht nur src/billing/metering.ts über store.addVoiceUsageCostCents (KV-P1-10); ein zweiter Aufrufer wäre eine mögliche Doppelbelastung.",
  },
  {
    name: "anruf-starten",
    art: "aufruf",
    nurIn: ["src/anrufe/routen/api-calls.ts"],
    meldung:
      "originateCall und originateElevenLabsCall ruft nur src/anrufe/routen/api-calls.ts auf, hinter allen Outbound-Gates (SEC-P6); ein neuer Wahlweg braucht dieselben Gates und eine Freigabe der Owner.",
  },
  {
    name: "inbound-tarif",
    nurIn: [
      "src/billing/metering.ts",
      "src/config.ts",
      "src/konfiguration/rohwerte-billing.ts",
    ],
    meldung:
      "Der Inbound-Tarif wird nur in src/billing/metering.ts (Buchung) gelesen und nur in src/config.ts gesetzt (KV-P2-5).",
  },
  {
    name: "hermes-tts-aufruf",
    nurIn: ["src/elevenlabs/tts/synth.ts", "src/elevenlabs/tts/directive-synth.ts"],
    meldung:
      "Hermes-TTS ruft nur src/elevenlabs/tts/directive-synth.ts auf (synthesizeSpeechStream aus src/elevenlabs/tts/synth.ts); jeder Sprechtext geht vorher durch sprechtext() aus src/elevenlabs/sprechtext.ts. Nutze den Weg über src/elevenlabs/tts/directive-synth.ts.",
  },
  {
    name: "tts-anbieterpfad",
    nurIn: ["src/elevenlabs/tts/synth.ts"],
    meldung:
      "Den Anbieterpfad v1/text-to-speech kennt nur src/elevenlabs/tts/synth.ts; ein zweiter Weg zum Anbieter umgeht sprechtext() aus src/elevenlabs/sprechtext.ts. Nutze den Weg über src/elevenlabs/tts/directive-synth.ts.",
  },
  {
    name: "el-override-schreiben",
    art: "schluessel",
    nurIn: ["src/elevenlabs/outbound.js", "src/elevenlabs/outbound.ts", "src/elevenlabs/inbound-initiation.ts", "src/elevenlabs/wirksame-stimme.ts"],
    meldung:
      "conversation_config_override schreiben nur der Anrufstart (src/elevenlabs/outbound.js), die Init-Antwort (src/elevenlabs/inbound-initiation.ts) und das Schema in src/elevenlabs/wirksame-stimme.ts; seine Sprechtexte prüft src/elevenlabs/sprechtext.ts. Lesen bleibt überall erlaubt.",
  },
  {
    name: "sitzungssperre",
    nurIn: ["src/db/migrate.js", "src/store/start-sperre.js"],
    meldung:
      "Sperren, die an der Verbindung hängen, gibt es nur beim Start (src/store/start-sperre.js) und bei der Migration (src/db/migrate.js); im Anrufstart gilt pg_advisory_xact_lock, das mit der Transaktion endet, auch hinter PgBouncer.",
  },
  {
    name: "anbieter-auflegen",
    art: "eigenschaft",
    nurIn: ["src/anrufe/call-termination.ts", "src/telephony/adapters/telnyx/voice.ts"],
    meldung:
      "Beim Telefonanbieter legt nur legeAnrufAuf aus src/anrufe/call-termination.ts auf; rufe diese Funktion auf, statt endCall oder endCallViaCallControl an der Steuerung anzusprechen.",
  },
];
const WORT_NUR_IN = WORT_NUR_IN_EINTRAEGE.map((eintrag) => ({
  ...eintrag,
  nurIn: eintrag.nurIn.map(vorhandenerPfad),
}));
const WEB_WORT_NUR_IN = [
  {
    name: "sprachkennung",
    nurIn: ["apps/web/src/lib/subscribe.js"],
    meldung:
      "Sprach-Kennungen für die Datumsformatierung stehen in apps/web nur in src/lib/subscribe.js (WEB-18); andere Module formatieren über dessen Funktionen.",
  },
  {
    name: "datumsformat",
    nurIn: ["apps/web/src/lib/subscribe.js"],
    meldung:
      "Datum und Zahlen formatiert apps/web nur in src/lib/subscribe.js (WEB-18); andere Module rufen dessen Funktionen auf, statt toLocale…, toString oder Intl zu benutzen.",
  },
];
const SKRIPT_MELDUNG_ADRESSE =
  "Die öffentliche Adresse des Dienstes liest dieses Skript nicht selbst (IEL-B9-24, IEL-B10-15); das Webhook-Ziel kommt aus src/elevenlabs/init-webhook-ziel.ts.";
const WAHLSKRIPT_WORT_NUR_IN = [
  {
    name: "zugangsdaten",
    nurIn: [],
    meldung:
      "Dieses Skript setzt keine SIP-Zugangsdaten (IEL-B9-24); die Zugangsdaten verwaltet nur src/nummern/nummern-registrierung.ts.",
  },
  { name: "oeffentliche-adresse", nurIn: [], meldung: SKRIPT_MELDUNG_ADRESSE },
];
const GEHEIMNIS_SKRIPT_WORT_NUR_IN = [
  {
    name: "inbound-geheimnis",
    nurIn: [],
    meldung:
      "Die Geheimnis-Skripte lesen den Inbound-Zugang nicht aus der Konfiguration des Dienstes (IEL-B10-15); sie arbeiten nur mit den Render-Umgebungsvariablen, die du dem Skript als process.env mitgibst.",
  },
  { name: "oeffentliche-adresse", nurIn: [], meldung: SKRIPT_MELDUNG_ADRESSE },
  {
    name: "speicher-import",
    nurIn: [],
    meldung: "Die Geheimnis-Skripte laden den Speicher nie (IEL-B10-14 und -15).",
  },
];
const STEUERUNG_AUSNAHMEN = [
  {
    datei: "src/elevenlabs/outbound.js",
    grund: "zeile.message ist eine Transkriptzeile, kein Fehlerobjekt (reportAudioTags meldet nur).",
  },
  {
    datei: "src/elevenlabs/outbound.ts",
    grund: "zeile.message ist eine Transkriptzeile, kein Fehlerobjekt (reportAudioTags meldet nur).",
  },
].map((ausnahme) => ({ ...ausnahme, datei: vorhandenerPfad(ausnahme.datei) }));
const PROZESS_WAECHTER = "./process-guards.js";
const KONFIG_GRUPPEN = ["telnyxElevenLabs", "elevenLabsPlayTts"];
const KONFIG_SKRIPTE_MIT_BLATT = [
  `scripts/telnyx-call-latency.${ENDUNGEN_OHNE_JS}`,
  `scripts/smoke-stripe-payment.${ENDUNGEN_OHNE_JS}`,
  `scripts/el-nummern-registrierung.${ENDUNGEN_OHNE_JS}`,
];
const KONFIG_TABELLE = { datei: "src/config.ts", tabelle: "CONFIG_NAMESPACES" };
const STATUS_MODUL = "src/utils/http.ts";
const ZEIT_MODUL = "src/utils/timer.ts";
const ZEITQUELLE_MODUL = "src/utils/zeitquelle.ts";
const WIDGET_ZEITQUELLE = "src/ui/widgets/gemeinsam/zeitquelle.ts";
const WIDGET_DATEIEN = `src/ui/widgets/**/*.${ENDUNGEN}`;
const MONAT_MODUL = "src/utils/month.ts";
const ERGEBNIS_MODUL = "src/utils/ergebnis.ts";
const SPEICHER_FASSADE = {
  fassade: "src/store/eingang.js",
  speicher: [
    { datei: "src/store/pg.js", fabrik: "makePgStore" },
  ],
  dazu: [
    { datei: "src/kundendaten/eingang.ts", fabrik: "macheKundendaten" },
    { datei: "src/anrufdaten/eingang.ts", fabrik: "macheAnrufdaten" },
    { datei: "src/anrufdaten/anruf-anlegen.ts", fabrik: "macheAnrufAnlegen" },
    { datei: "src/nummern/eingang.ts", fabrik: "macheNummerndaten" },
    { datei: "src/consult/eingang.ts", fabrik: "macheRueckfragedaten" },
    { datei: "src/posteingang/eingang.ts", fabrik: "machePosteingangsdaten" },
    { datei: "src/billing/abrechnungsdaten.ts", fabrik: "macheAbrechnungsdaten" },
    { datei: "src/betrieb/eingang.ts", fabrik: "macheBetriebsdaten" },
  ],
};
const ABLEHNUNGS_TABELLE = {
  datei: "src/i18n/mcp-denial-texts.ts",
  tabelle: "MCP_DENIAL_TEXTS",
  sprache: "en",
};
export const TESTREGELN_DATEI = new URL("./tools/eslint-rules/tests.js", import.meta.url);
const SELBSTPRUEFUNG_BESTAND = "tools/basis/selbstpruefung.json";
const FESTER_IMPORTPFAD_BESTAND = "tools/basis/fester-importpfad.json";
const SPEICHER_ATTRAPPE_BESTAND = "tools/basis/keine-speicher-attrappe.json";
const ECHT_WARTEN_BESTAND = "tools/basis/echte-wartezeiten.json";
const WACKEL_MUSTER_BESTAND = "tools/basis/wackel-muster.json";
const WANDUHR_OBERGRENZE_AUSNAHMEN = {
  "test/ausfallproben/ausfallprobe-deploy-bei-anruf-meldet-gruen-oder-rot.test.js": 1,
  "test/ausfallproben/ausfallprobe-elevenlabs-langsam-meldet-gruen-oder-rot.test.js": 1,
  "test/ausfallproben/ausfallprobe-instanz-tod-meldet-gruen-oder-rot.test.js": 1,
  "test/ausfallproben/ausfallprobe-meldet-gruen-oder-rot-und-bleibt-lokal.test.js": 1,
  "test/ausfallproben/ausfallprobe-postgres-neustart-meldet-gruen-oder-rot.test.js": 1,
};
const hermesRegeln = (await import(HERMES_REGELN_DATEI.href)).default;
const hermesBloecke = [
  {
    name: "hermes",
    plugins: { hermes: hermesRegeln },
    rules: {
      "hermes/keine-kommentare": "error",
    },
  },
  {
    name: "hermes-tests",
    files: ["test/**"],
    rules: {
      "hermes/kein-quelltext-als-text": ["error", { bestand: QUELLTEXT_BESTAND }],
    },
  },
  {
    name: "hermes-modulweite-sammlung",
    files: [
      ...["src/elevenlabs", "src/telephony", "src/routes", "src/mcp/routen", "src/kundenkonto/routen", "src/nummern", "src/anrufe", "src/begriffe"].map((ordner) => `${ordner}/**/*.${ENDUNGEN}`),
      `src/utils/ergebnis-oder-null.${ENDUNGEN}`,
      "src/kundenkonto/request-tenant.ts",
    ],
    rules: { "hermes/modulweite-sammlung": ["error", { bestand: MODULWEITE_SAMMLUNG_BESTAND }] },
  },
  {
    name: "hermes-wort-nur-in",
    files: [QUELL_DATEIEN],
    rules: { "hermes/wort-nur-in": ["error", ...WORT_NUR_IN] },
  },
  {
    name: "hermes-wort-nur-in-web",
    files: ["apps/web/src/**/*.js"],
    rules: { "hermes/wort-nur-in": ["error", ...WEB_WORT_NUR_IN] },
  },
  {
    name: "hermes-wort-nur-in-wahlskripte",
    files: [`scripts/el-nummern-registrierung.${ENDUNGEN_OHNE_JS}`, `scripts/push-elevenlabs.${ENDUNGEN_OHNE_JS}`],
    rules: { "hermes/wort-nur-in": ["error", ...WAHLSKRIPT_WORT_NUR_IN] },
  },
  {
    name: "hermes-wort-nur-in-geheimnis-skripte",
    files: [`scripts/iel-geheimnisse*.${ENDUNGEN_OHNE_JS}`],
    rules: { "hermes/wort-nur-in": ["error", ...GEHEIMNIS_SKRIPT_WORT_NUR_IN] },
  },
  {
    name: "hermes-steuerung-ueber-meldung",
    files: [QUELL_DATEIEN],
    rules: { "hermes/keine-steuerung-ueber-meldung": ["error", ...STEUERUNG_AUSNAHMEN] },
  },
  {
    name: "hermes-erster-import",
    files: [`src/server.${ENDUNGEN}`, `src/mcp-server.${ENDUNGEN}`],
    rules: { "hermes/erster-import": ["error", { quelle: PROZESS_WAECHTER }] },
  },
  {
    name: "hermes-ablehnungsgruende",
    files: [`src/anrufe/outbound-gates.${ENDUNGEN}`],
    rules: { "hermes/ablehnungsgruende": ["error", ABLEHNUNGS_TABELLE] },
  },
  {
    name: "hermes-anruf-felder-nur-in",
    files: [QUELL_DATEIEN],
    rules: { "hermes/anruf-felder-nur-in": ["error", ANRUF_FELDER_NUR_IN] },
  },
  {
    name: "hermes-speicher-fassade",
    files: [QUELL_DATEIEN],
    rules: { "hermes/speicher-fassade": ["error", SPEICHER_FASSADE] },
  },
  {
    name: "hermes-status-aus-http",
    files: [QUELL_DATEIEN],
    rules: { "hermes/status-aus-http": ["error", { quelle: STATUS_MODUL }] },
  },
  {
    name: "hermes-zeiteinheiten-aus-timer",
    files: [QUELL_DATEIEN],
    ignores: ["src/ui/widgets/**"],
    rules: { "hermes/zeiteinheiten-aus-timer": ["error", { quelle: ZEIT_MODUL }] },
  },
  {
    name: "hermes-widget-zeiteinheiten-aus-timer",
    files: [WIDGET_DATEIEN],
    ignores: ["src/ui/widgets/gemeinsam/fluegel-animation.ts"],
    rules: { "hermes/zeiteinheiten-aus-timer": ["error", { quelle: WIDGET_ZEITQUELLE }] },
  },
  {
    name: "hermes-uhr-nur-aus-zeitquelle",
    files: [QUELL_DATEIEN],
    ignores: ["src/ui/widgets/**"],
    rules: { "hermes/uhr-nur-aus-zeitquelle": ["error", { quelle: ZEITQUELLE_MODUL }] },
  },
  {
    name: "hermes-widget-uhr-nur-aus-zeitquelle",
    files: [WIDGET_DATEIEN],
    ignores: ["src/ui/widgets/gemeinsam/fluegel-animation.ts"],
    rules: { "hermes/uhr-nur-aus-zeitquelle": ["error", { quelle: WIDGET_ZEITQUELLE }] },
  },
  {
    name: "hermes-monatsrechnung-aus-month",
    files: [QUELL_DATEIEN],
    rules: { "hermes/monatsrechnung-aus-month": ["error", { quelle: MONAT_MODUL }] },
  },
  {
    name: "hermes-ergebnis-nur-aus-helfer",
    files: [`src/**/*.${TS_ENDUNGEN}`],
    rules: { "hermes/ergebnis-nur-aus-helfer": ["error", { quelle: ERGEBNIS_MODUL }] },
  },
  {
    name: "hermes-eingabe-nur-mit-schema",
    files: [QUELL_DATEIEN],
    rules: { "hermes/eingabe-nur-mit-schema": "error" },
  },
  {
    name: "hermes-eingabe-nur-mit-schema-nutzlast",
    files: [
      "src/telephony/adapters/telnyx/{webhook-events,speak-events}.ts",
      "src/billing/webhook.ts",
      "src/elevenlabs/inbound-initiation.ts",
    ],
    rules: { "hermes/eingabe-nur-mit-schema": ["error", { nutzlast: true }] },
  },
  {
    name: "hermes-config-pfade",
    files: [`scripts/**/*.${ENDUNGEN}`],
    ignores: KONFIG_SKRIPTE_MIT_BLATT,
    rules: {
      "hermes/config-pfade": [
        "error",
        { ...KONFIG_TABELLE, gruppen: KONFIG_GRUPPEN, blattPflicht: false },
      ],
    },
  },
  {
    name: "hermes-config-pfade-mit-blatt",
    files: KONFIG_SKRIPTE_MIT_BLATT,
    rules: { "hermes/config-pfade": ["error", { ...KONFIG_TABELLE, gruppen: KONFIG_GRUPPEN }] },
  },
];
const testRegeln = (await import(TESTREGELN_DATEI.href)).default;
const ZEITGLIEDER_MELDUNG =
  "Echte Wartezeit in Tests ist gesperrt. Erlaubt: simulierte Zeit (t.mock.timers, jumpClock aus test/fake-clock.js), auf ein Ereignis warten, Reihenfolge über setImmediate oder queueMicrotask, Frist über die Option timeout von node:test oder spawn. echtWarten aus test/echt-warten.js gilt nur noch für den Altbestand in tools/basis/echte-wartezeiten.json.";
const ZEITGLIEDER_EIGENSCHAFTEN = [
  { object: "Atomics", property: "wait", message: ZEITGLIEDER_MELDUNG },
  { object: "globalThis", property: "setTimeout", message: ZEITGLIEDER_MELDUNG },
  { object: "globalThis", property: "setInterval", message: ZEITGLIEDER_MELDUNG },
];
const testRegelBloecke = [
  {
    name: "hermes-testregeln",
    files: ["test/**"],
    plugins: { "hermes-tests": testRegeln },
    rules: {
      "hermes-tests/keine-selbstpruefung": ["error", { bestand: SELBSTPRUEFUNG_BESTAND }],
      "hermes-tests/fester-importpfad": ["error", { bestand: FESTER_IMPORTPFAD_BESTAND }],
      "hermes-tests/keine-selbstaufruf": "error",
      "hermes-tests/keine-speicher-attrappe": ["error", { bestand: SPEICHER_ATTRAPPE_BESTAND }],
      "hermes-tests/testdatei-im-bereich": "error",
      "hermes-tests/kein-echt-warten": ["error", { bestand: ECHT_WARTEN_BESTAND, meldung: ZEITGLIEDER_MELDUNG }],
      "hermes-tests/kein-wackel-muster": ["error", { bestand: WACKEL_MUSTER_BESTAND }],
      "hermes-tests/keine-wanduhr-obergrenze": ["error", { ausnahmen: WANDUHR_OBERGRENZE_AUSNAHMEN }],
    },
  },
  {
    name: "hermes-anfrage-frist-produkt",
    files: [QUELL_DATEIEN],
    plugins: { "hermes-tests": testRegeln },
    rules: {
      "hermes-tests/anfrage-mit-frist": "error",
    },
  },
];

const demeterChainSelector =
  "MemberExpression MemberExpression MemberExpression MemberExpression";
const ZEITGLIEDER_MODULE = ["node:timers", "timers", "node:timers/promises", "timers/promises"];
const UHR_IMPORT_PFADE = ZEITGLIEDER_MODULE.map((name) => ({ name, message: UHR_MELDUNG }));
const UHR_IMPORT_MUSTER = {
  regex: "(^|/)utils/(timer|uhr-warten|eingang)(\\.(js|ts))?$",
  importNames: ["sleep", "defaultSetTimer"],
  message: UHR_MELDUNG,
};
const FACHLOGIK_NETZ_MUSTER = {
  regex: "(^|/)utils/eingang(\\.(js|ts))?$",
  importNames: ["anfrage"],
  message:
    "Fachlogik der Anrufbereiche rechnet nur und geht nicht ins Netz: `anfrage` gehört in eine Datei außerhalb der Listen fachlogik in tools/bausteine.json, die das Ergebnis an die Fachlogik übergibt.",
};
const FACHLOGIK_BAUSTEINE = ["anrufe", "telefonie", "elevenlabs", "begriffe"];
const BAUSTEINKARTE = JSON.parse(readFileSync(new URL("./tools/bausteine.json", import.meta.url), "utf8"));
const FACHLOGIK_LISTEN = BAUSTEINKARTE.bausteine.filter(({ baustein }) => FACHLOGIK_BAUSTEINE.includes(baustein));
const FACHLOGIK_MUSTER = FACHLOGIK_LISTEN.flatMap(({ fachlogik }) => fachlogik.map((muster) => new RegExp(muster)));
const FACHLOGIK_DATEIEN = quellDateienIn("src/").filter((datei) => FACHLOGIK_MUSTER.some((muster) => muster.test(datei)));
const demeterChainMessage =
  "Aufrufkette zu tief (mehr als 4 verkettete Zugriffe) - Gesetz von Demeter (G36). Leg das Zwischenergebnis in eine benannte Variable oder in eine kleine Funktion.";
const demeterRegel = { selector: demeterChainSelector, message: demeterChainMessage };
const UHR_TESTS_MELDUNG =
  "Echte Uhr in Tests ist gesperrt (Date.now, performance.now, new Date() ohne Argument, process.hrtime). Erlaubt: die gemeinsame Uhr aus test/fake-clock.js oder t.mock.timers, ein fester Zeitwert wie new Date(\"2026-01-01\"), oder auf ein Ereignis warten.";
const UHR_TESTS_BESTAND = SELBSTPRUEFUNG.uhrTestsBestand;
const TEST_SYNTAX_REGELN = [
  {
    selector: demeterChainSelector,
    message: demeterChainMessage,
  },
  {
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.property.name='skip'][callee.object.name=/^(test|it|describe)$/]",
    message: "uebersprungener Test (test.skip/it.skip/describe.skip) - T4, G4. Entferne den Test oder repariere ihn, überspringe ihn nie.",
  },
  {
    selector: "Property[key.name='skip'][value.value=true]",
    message: "uebersprungener Test ({ skip: true }) - T4, G4. Entferne den Test oder repariere ihn, überspringe ihn nie.",
  },
];
const HANDLER_EXPORT_SELECTOR = [
  "ExportNamedDeclaration > FunctionDeclaration[id.name=/Handler$/]",
  "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator[id.name=/Handler$/]",
  "ExportNamedDeclaration > ClassDeclaration[id.name=/Handler$/]",
  "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > :matches(ObjectPattern, ArrayPattern) Identifier[name=/Handler$/]:not(Property > Identifier.key, AssignmentPattern > Identifier.right)",
  "ExportDefaultDeclaration > FunctionDeclaration[id.name=/Handler$/]",
  "ExportDefaultDeclaration > ClassDeclaration[id.name=/Handler$/]",
  "ExportDefaultDeclaration > Identifier[name=/Handler$/]",
  "ExportSpecifier[local.name=/Handler$/]",
  "ExportAllDeclaration[exported.name=/Handler$/]",
  "ExportAllDeclaration[exported.value=/Handler$/]",
  "ExportDefaultDeclaration > :matches(FunctionExpression, ClassExpression)[id.name=/Handler$/]",
  "ExportSpecifier[exported.name=/Handler$/]",
  "ExportSpecifier[exported.value=/Handler$/]",
].join(", ");
const ROUTER_FORM_MELDUNG =
  "Eine Route steht in Router-Form: `export function make<Name>Routes(…)` gibt einen `Router()` zurück (Muster: `src/routes/api-billing.ts`); Eingabe prüfst du mit einem Schema über den Helfer in `src/routes/_validation`.";
const CENT_SCHREIBSTELLEN = [`src/store/pg.${ENDUNGEN}`];
const CENT_REGELN = [
  {
    selector:
      'AssignmentExpression[left.property.name="costCents"]:not(FunctionDeclaration[id.name=/^(bookCents|applyCreditCents)$/] AssignmentExpression)',
    message:
      "Cent-Stände schreiben nur bookCents und applyCreditCents; die Gate-Achse hat genau zwei Kanten (KV2-8).",
  },
  {
    selector:
      'UpdateExpression[argument.property.name="costCents"]:not(FunctionDeclaration[id.name=/^(bookCents|applyCreditCents)$/] UpdateExpression)',
    message:
      "Cent-Stände schreiben nur bookCents und applyCreditCents; die Gate-Achse hat genau zwei Kanten (KV2-8).",
  },
];
const ROUTE_REGELN = [{ selector: HANDLER_EXPORT_SELECTOR, message: ROUTER_FORM_MELDUNG }];
const dateiBloecke = [
  {
    name: "rueckfrage-auditor",
    files: [`src/server.${ENDUNGEN}`, `src/app.${ENDUNGEN}`],
    rules: {
      "no-restricted-syntax": [
        "error",
        demeterRegel,
        {
          selector:
            'VariableDeclarator[id.name="durableAuditFor"]:not(:has(CallExpression[callee.name="makeDurableAudit"] Property[key.name="tenantId"]))',
          message:
            "durableAuditFor wird über makeDurableAudit mit tenantId gebaut, damit die Rückfrage-Spur dauerhaft und je Mandant geschrieben wird (P3-7).",
        },
        {
          selector:
            'CallExpression[callee.name="makeElevenLabsWebhookRoutes"]:not(:has(Property[key.name="auditFor"][value.name="durableAuditFor"]))',
          message: "Die Rückfrage-Route bekommt durableAuditFor als auditFor (P3-7).",
        },
      ],
    },
  },
  {
    name: "cent-schreibstellen",
    files: SPEICHER_QUELLEN,
    ignores: CENT_SCHREIBSTELLEN,
    rules: {
      "no-restricted-syntax": ["error", demeterRegel, ...CENT_REGELN],
    },
  },
  {
    name: "kundenkontext-nur-in-der-transaktion",
    files: [...SPEICHER_QUELLEN, `src/db/**/*.${ENDUNGEN}`],
    plugins: { "hermes-kontext": { rules: { "nur-in-der-transaktion": builtinRules.get("no-restricted-syntax") } } },
    rules: {
      "hermes-kontext/nur-in-der-transaktion": [
        "error",
        ...["Literal[value=/app.current_tenant.*,\\s*false/]", "TemplateElement[value.raw=/app.current_tenant.*,\\s*false/]"].map((selector) => ({
          selector,
          message:
            "Der Kundenkontext gilt nur innerhalb der Transaktion: set_config('app.current_tenant', …, true) nach BEGIN (imMandantenArbeit), nie für die ganze Sitzung.",
        })),
      ],
    },
  },
  {
    name: "transaktion-nur-ueber-die-hilfe",
    files: [...SPEICHER_ORDNER, "kundenkonto", "elevenlabs"].map((baustein) => `src/${baustein}/**/*.${ENDUNGEN}`),
    plugins: { "hermes-transaktion": { rules: { "nur-ueber-die-hilfe": builtinRules.get("no-restricted-syntax") } } },
    rules: {
      "hermes-transaktion/nur-ueber-die-hilfe": [
        "error",
        ...["Literal[value=/^\\s*(BEGIN|START\\s+TRANSACTION)\\b/i]", "TemplateElement[value.raw=/^\\s*(BEGIN|START\\s+TRANSACTION)\\b/i]"].map((selector) => ({
          selector,
          message:
            "Kein BEGIN von Hand: imMandantenArbeit oder inTransaktion, oder inEigenerTransaktion mit Grund (src/db/im-mandanten-arbeit.ts). Das COMMIT von Hand würde sonst einen offenen Schritt vorzeitig speichern.",
        })),
      ],
    },
  },
  {
    name: "speicher-ohne-kopie",
    files: SPEICHER_QUELLEN,
    plugins: { "hermes-speicher": { rules: { "ohne-kopie": builtinRules.get("no-restricted-syntax") } } },
    rules: {
      "hermes-speicher/ohne-kopie": [
        "error",
        {
          selector: "Identifier[name=/^(hydrate\\w*|save|flush\\w*|flushChain|einreihen|drainFlushes|letzterFlushGelungen|lastFlushError|load|requireState|zustandNachladen)$/]",
          message: "Die Datenbank ist der einzige Ort für Kundendaten: kein Gesamtstand im Speicher, kein Sammelschreiben (#8330).",
        },
      ],
    },
  },
  {
    name: "route-in-router-form",
    files: [`src/routes/**/*.${ENDUNGEN}`, `src/anrufe/routen/**/*.${ENDUNGEN}`, `src/mcp/routen/**/*.${ENDUNGEN}`, `src/kundenkonto/routen/**/*.${ENDUNGEN}`, "src/kundenkonto/request-tenant.ts"],
    rules: {
      "no-restricted-syntax": ["error", demeterRegel, ...ROUTE_REGELN],
    },
  },
];
const TS_ORDNER = "{src,test,tools,scripts}";
const TS_DATEIEN = [`${TS_ORDNER}/**/*.${TS_ENDUNGEN}`];
const TS_DEKLARATIONEN = [`${TS_ORDNER}/**/*.d.${TS_ENDUNGEN}`];
const UNGENUTZT_OPTIONEN = {
  vars: "all",
  args: "after-used",
  caughtErrors: "all",
  ignoreRestSiblings: false,
  ignoreClassWithStaticInitBlock: false,
  ignoreUsingDeclarations: false,
  reportUsedIgnorePattern: false,
};
const DEKLARATION_MELDUNG =
  "Eine eigene Typdeklaration behauptet Typen, ohne sie zu prüfen, wie ein as in anderer Form. Den Nachbarn selbst typisieren oder den Wert an der Grenze prüfen.";
const TYPWAECHTER_MELDUNG =
  "Ein Typwächter (wert is T, asserts wert is T, asserts wert) behauptet dem Typprüfer einen Typ, den niemand prüft, wie ein as in anderer Form. Den Wert an der Grenze prüfen und den geprüften Typ zurückgeben.";
const typenRegeln = { rules: { "keine-typwaechter": builtinRules.get("no-restricted-syntax") } };
const TS_VORGABEN = [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked];
const tsBloecke = [
  ...TS_VORGABEN.map((vorgabe) => ({ ...vorgabe, files: TS_DATEIEN })),
  {
    name: "typescript-sperrregeln",
    files: TS_DATEIEN,
    plugins: { "hermes-typen": typenRegeln },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "hermes-typen/keine-typwaechter": ["error", { selector: "TSTypePredicate", message: TYPWAECHTER_MELDUNG }],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-check": true, "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true },
      ],
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          ignoreVoid: false,
          allowForKnownSafeCalls: [
            { from: "package", package: "node:test", name: ["test", "describe", "it", "suite"] },
          ],
        },
      ],
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/no-unused-vars": ["error", UNGENUTZT_OPTIONEN],
      "no-unreachable": "error",
    },
  },
];

export default [
  {
    ignores: [
      "node_modules/**",
      ".npm-cache/**",
      "coverage/**",
      "data/**",
      ".claude/workflows/runs/**",
      ".claude/worktrees/**",
      "**/dist/**",
      "**/dist-*/**",
      "**/build/**",
      "**/out/**",
      "**/.astro/**",
    ],
  },
  js.configs.recommended,
  {
    name: "meldungen-mit-absicht-und-weg",
    files: [...TS_DATEIEN, "**/*.{js,mjs,cjs}"],
    plugins: { hermes: hermesRegeln },
    processor: "hermes/meldungen",
  },
  {
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: "error",
    },
    plugins: {
      sonarjs,
      unicorn: unicornPlugin,
    },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node },
      parser: espree,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    rules: {
      "no-unused-vars": ["warn", UNGENUTZT_OPTIONEN],
      "no-console": "off",
      "no-empty": ["warn", { allowEmptyCatch: true }],
      "no-constant-condition": ["error", { checkLoops: false }],
      "no-useless-assignment": "warn",
      "no-regex-spaces": "warn",

      "no-unreachable": "error",

      "max-params": ["error", { max: 3 }],

      "max-depth": ["error", { max: 4 }],

      "max-lines-per-function": [
        "error",
        { max: 100, skipBlankLines: true, skipComments: true },
      ],

      complexity: ["error", { max: 10 }],

      "no-magic-numbers": [
        "error",
        {
          ignore: [0, 1, -1],
          ignoreArrayIndexes: true,
          enforceConst: true,
          detectObjects: false,
        },
      ],

      "no-negated-condition": "error",

      "no-param-reassign": ["error", { props: true }],

      "no-useless-constructor": "error",

      "id-length": ["error", { min: 2, exceptions: ["i", "j", "k"] }],

      "no-restricted-properties": ["error", PROCESS_ENV_REGEL],

      "no-restricted-syntax": [
        "error",
        {
          selector: demeterChainSelector,
          message: demeterChainMessage,
        },
      ],

      "sonarjs/no-commented-code": "error",

      "unicorn/error-message": "error",
    },
  },
  ...tsBloecke,
  {
    name: "zustand-parameter-state",
    files: [`src/store/zustand/**/*.${ENDUNGEN}`],
    rules: {
      "no-param-reassign": ["error", { props: true, ignorePropertyModificationsFor: ["state", "tenant"] }],
    },
  },
  {
    files: ["apps/web/**/*.js"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ["src/config.ts"],
    rules: {
      "no-restricted-properties": "off",
    },
  },
  {
    name: "ci-skripte-runner-umgebung",
    files: ["scripts/ci/**"],
    rules: {
      "no-restricted-properties": "off",
    },
  },
  {
    files: ["test/**"],
    rules: {
      "no-restricted-properties": "off",
      "no-magic-numbers": "off",
      "id-length": "off",
    },
  },
  {
    files: ["test/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...TEST_SYNTAX_REGELN,
      ],
    },
  },
  {
    name: "zeitglieder-in-tests",
    files: ["test/**"],
    ignores: ["test/echt-warten.js", "test/gemeinsam/testgruppe.mjs", "test/gemeinsam/ppid-waechter.mjs", ...Object.keys(zeitgliederBestand)],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "setTimeout", message: ZEITGLIEDER_MELDUNG },
        { name: "setInterval", message: ZEITGLIEDER_MELDUNG },
      ],
      "no-restricted-imports": [
        "error",
        { paths: ZEITGLIEDER_MODULE.map((name) => ({ name, message: ZEITGLIEDER_MELDUNG })) },
      ],
      "no-restricted-properties": [
        "error",
        ...ZEITGLIEDER_EIGENSCHAFTEN,
      ],
    },
  },
  {
    name: "uhr-in-tests",
    files: [`test/**/*.${ENDUNGEN}`],
    ignores: ["test/echt-warten.js", "test/gemeinsam/testgruppe.mjs", "test/gemeinsam/ppid-waechter.mjs", ...UHR_TESTS_BESTAND],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...TEST_SYNTAX_REGELN,
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: UHR_TESTS_MELDUNG },
        { selector: "MemberExpression[object.property.name='performance'][property.name='now']", message: UHR_TESTS_MELDUNG },
      ],
      "no-restricted-properties": [
        "error",
        ...ZEITGLIEDER_EIGENSCHAFTEN,
        { object: "Date", property: "now", message: UHR_TESTS_MELDUNG },
        { object: "performance", property: "now", message: UHR_TESTS_MELDUNG },
        { object: "process", property: "hrtime", message: UHR_TESTS_MELDUNG },
      ],
    },
  },
  {
    name: "uhr-als-wert",
    files: [
      `src/telephony/**/*.${ENDUNGEN}`,
      `src/elevenlabs/**/*.${ENDUNGEN}`,
      `src/anrufe/**/*.${ENDUNGEN}`,
      `src/begriffe/**/*.${ENDUNGEN}`,
      `src/utils/ergebnis-oder-null.${ENDUNGEN}`,
      `src/nummern/provisioning-geo.${ENDUNGEN}`,
    ],
    ignores: UHR_BESTAND,
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "setTimeout", message: UHR_MELDUNG },
        { name: "setInterval", message: UHR_MELDUNG },
        { name: "setImmediate", message: UHR_MELDUNG },
      ],
      "no-restricted-imports": ["error", { paths: UHR_IMPORT_PFADE, patterns: [UHR_IMPORT_MUSTER] }],
      "no-restricted-syntax": [
        "error",
        { selector: demeterChainSelector, message: demeterChainMessage },
        UHR_DATUM_REGEL,
      ],
      "no-restricted-properties": [
        "error",
        PROCESS_ENV_REGEL,
        { object: "Date", property: "now", message: UHR_MELDUNG },
        { object: "performance", property: "now", message: UHR_MELDUNG },
        { object: "process", property: "hrtime", message: UHR_MELDUNG },
        { object: "globalThis", property: "setImmediate", message: UHR_MELDUNG },
        { object: "globalThis", property: "setTimeout", message: UHR_MELDUNG },
        { object: "globalThis", property: "setInterval", message: UHR_MELDUNG },
      ],
    },
  },
  {
    name: "fachlogik-ohne-netz-und-uhr",
    files: FACHLOGIK_DATEIEN,
    rules: {
      "no-restricted-imports": ["error", { paths: UHR_IMPORT_PFADE, patterns: [UHR_IMPORT_MUSTER, FACHLOGIK_NETZ_MUSTER] }],
    },
  },
  ...dateiBloecke,
  ...hermesBloecke,
  ...testRegelBloecke,
  {
    name: "uhr-als-wert-quellen",
    files: [...UHR_QUELLEN_ORDNER.map((ordner) => `src/${ordner}/**/*.${ENDUNGEN}`), "src/kundenkonto/request-tenant.ts"],
    ignores: UHR_QUELLEN_BESTAND,
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "setTimeout", message: UHR_MELDUNG },
        { name: "setInterval", message: UHR_MELDUNG },
        { name: "setImmediate", message: UHR_MELDUNG },
      ],
      "no-restricted-imports": ["error", { paths: UHR_IMPORT_PFADE, patterns: [UHR_IMPORT_MUSTER] }],
      "no-restricted-syntax": ["error", demeterRegel, UHR_DATUM_REGEL],
      "no-restricted-properties": [
        "error",
        PROCESS_ENV_REGEL,
        { object: "Date", property: "now", message: UHR_MELDUNG },
        { object: "performance", property: "now", message: UHR_MELDUNG },
        { object: "process", property: "hrtime", message: UHR_MELDUNG },
        { object: "globalThis", property: "setImmediate", message: UHR_MELDUNG },
        { object: "globalThis", property: "setTimeout", message: UHR_MELDUNG },
        { object: "globalThis", property: "setInterval", message: UHR_MELDUNG },
      ],
    },
  },
  {
    name: "uhr-als-wert-quellen-store",
    files: SPEICHER_QUELLEN,
    ignores: [...UHR_QUELLEN_BESTAND, ...CENT_SCHREIBSTELLEN],
    rules: { "no-restricted-syntax": ["error", demeterRegel, ...CENT_REGELN, UHR_DATUM_REGEL] },
  },
  {
    name: "uhr-als-wert-quellen-routen",
    files: [`src/routes/**/*.${ENDUNGEN}`, `src/anrufe/routen/**/*.${ENDUNGEN}`, `src/mcp/routen/**/*.${ENDUNGEN}`, `src/kundenkonto/routen/**/*.${ENDUNGEN}`, "src/kundenkonto/request-tenant.ts"],
    ignores: UHR_QUELLEN_BESTAND,
    rules: { "no-restricted-syntax": ["error", demeterRegel, ...ROUTE_REGELN, UHR_DATUM_REGEL] },
  },
  {
    name: "keine-eigenen-typdeklarationen",
    files: TS_DEKLARATIONEN,
    rules: { "no-restricted-syntax": ["error", { selector: "Program", message: DEKLARATION_MELDUNG }] },
  },
];
