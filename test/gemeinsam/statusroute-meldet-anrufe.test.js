import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { makeInternStatusRoutes } from "../../src/betrieb/routen/intern-status.ts";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { konfigurationMit } from "./konfiguration-mit.js";
import { bearer, konfiguration, SCHLUESSEL, STATUS_PATH, mitStatusroute, FALSCHER_SCHLUESSEL } from "./statusroute-hilfe.mjs";

const KOPF = "x-hermes-anrufe";
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const ZEITGRENZE = Object.freeze({ timeout: 120_000 });

function speicher() {
  return { pruefeVerbindung: async () => undefined, bewachteAnrufe: () => [] };
}

function konfigurationAus({ eingefroren, attrappe, elevenLabs, telnyx, ohneAnbieterblock }) {
  const config = konfiguration();
  if (ohneAnbieterblock) config.voice = {};
  if (eingefroren !== undefined) config.safety = { outboundFrozen: eingefroren };
  if (attrappe !== undefined) {
    config.voice = { elevenLabsOutbound: { apiBase: attrappe ? "http://el.test" : "https://api.elevenlabs.io" } };
    config.telephony = { telnyxApiBase: attrappe ? "http://telnyx.test" : "https://api.telnyx.com" };
  }
  if (elevenLabs !== undefined) config.voice = { elevenLabsOutbound: { apiBase: elevenLabs } };
  if (telnyx !== undefined) config.telephony = { telnyxApiBase: telnyx };
  return config;
}

async function leseAnruflage(basis, authorization = bearer(SCHLUESSEL)) {
  const antwort = await abrufMitFrist(`${basis}${STATUS_PATH}`, { headers: { authorization } });
  return { status: antwort.status, wert: antwort.headers.get(KOPF) };
}

async function lage(config, authorization) {
  const { ergebnis } = await mitStatusroute({ speicher: speicher(), makeInternStatusRoutes }, { config }, (basis) =>
    leseAnruflage(basis, authorization),
  );
  return ergebnis;
}

const FAELLE = [
  ["Standardwerte ohne Sperre und mit Anbieter-Adresse von ElevenLabs", { eingefroren: false, attrappe: false }, "echt"],
  ["Konfiguration ohne Angaben gilt als echt", {}, "echt"],
  ["Sprachkonfiguration ohne Anbieterblock fuer ausgehende Anrufe gilt als echt", { ohneAnbieterblock: true }, "echt"],
  ["Anbieter-Adresse zeigt auf eine Attrappe", { eingefroren: false, attrappe: true }, "attrappe"],
  ["Nur der Telnyx-Block fehlt, ElevenLabs eigene Adresse", { elevenLabs: "http://el.test" }, "echt"],
  ["Nur der ElevenLabs-Block fehlt, Telnyx eigene Adresse", { telnyx: "http://telnyx.test" }, "echt"],
  ["Kill-Switch gesetzt gilt vor der Attrappe", { eingefroren: true, attrappe: true }, "gesperrt"],
  ["Kill-Switch gesetzt, echte Adresse", { eingefroren: true, attrappe: false }, "gesperrt"],
];

for (const [name, eingabe, erwartet] of FAELLE) {
  test(`Statusroute meldet die Anruflage im Kopf: ${name}`, async () => {
    const antwort = await lage(konfigurationAus(eingabe));
    assert.equal(antwort.status, HTTP_OK);
    assert.equal(antwort.wert, erwartet);
  });
}

test("Statusroute meldet die Anruflage nicht an Abrufe mit falschem Schluessel", async () => {
  const antwort = await lage(konfigurationAus({ eingefroren: true }), bearer(FALSCHER_SCHLUESSEL));
  assert.equal(antwort.status, HTTP_UNAUTHORIZED);
  assert.equal(antwort.wert, null);
});

const EIGENE_ADRESSE = "http://127.0.0.1:9";
const ELEVENLABS_MIT_SCHRAEGSTRICH = "https://api.elevenlabs.io/";
const TELNYX_MIT_SCHRAEGSTRICH = "https://api.telnyx.com/";
const BEIDE_AUF_EIGENEN_ADRESSEN = Object.freeze({ ELEVENLABS_API_BASE: EIGENE_ADRESSE, TELNYX_API_BASE: EIGENE_ADRESSE });
const GESPERRT = Object.freeze({ ...BEIDE_AUF_EIGENEN_ADRESSEN, OUTBOUND_FROZEN: "true" });

const ENV_FAELLE = [
  {
    name: "beide Adressen leer",
    umgebung: { ELEVENLABS_API_BASE: "", TELNYX_API_BASE: "" },
    erwartet: "echt",
    laden: () => import("../../src/config.ts?anruflage-beide-leer"),
  },
  {
    name: "Standardadresse von ElevenLabs mit Schraegstrich am Ende, Telnyx leer",
    umgebung: { ELEVENLABS_API_BASE: ELEVENLABS_MIT_SCHRAEGSTRICH, TELNYX_API_BASE: "" },
    erwartet: "echt",
    laden: () => import("../../src/config.ts?anruflage-elevenlabs-schraegstrich"),
  },
  {
    name: "nur ElevenLabs auf eigener Adresse, Telnyx echt",
    umgebung: { ELEVENLABS_API_BASE: EIGENE_ADRESSE, TELNYX_API_BASE: "" },
    erwartet: "echt",
    laden: () => import("../../src/config.ts?anruflage-nur-elevenlabs-eigen"),
  },
  {
    name: "nur Telnyx auf eigener Adresse, ElevenLabs echt",
    umgebung: { ELEVENLABS_API_BASE: "", TELNYX_API_BASE: EIGENE_ADRESSE },
    erwartet: "echt",
    laden: () => import("../../src/config.ts?anruflage-nur-telnyx-eigen"),
  },
  {
    name: "Standardadresse von Telnyx mit Schraegstrich, ElevenLabs eigene Adresse",
    umgebung: { ELEVENLABS_API_BASE: EIGENE_ADRESSE, TELNYX_API_BASE: TELNYX_MIT_SCHRAEGSTRICH },
    erwartet: "echt",
    laden: () => import("../../src/config.ts?anruflage-telnyx-schraegstrich-elevenlabs-eigen"),
  },
  {
    name: "Standardadresse von ElevenLabs mit Schraegstrich, Telnyx eigene Adresse",
    umgebung: { ELEVENLABS_API_BASE: ELEVENLABS_MIT_SCHRAEGSTRICH, TELNYX_API_BASE: EIGENE_ADRESSE },
    erwartet: "echt",
    laden: () => import("../../src/config.ts?anruflage-elevenlabs-schraegstrich-telnyx-eigen"),
  },
  {
    name: "beide Anbieter auf eigenen Adressen",
    umgebung: BEIDE_AUF_EIGENEN_ADRESSEN,
    erwartet: "attrappe",
    laden: () => import("../../src/config.ts?anruflage-beide-eigen"),
  },
  {
    name: "OUTBOUND_FROZEN gesetzt",
    umgebung: GESPERRT,
    erwartet: "gesperrt",
    laden: () => import("../../src/config.ts?anruflage-gesperrt"),
  },
];

for (const { name, umgebung, erwartet, laden } of ENV_FAELLE) {
  test(`Statusroute meldet die Anruflage aus der Umgebung: ${name}`, async () => {
    const { config } = await konfigurationMit({ OUTBOUND_FROZEN: undefined, HERMES_STATUS_TOKEN: SCHLUESSEL, ...umgebung }, laden);
    assert.deepEqual(await lage(config), { status: HTTP_OK, wert: erwartet });
  });
}

test("Statusroute am laufenden Server meldet die Anruflage aus der Umgebung: OUTBOUND_FROZEN gesetzt", ZEITGRENZE, async () => {
  const server = await starteHermesAufTestdatenbank({ env: { HERMES_STATUS_TOKEN: SCHLUESSEL, ...GESPERRT } });
  try {
    assert.deepEqual(await leseAnruflage(server.localUrl), { status: HTTP_OK, wert: "gesperrt" });
  } finally {
    await server.stop();
  }
});
