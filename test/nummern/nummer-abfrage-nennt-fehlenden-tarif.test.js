import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startIdp } from "../helpers.js";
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
const NUMMER_IN_EINRICHTUNG_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($1, $2, NULL, 'telnyx', 'provisioning')";

const GESPERRT_OHNE_NUMMER = { ...GESPERRT, nr: null };

const TARIF_FEHLT = [
  { fall: "angemeldet, nie gekauft", name: "neu", konto: NIE_GEKAUFT },
  { fall: "Kasse geöffnet, nicht bezahlt", name: "kasse", konto: NIE_GEKAUFT, stripe: KASSE_GEOEFFNET },
  { fall: "Abo beendet, Nummer weg", name: "beendet", konto: GESPERRT_OHNE_NUMMER, stripe: BEENDET },
];

const OHNE_HINWEIS = [
  { fall: "Abo beendet, Nummer noch da", name: "nummerda", konto: GESPERRT, stripe: BEENDET, hatNummer: true },
  { fall: "laufendes Abo, noch keine Nummer", name: "laufend", konto: { nr: null }, stripe: LAUFEND },
  { fall: "laufendes Abo, Konto gesperrt", name: "gesperrt", konto: GESPERRT_OHNE_NUMMER, stripe: LAUFEND },
  { fall: "Zahlung offen, Konto gesperrt", name: "offen", konto: GESPERRT_OHNE_NUMMER, stripe: ZAHLUNG_OFFEN },
  { fall: "gerade gekauft, Stand des Abos noch nicht abgeglichen", name: "geradegekauft", konto: GESPERRT_OHNE_NUMMER, stripe: NOCH_NICHT_ABGEGLICHEN },
  { fall: "vom Betreiber ohne Abo freigeschaltet", name: "freigeschaltet", konto: { nr: null } },
  { fall: "laufendes Abo, Nummer wird eingerichtet", name: "einrichtung", konto: { nr: null }, stripe: LAUFEND, wirdEingerichtet: true },
  { fall: "Nummer wird eingerichtet, kein Abo bekannt", name: "einrichtungohneabo", konto: NIE_GEKAUFT, stripe: KASSE_GEOEFFNET, wirdEingerichtet: true },
];

let idp;
before(async () => {
  idp = await startIdp();
});
after(() => idp?.close());

async function nummerAbfragen(srv, { fall, name }) {
  const ergebnis = await werkzeugAls({ idp, srv, name }, "get_agent_number", { language: "en" });
  assert.notEqual(ergebnis.isError, true, `${fall}: die Abfrage gelingt: ${JSON.stringify(ergebnis)}`);
  return { angaben: ergebnis.structuredContent, text: ergebnis.content.map((teil) => teil.text).join("\n") };
}

test("get_agent_number ohne Nummer und ohne Tarif nennt den fehlenden Tarif mit Link zur Preisübersicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitKonten({ idp, konten: TARIF_FEHLT }, async (srv) => {
    for (const zeile of TARIF_FEHLT)
      await t.test(zeile.fall, async () => {
        const { angaben, text } = await nummerAbfragen(srv, zeile);
        assert.deepEqual(angaben, { number: "", numberStatusText: "" }, `${zeile.fall}: die strukturierten Angaben bleiben, wie sie sind`);
        nenntTarifMitPreisuebersicht(text, zeile.fall);
        assert.match(text, /\bno (?:phone )?number\b/i, `${zeile.fall}: der Hinweis sagt, dass keine Nummer da ist: ${text}`);
        assert.doesNotMatch(text, /\bno call\b/i, `${zeile.fall}: niemand wollte anrufen, also ist auch von keinem Anruf die Rede: ${text}`);
      });
  });
});

test("get_agent_number nennt nur die Angaben zur Nummer, wenn eine da ist, eingerichtet wird oder der Tarif nicht fehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitKonten({ idp, konten: OHNE_HINWEIS }, async (srv) => {
    for (const { name } of OHNE_HINWEIS.filter((zeile) => zeile.wirdEingerichtet))
      await srv.sql(NUMMER_IN_EINRICHTUNG_SQL, [`num-${name}`, `t-${name}`]);
    for (const zeile of OHNE_HINWEIS)
      await t.test(zeile.fall, async () => {
        const { angaben, text } = await nummerAbfragen(srv, zeile);
        assert.equal(angaben.number !== "", zeile.hatNummer === true, `${zeile.fall}: Nummer in den Angaben: ${text}`);
        assert.equal(angaben.numberStatusText !== "", zeile.wirdEingerichtet === true, `${zeile.fall}: Satz zur Einrichtung in den Angaben: ${text}`);
        assert.deepEqual(JSON.parse(text), angaben, `${zeile.fall}: der Text enthält nur die Angaben zur Nummer, keinen Hinweis auf Tarife`);
      });
  });
});
