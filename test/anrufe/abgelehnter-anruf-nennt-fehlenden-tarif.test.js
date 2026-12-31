import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { MCP_DENIAL_TEXTS } from "../../src/i18n/eingang.ts";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { startIdp } from "../helpers.js";
import { ZIEL } from "../helpers/ausgehende-sperren.js";
import {
  BEENDET,
  GESPERRT,
  KASSE_GEOEFFNET,
  LAUFEND,
  NIE_GEKAUFT,
  NOCH_NICHT_ABGEGLICHEN,
  ZAHLUNG_OFFEN,
  mitKonten,
  nenntTarifMitPreisuebersicht,
  werkzeugAls,
} from "../helpers/konten-mit-abostand.js";

const ZEITGRENZE_MS = 120_000;
const GESPERRTE_NUMMER = "+870773123456";

const TARIF_FEHLT = [
  { fall: "angemeldet, nie gekauft", name: "neu", konto: NIE_GEKAUFT },
  { fall: "Kasse geöffnet, nicht bezahlt", name: "kasse", konto: NIE_GEKAUFT, stripe: KASSE_GEOEFFNET },
  { fall: "Abo beendet", name: "beendet", konto: GESPERRT, stripe: BEENDET },
];

const ANDERER_GRUND = [
  { fall: "Zahlung offen", name: "offen", konto: { tenant: kontingentSaat() }, stripe: ZAHLUNG_OFFEN, grund: "abo" },
  { fall: "Zahlung offen, Konto gesperrt", name: "offengesperrt", konto: GESPERRT, stripe: ZAHLUNG_OFFEN, grund: "abo" },
  { fall: "laufendes Abo, Konto gesperrt", name: "gesperrt", konto: GESPERRT, stripe: LAUFEND, grund: "abo" },
  {
    fall: "laufendes Abo, Konto gesperrt, Verifizierung fehlt",
    name: "ungeprueft",
    konto: { tenant: { ...GESPERRT.tenant, kycLevel: "otp" } },
    stripe: LAUFEND,
    grund: "kyc",
  },
  {
    fall: "gerade gekauft, Stand des Abos noch nicht abgeglichen",
    name: "geradegekauft",
    konto: GESPERRT,
    stripe: NOCH_NICHT_ABGEGLICHEN,
    grund: "abo",
  },
  { fall: "vom Betreiber ohne Abo freigeschaltet, Verifizierung fehlt", name: "freigeschaltet", konto: { tenant: { kycLevel: "otp" } }, grund: "kyc" },
  { fall: "Abo beendet, gesperrte Zielnummer", name: "zielnummer", konto: GESPERRT, stripe: BEENDET, to: GESPERRTE_NUMMER, grund: "denylist" },
  { fall: "Abo beendet, Land nicht freigegeben", name: "land", konto: GESPERRT, stripe: BEENDET, profil: { allowedCountryCodes: ["+43"] }, grund: "land" },
  { fall: "Abo beendet, Stundenlimit erreicht", name: "stunde", konto: GESPERRT, stripe: BEENDET, profil: { maxCallsPerHour: 0 }, grund: "stundenlimit" },
];

let idp;
before(async () => {
  idp = await startIdp();
});
after(() => idp?.close());

async function abgelehnterAnruf(srv, { fall, name, to = ZIEL }) {
  const angaben = { to, objective: "Book a table", opening_sentence: "Here's what I'm calling about: a table for two.", language: "en" };
  const ergebnis = await werkzeugAls({ idp, srv, name }, "place_call", angaben);
  assert.equal(ergebnis.isError, true, `${fall}: place_call meldet einen Fehler: ${JSON.stringify(ergebnis)}`);
  assert.deepEqual(ergebnis.content.map((teil) => teil.type), ["text"], `${fall}: genau ein Text`);
  assert.deepEqual((await srv.leseSpeicher()).calls, [], `${fall}: kein Anruf entsteht`);
  return ergebnis.content[0].text;
}

function nenntFehlendenTarif(text, fall) {
  nenntTarifMitPreisuebersicht(text, fall);
  assert.match(text, /\bno call\b/i, `${fall}: der Hinweis sagt, dass nicht angerufen wurde: ${text}`);
}

function nenntSperrgrundOhneLink(text, { fall, grund }) {
  assert.equal(text, MCP_DENIAL_TEXTS.en[grund], `${fall}: die Antwort nennt den Sperrgrund ${grund}`);
  assert.doesNotMatch(text, /https?:\/\//, `${fall}: kein Link zu den Tarifen`);
}

test("place_call ohne laufendes Abo", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  await mitKonten({ idp, konten: [...TARIF_FEHLT, ...ANDERER_GRUND] }, async (srv) => {
    for (const zeile of TARIF_FEHLT)
      await ctx.test(`${zeile.fall}: die Absage nennt den fehlenden Tarif mit Link zur Preisübersicht`, async () => {
        nenntFehlendenTarif(await abgelehnterAnruf(srv, zeile), zeile.fall);
      });

    for (const zeile of ANDERER_GRUND)
      await ctx.test(`${zeile.fall}: die Absage nennt den Grund ${zeile.grund} und schickt niemanden zu den Tarifen`, async () => {
        nenntSperrgrundOhneLink(await abgelehnterAnruf(srv, zeile), zeile);
      });

    await ctx.test("place_call behauptet keinen fehlenden Tarif, wenn sich der Stand des Kontos nicht lesen lässt", async (t) => {
      const beendet = TARIF_FEHLT.find(({ name }) => name === "beendet");
      await stoereDatenbank(t, srv.sql, { tabelle: "calendar_event", bei: "lesen" });
      nenntSperrgrundOhneLink(await abgelehnterAnruf(srv, beendet), { fall: "Stand nicht lesbar", grund: "abo" });
    });
  });
});

test("place_call nennt beim globalen Stopp OUTBOUND_FROZEN den Stopp, auch wenn der Tarif fehlt", { timeout: ZEITGRENZE_MS }, async () => {
  const [neu] = TARIF_FEHLT;
  await mitKonten({ idp, konten: [neu], env: { OUTBOUND_FROZEN: "true" } }, async (srv) => {
    nenntSperrgrundOhneLink(await abgelehnterAnruf(srv, neu), { fall: "globaler Stopp", grund: "frozen" });
  });
});
