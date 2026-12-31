import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { nummernOhneKonto } from "../../src/nummern/eingang.ts";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import { TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { EIGENE_VERBINDUNG, telnyxAttrappeStarten, telnyxNummer } from "./telnyx-bestand-hilfen.js";

const BEKANNT = { id: "pn_bekannt", e164: "+4930555005001" };
const UNBEKANNT = { id: "pn_unbekannt", e164: "+4930555005002" };
const DRITTE = { id: "pn_dritte", e164: "+4930555005003" };
const BEI_HERMES = { anbieterId: "pn_bekannt", e164: "+4930555005001", offeneNummerId: null };
const OFFENER_KAUF = { anbieterId: null, e164: null, offeneNummerId: "num_offen" };

async function telnyxMit(t, stand) {
  const { attrappe, basis } = await telnyxAttrappeStarten(t);
  Object.assign(attrappe, stand);
  const vorher = { ...config.telephony };
  Object.assign(config.telephony, { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: basis, telnyxConnectionId: EIGENE_VERBINDUNG });
  t.after(() => Object.assign(config.telephony, vorher));
  return numberProvisioning("telnyx");
}

const LISTEN = [
  { lage: "gehört jede Nummer zu einem Konto, ist die Liste leer", telnyx: [BEKANNT], hermes: [BEI_HERMES], erwartet: [] },
  {
    lage: "haben beide Seiten Nummern ohne Rufnummer, zählt nur die Anbieterkennung",
    telnyx: [{ id: "pn_bekannt" }, { id: "pn_unbekannt" }],
    hermes: [{ anbieterId: "pn_bekannt", e164: null, offeneNummerId: null }],
    erwartet: ["pn_unbekannt"],
  },
];

for (const { lage, telnyx, hermes, erwartet } of LISTEN) {
  test(`Nummern ohne Konto: ${lage}`, async (t) => {
    const numberProvisioner = await telnyxMit(t, { nummern: telnyx.map((nummer) => telnyxNummer(nummer)) });
    const liste = await nummernOhneKonto({ bekannteNummern: async () => hermes, numberProvisioner });
    assert.deepEqual(liste.map(({ id }) => id), erwartet);
  });
}

const OHNE_LISTE = [
  { lage: "sind die Nummern von Hermes nicht lesbar", hermes: null, grund: /Nummern von Hermes nicht lesbar/ },
  { lage: "kennt Hermes keine Nummer", hermes: [], grund: /\b0 Nummern/ },
  { lage: "ist eine offene Bestellung bei Telnyx nicht lesbar", hermes: [BEI_HERMES, OFFENER_KAUF], stoerung: { bestellungenKaputt: true }, grund: /Telnyx/ },
  { lage: "ist die Nummernliste bei Telnyx nicht lesbar", hermes: [BEI_HERMES], stoerung: { kaputteSeite: 1 }, grund: /Telnyx/ },
];

for (const { lage, hermes, stoerung = {}, grund } of OHNE_LISTE) {
  test(`Nummern ohne Konto: ${lage}, gibt es einen Fehler statt einer Liste`, async (t) => {
    const numberProvisioner = await telnyxMit(t, { nummern: [telnyxNummer(BEKANNT), telnyxNummer(UNBEKANNT)], ...stoerung });
    await assert.rejects(nummernOhneKonto({ bekannteNummern: async () => hermes, numberProvisioner }), { message: grund });
  });
}

const HALBE_LISTEN = [
  { lage: "antwortet Telnyx auf Seite 2 mit einem Fehler", stoerung: { kaputteSeite: 2 } },
  { lage: "nennt Telnyx keine Seitenzahl", stoerung: { ohneSeitenzahl: true } },
];

for (const { lage, stoerung } of HALBE_LISTEN) {
  test(`Nummernliste von Telnyx: ${lage}, gibt es einen Fehler statt einer halben Liste`, async (t) => {
    const nummern = [BEKANNT, UNBEKANNT, DRITTE].map((nummer) => telnyxNummer(nummer));
    const anbieter = await telnyxMit(t, { nummern, ...stoerung });
    await assert.rejects(anbieter.alleNummern(), { message: /Telnyx/ });
  });
}
