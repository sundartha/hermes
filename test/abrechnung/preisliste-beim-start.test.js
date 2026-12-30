import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { LEERE_PREISLISTE } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  anfragenNachDerPreisliste,
  DREI_ZEILEN,
  KOPFZEILE,
  sendeAnfangUndBrichAb,
  sendeGanz,
  starteTelnyxMitPreisliste,
} from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const HTTP_OK = 200;
const ZEILEN_VOR_DEM_ABBRUCH = 20_000;

async function starteHermes(t, env) {
  const srv = await starteHermesAufTestdatenbank({ env, vorStart: LEERE_PREISLISTE });
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  return srv;
}

async function geladen(srv) {
  const stand = await srv.preislisteStand();
  return stand && { link: stand.link, zeilen: stand.zeilen };
}

test("Startet Hermes ohne Preisliste, lädt es sie von der Adresse, die Telnyx nennt", ZEITGRENZE, async (t) => {
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(DREI_ZEILEN));
  const srv = await starteHermes(t, umgebung);
  assert.deepEqual(await geladen(srv), { link: datei.link, zeilen: 3 });
});

test("Gegen den Nachbau von Telnyx lädt Hermes dessen eigene Preisliste", ZEITGRENZE, async (t) => {
  const { umgebungFuerHermes } = await starteNachbau(t);
  const { TELNYX_API_BASE, TELNYX_API_KEY } = umgebungFuerHermes;
  const srv = await starteHermes(t, { TELNYX_API_BASE, TELNYX_API_KEY });
  const stand = await srv.preislisteStand();
  assert.equal(stand && new URL(stand.link).pathname, "/telnyx/preisliste.csv");
});

test("Der Telnyx-Schlüssel geht beim Laden der Preisliste nicht an die Adresse der Datei", ZEITGRENZE, async (t) => {
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(DREI_ZEILEN));
  await starteHermes(t, umgebung);
  assert.deepEqual(datei.anfragen, [{ pfad: "/preise/fassung-2026-12-28.csv", authorization: undefined }]);
});

test("Ist die Preisliste schon geladen, fragt Hermes beim nächsten Start nicht wieder danach", ZEITGRENZE, async (t) => {
  const { nachbau, umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(DREI_ZEILEN));
  const erster = await starteHermes(t, umgebung);
  const zweiter = await erster.neustart();
  t.after(() => zweiter.stop());
  await zweiter.hintergrund.abwarten();
  assert.equal(await anfragenNachDerPreisliste(nachbau), 1, "nur der erste Start fragt Telnyx nach der Preisliste");
});

test("Eine Zeile für Kurzwahlen wie 1XXX311 zählt zur Preisliste, ergibt aber keinen Preis", ZEITGRENZE, async (t) => {
  const mitKurzwahl = `${KOPFZEILE}CA,Canada,,1604,Canada,60,60,0.0050,,NO\nCA,Canada,,1XXX311,Canada - N11,60,60,0.7500,,NO\n`;
  const { umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(mitKurzwahl));
  const srv = await starteHermes(t, umgebung);
  const { rows } = await srv.sql("SELECT zielvorwahl FROM telnyx_preis");
  assert.deepEqual(
    { zeilen: (await srv.preislisteStand())?.zeilen, zielvorwahlen: rows.map(({ zielvorwahl }) => zielvorwahl) },
    { zeilen: 2, zielvorwahlen: ["1604"] },
  );
});

test("Bricht die Preisliste mitten im Laden ab, bleibt nichts von ihr gespeichert und Hermes läuft weiter", ZEITGRENZE, async (t) => {
  const anfang = KOPFZEILE + "IT,Italy,,393,Italy - Mobile,60,60,0.2501,,NO\n".repeat(ZEILEN_VOR_DEM_ABBRUCH);
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, sendeAnfangUndBrichAb(anfang));
  const srv = await starteHermes(t, umgebung);
  const { rows } = await srv.sql("SELECT count(*)::int AS anzahl FROM telnyx_preis");
  assert.deepEqual(
    {
      dateiAngefragt: datei.anfragen.length,
      stand: await srv.preislisteStand(),
      preise: rows[0].anzahl,
      healthz: (await abrufMitFrist(`${srv.localUrl}/healthz`)).status,
    },
    { dateiAngefragt: 1, stand: null, preise: 0, healthz: HTTP_OK },
  );
});

test("Ohne Telnyx-Schlüssel startet Hermes und fragt nicht nach der Preisliste", ZEITGRENZE, async (t) => {
  const { nachbau, umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(DREI_ZEILEN));
  const srv = await starteHermes(t, { ...umgebung, TELNYX_API_KEY: "" });
  assert.deepEqual(
    { healthz: (await abrufMitFrist(`${srv.localUrl}/healthz`)).status, anfragen: await anfragenNachDerPreisliste(nachbau) },
    { healthz: HTTP_OK, anfragen: 0 },
  );
});
