import {
  ANTHROPIC_SCHLUESSEL_BEISPIEL,
  EL_OUTBOUND_AGENT_ID_BEISPIEL,
  EL_OUTBOUND_SCHLUESSEL_BEISPIEL,
  PROBE_TELNYX_SCHLUESSEL,
  STRIPE_SIGNATUR_GEHEIMNIS,
  STRIPE_START_TEST_SCHLUESSEL,
  TELNYX_TRUNK_SCHLUESSEL,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";

export const PFLICHT_IN_JEDER_UMGEBUNG = Object.freeze([
  "DATABASE_URL",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
]);

export const PFLICHT_NUR_STAGING = Object.freeze([
  "TELNYX_API_KEY",
  "TELNYX_PUBLIC_KEY",
  "TELNYX_CONNECTION_ID",
  "ELEVENLABS_API_KEY",
  "ELEVENLABS_AGENT_ID",
  "SESSION_SECRET",
]);

export const PFLICHT_PRODUKTION_UND_STAGING = Object.freeze(["MINUTEN_STARTER", "MINUTEN_BESTAND_STARTER", "MINUTEN_PLUS", "MINUTEN_PRO"]);

export const PFLICHT_SCHLUESSEL_GESETZT = Object.freeze({
  MINUTEN_STARTER: "25",
  MINUTEN_BESTAND_STARTER: "30",
  MINUTEN_PLUS: "60",
  MINUTEN_PRO: "120",
  ANTHROPIC_API_KEY: ANTHROPIC_SCHLUESSEL_BEISPIEL,
  STRIPE_SECRET_KEY: STRIPE_START_TEST_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_SIGNATUR_GEHEIMNIS,
  TELNYX_API_KEY: PROBE_TELNYX_SCHLUESSEL,
  TELNYX_PUBLIC_KEY: TELNYX_TRUNK_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "verbindung-erfunden-pflichtpruefung",
  ELEVENLABS_API_KEY: EL_OUTBOUND_SCHLUESSEL_BEISPIEL,
  ELEVENLABS_AGENT_ID: EL_OUTBOUND_AGENT_ID_BEISPIEL,
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
});

export const PFLICHT_UMGEBUNG_GESETZT = Object.freeze({
  ...PFLICHT_SCHLUESSEL_GESETZT,
  DATABASE_URL: "postgres://pflichtpruefung.invalid/hermes",
});

export function mitUmgebung(werte, aufgabe) {
  const gesichert = {};
  for (const name of Object.keys(werte)) gesichert[name] = process.env[name];
  const setzen = (quelle) => {
    for (const [name, wert] of Object.entries(quelle)) {
      if (wert === undefined) delete process.env[name];
      else process.env[name] = wert;
    }
  };
  setzen(werte);
  try {
    return aufgabe();
  } finally {
    setzen(gesichert);
  }
}

const KONFIG_FELD_ZU_NAME = Object.freeze({
  databaseUrl: "DATABASE_URL",
  stripeSecretKey: "STRIPE_SECRET_KEY",
  stripeWebhookSecret: "STRIPE_WEBHOOK_SECRET",
});

function umgebungZurKonfiguration(ueberschreibung) {
  const umgebung = { ...PFLICHT_UMGEBUNG_GESETZT };
  for (const [feld, name] of Object.entries(KONFIG_FELD_ZU_NAME)) {
    if (feld in ueberschreibung) umgebung[name] = String(ueberschreibung[feld] ?? "");
  }
  const elevenLabsUmgebung = ueberschreibung.elevenLabsOutbound?.environment;
  if (elevenLabsUmgebung !== undefined) umgebung.ELEVENLABS_ENVIRONMENT = elevenLabsUmgebung;
  return umgebung;
}

export function mitPflichtwertenInDerUmgebung(withConfigOverrides) {
  return (ueberschreibung, aufgabe) =>
    mitUmgebung(umgebungZurKonfiguration(ueberschreibung), () => withConfigOverrides(ueberschreibung, aufgabe));
}
