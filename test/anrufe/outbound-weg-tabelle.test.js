import assert from "node:assert/strict";
import { test } from "node:test";

import { outboundWegFuer } from "../../src/anrufe/outbound-weg.ts";

const EIGENE_NUMMER = "+4915112997401";
const EINGANG_BEREIT = { sipUser: "sip-benutzer", sipPassword: "p".repeat(32), initWebhookToken: "t".repeat(32) };

const HEUTE = "telnyx_vorspann";
const NEU = "elevenlabs";

const REGISTRIERT = { lage: "registriert", suche: async () => ({ e164: EIGENE_NUMMER, providerAgentPhoneNumberId: "phnum_1" }) };
const NICHT_REGISTRIERT = { lage: "bekannt, aber nicht registriert", suche: async () => ({ e164: EIGENE_NUMMER, providerAgentPhoneNumberId: null }) };
const UNBEKANNT = { lage: "unbekannt", suche: async () => null };
const NICHT_LESBAR = { lage: "nicht lesbar", suche: () => Promise.reject(new Error("Frist abgelaufen")) };

const FAELLE = [
  { einstellung: HEUTE, verbindung: "", app: "app_1", eingang: true, nummer: REGISTRIERT, weg: "telnyx_vorspann", grund: null },
  { einstellung: HEUTE, verbindung: "trunk_1", app: "app_1", eingang: true, nummer: REGISTRIERT, weg: "telnyx_vorspann", grund: null },
  { einstellung: HEUTE, verbindung: "trunk_1", app: "", eingang: true, nummer: REGISTRIERT, weg: null, grund: "keine_call_control_app" },
  { einstellung: HEUTE, verbindung: "trunk_1", app: "app_1", eingang: false, nummer: REGISTRIERT, weg: null, grund: "inbound_weg_nicht_bereit" },
  { einstellung: HEUTE, verbindung: "trunk_1", app: "app_1", eingang: true, nummer: NICHT_LESBAR, weg: null, grund: "nummer_nicht_lesbar" },
  { einstellung: NEU, verbindung: "trunk_1", app: "app_1", eingang: true, nummer: REGISTRIERT, weg: "elevenlabs", grund: null },
  { einstellung: NEU, verbindung: "trunk_1", app: "", eingang: true, nummer: REGISTRIERT, weg: "elevenlabs", grund: null },
  { einstellung: NEU, verbindung: "trunk_1", app: "app_1", eingang: false, nummer: REGISTRIERT, weg: "elevenlabs", grund: null },
  { einstellung: NEU, verbindung: "", app: "app_1", eingang: true, nummer: REGISTRIERT, weg: null, grund: "keine_ausgangsverbindung" },
  { einstellung: NEU, verbindung: "trunk_1", app: "app_1", eingang: true, nummer: NICHT_REGISTRIERT, weg: null, grund: "keine_eigene_registrierung" },
  { einstellung: NEU, verbindung: "trunk_1", app: "app_1", eingang: true, nummer: UNBEKANNT, weg: null, grund: "keine_eigene_registrierung" },
  { einstellung: NEU, verbindung: "trunk_1", app: "app_1", eingang: true, nummer: NICHT_LESBAR, weg: null, grund: "nummer_nicht_lesbar" },
];

const jaNein = (wert) => (wert ? "ja" : "nein");

for (const { einstellung, verbindung, app, eingang, nummer, weg, grund } of FAELLE) {
  const lage = `Verbindung ${jaNein(verbindung)}, Call-Control-App ${jaNein(app)}, Eingang bereit ${jaNein(eingang)}, Nummer ${nummer.lage}`;
  test(`Ausgehender Anruf mit OUTBOUND_WEG=${einstellung} (${lage}): ${weg ? `Weg ${weg}` : `kein Anruf, Grund ${grund}`}`, async () => {
    const wahl = await outboundWegFuer({
      config: {
        voice: { elevenLabsOutbound: { weg: einstellung }, elevenLabsInbound: eingang ? EINGANG_BEREIT : {} },
        telephony: { telnyxCallControlAppId: app, telnyxSipTrunkConnectionId: verbindung },
      },
      store: { numberRecordByE164: nummer.suche },
      call: { tenantId: "t_weg", from: EIGENE_NUMMER },
    });
    assert.deepEqual(wahl, { weg, grund });
  });
}
