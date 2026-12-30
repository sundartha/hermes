import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { argv, exit } from "node:process";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

const AUSWAHL = Object.freeze({
  telnyx: {
    operationen: [
      ["get", "/texml/Accounts/{account_sid}/Calls/{call_sid}"],
      ["post", "/texml/Accounts/{account_sid}/Calls/{call_sid}"],
      ["post", "/calls"],
      ["get", "/calls/{call_control_id}"],
      ["post", "/calls/{call_control_id}/actions/hangup"],
      ["post", "/calls/{call_control_id}/actions/playback_start"],
      ["post", "/calls/{call_control_id}/actions/bridge"],
      ["get", "/available_phone_numbers"],
      ["get", "/number_orders"],
      ["post", "/number_orders"],
      ["get", "/phone_numbers"],
      ["delete", "/phone_numbers/{id}"],
      ["get", "/detail_records"],
      ["get", "/invoices"],
      ["post", "/messages"],
    ],
    webhooks: [
      "callInitiated",
      "callAnswered",
      "callHangup",
      "callCost",
      "callPlaybackEnded",
      "TexmlCallCompletedWebhook",
      "TexmlCallAnsweredWebhook",
    ],
    schemas: [],
  },
  elevenlabs: {
    operationen: [
      ["post", "/v1/text-to-speech/{voice_id}/stream"],
      ["get", "/v1/convai/conversations"],
      ["get", "/v1/convai/conversations/{conversation_id}"],
      ["delete", "/v1/convai/conversations/{conversation_id}"],
      ["get", "/v1/convai/phone-numbers"],
      ["post", "/v1/convai/phone-numbers"],
      ["get", "/v1/convai/phone-numbers/{phone_number_id}"],
      ["patch", "/v1/convai/phone-numbers/{phone_number_id}"],
      ["delete", "/v1/convai/phone-numbers/{phone_number_id}"],
      ["post", "/v1/convai/sip-trunk/outbound-call"],
      ["get", "/v1/convai/settings"],
      ["get", "/v1/convai/secrets"],
      ["post", "/v1/convai/secrets"],
      ["patch", "/v1/convai/secrets/{secret_id}"],
      ["get", "/v1/convai/agents/{agent_id}"],
      ["patch", "/v1/convai/agents/{agent_id}"],
    ],
    webhooks: [],
    schemas: [],
  },
  stripe: {
    operationen: [
      ["post", "/v1/customers"],
      ["post", "/v1/customers/{customer}"],
      ["get", "/v1/checkout/sessions"],
      ["post", "/v1/checkout/sessions"],
      ["get", "/v1/checkout/sessions/{session}"],
      ["post", "/v1/checkout/sessions/{session}"],
      ["post", "/v1/checkout/sessions/{session}/expire"],
      ["get", "/v1/subscriptions"],
      ["get", "/v1/subscriptions/{subscription_exposed_id}"],
      ["post", "/v1/subscriptions/{subscription_exposed_id}"],
      ["post", "/v1/subscription_schedules"],
      ["post", "/v1/subscription_schedules/{schedule}"],
      ["post", "/v1/subscription_schedules/{schedule}/release"],
      ["get", "/v1/invoices"],
      ["post", "/v1/invoices"],
      ["get", "/v1/invoices/{invoice}"],
      ["post", "/v1/invoices/create_preview"],
      ["post", "/v1/invoices/{invoice}/void"],
      ["post", "/v1/invoices/{invoice}/pay"],
      ["post", "/v1/invoices/{invoice}/finalize"],
      ["post", "/v1/invoiceitems"],
      ["post", "/v1/setup_intents"],
      ["get", "/v1/setup_intents/{intent}"],
      ["post", "/v1/setup_intents/{intent}/confirm"],
      ["post", "/v1/payment_intents/{intent}/confirm"],
      ["get", "/v1/events"],
      ["get", "/v1/payment_methods/{payment_method}"],
      ["get", "/v1/prices/{price}"],
    ],
    webhooks: [],
    schemas: ["event", "checkout.session"],
  },
  workos: {
    operationen: [
      ["get", "/user_management/authorize"],
      ["post", "/user_management/authenticate"],
      ["get", "/user_management/sessions/logout"],
      ["get", "/user_management/users"],
      ["post", "/user_management/users"],
      ["get", "/user_management/users/{id}"],
      ["put", "/user_management/users/{id}"],
      ["get", "/user_management/users/external_id/{external_id}"],
    ],
    webhooks: [],
    schemas: [],
  },
  exa: {
    operationen: [["post", "/search"]],
    webhooks: [],
    schemas: [],
  },
  brevo: {
    operationen: [
      ["post", "/smtp/email"],
      ["get", "/account"],
    ],
    webhooks: [],
    schemas: [],
  },
});

const WEGGELASSEN = new Set(["description", "example", "examples", "default", "title", "summary"]);
const NAMENS_KARTEN = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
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
  "variables",
]);
const WOERTLICH = new Set(["enum", "const", "required", "mapping"]);

const weglassen = (schluessel) => WEGGELASSEN.has(schluessel) || schluessel.startsWith("x-");

function saeubere(wert, alsKarte = false) {
  if (Array.isArray(wert)) return wert.map((eintrag) => saeubere(eintrag));
  if (wert === null || typeof wert !== "object") return wert;
  const ergebnis = {};
  for (const [schluessel, inhalt] of Object.entries(wert)) {
    if (alsKarte) ergebnis[schluessel] = saeubere(inhalt);
    else if (weglassen(schluessel)) continue;
    else if (WOERTLICH.has(schluessel)) ergebnis[schluessel] = inhalt;
    else
      ergebnis[schluessel] = saeubere(
        inhalt,
        NAMENS_KARTEN.has(schluessel) && !Array.isArray(inhalt),
      );
  }
  return ergebnis;
}

const entschluessle = (teil) =>
  decodeURIComponent(teil).replaceAll("~1", "/").replaceAll("~0", "~");

function zeigerTeile(zeiger) {
  const teile = zeiger.replace(/^#\/?/, "").split("/");
  return teile.filter((teil) => teil !== "").map(entschluessle);
}

function lies(dokument, teile) {
  let stelle = dokument;
  for (const teil of teile) {
    if (stelle === null || typeof stelle !== "object" || !(teil in stelle))
      throw new Error(`Verweis ins Leere: /${teile.join("/")}`);
    stelle = stelle[teil];
  }
  return stelle;
}

function setze(ziel, teile, wert) {
  let stelle = ziel;
  for (const teil of teile.slice(0, -1)) {
    stelle[teil] ??= {};
    stelle = stelle[teil];
  }
  stelle[teile.at(-1)] = wert;
}

function sammleVerweise(wert, verweise) {
  if (Array.isArray(wert)) return wert.forEach((eintrag) => sammleVerweise(eintrag, verweise));
  if (wert === null || typeof wert !== "object") return undefined;
  for (const [schluessel, inhalt] of Object.entries(wert)) {
    if (schluessel === "$ref" && typeof inhalt === "string") verweise.push(inhalt);
    else sammleVerweise(inhalt, verweise);
  }
  return undefined;
}

function fuegeHuelleHinzu(original, ausschnitt, start) {
  const offen = [];
  sammleVerweise(start, offen);
  const gesehen = new Set();
  while (offen.length > 0) {
    const verweis = offen.shift();
    if (gesehen.has(verweis)) continue;
    gesehen.add(verweis);
    if (!verweis.startsWith("#/"))
      throw new Error(`nur lokale Verweise werden aufgeloest: ${verweis}`);
    const teile = zeigerTeile(verweis);
    const ziel = saeubere(lies(original, teile));
    setze(ausschnitt, teile, ziel);
    sammleVerweise(ziel, offen);
  }
}

function sortiere(wert) {
  if (Array.isArray(wert)) return wert.map(sortiere);
  if (wert === null || typeof wert !== "object") return wert;
  return Object.fromEntries(
    Object.keys(wert)
      .sort()
      .map((schluessel) => [schluessel, sortiere(wert[schluessel])]),
  );
}

function basisPfadVon(dokument) {
  const adresse = dokument.servers?.[0]?.url ?? "";
  const pfad = URL.canParse(adresse) ? new URL(adresse).pathname : adresse;
  return pfad.replace(/\/+$/, "");
}

function pflicht(wert, meldung) {
  if (!wert) throw new Error(meldung);
  return wert;
}

const liesOriginal = (roh) =>
  String(roh).trimStart().startsWith("{")
    ? JSON.parse(roh)
    : parse(String(roh), { maxAliasCount: -1 });

function waehleAus(original, auswahl) {
  const ausschnitt = {};
  for (const [methode, pfad] of auswahl.operationen) {
    const operation = pflicht(
      original.paths?.[pfad]?.[methode],
      `Operation fehlt in der Originaldatei: ${methode.toUpperCase()} ${pfad}`,
    );
    setze(ausschnitt, ["paths", pfad, methode], { responses: saeubere(operation.responses, true) });
  }
  for (const name of auswahl.webhooks)
    setze(
      ausschnitt,
      ["webhooks", name],
      saeubere(pflicht(original.webhooks?.[name], `Webhook fehlt in der Originaldatei: ${name}`)),
    );
  for (const name of auswahl.schemas)
    setze(
      ausschnitt,
      ["components", "schemas", name],
      saeubere(
        pflicht(original.components?.schemas?.[name], `Schema fehlt in der Originaldatei: ${name}`),
      ),
    );
  return ausschnitt;
}

export function erzeugeFassung({ anbieter, roh, quelle, abgerufen }) {
  const auswahl = pflicht(AUSWAHL[anbieter], `unbekannter Anbieter: ${anbieter}`);
  const original = liesOriginal(roh);
  const ausschnitt = waehleAus(original, auswahl);
  fuegeHuelleHinzu(original, ausschnitt, structuredClone(ausschnitt));
  return {
    quelle,
    abgerufen,
    sha256: createHash("sha256").update(roh).digest("hex"),
    openapi: original.openapi,
    info: { version: original.info?.version },
    basisPfad: basisPfadVon(original),
    ...sortiere(ausschnitt),
  };
}

const istHauptmodul = argv[1] && fileURLToPath(import.meta.url) === argv[1];

if (istHauptmodul) {
  const [anbieter, originaldatei, quelle, abgerufen, ziel] = argv.slice(2);
  if (!anbieter || !originaldatei || !quelle || !abgerufen) {
    console.error(
      "Aufruf: node test/last/anbieter-beschreibungen/erzeugen.mjs <anbieter> <originaldatei> <quelle> <abgerufen> [ziel]",
    );
    exit(2);
  }
  const fassung = erzeugeFassung({ anbieter, roh: readFileSync(originaldatei), quelle, abgerufen });
  const ausgabe = ziel ?? fileURLToPath(new URL(`${anbieter}.json`, import.meta.url));
  writeFileSync(ausgabe, `${JSON.stringify(fassung, null, 1)}\n`);
}
