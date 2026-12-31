import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { LEERE_PREISLISTE, leerePreisliste, preislisteSaat } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { KOPFZEILE, sendeGanz, starteTelnyxMitPreisliste } from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const TAG_MS = 86_400_000;
const EWR = "30,31,32,33,34,39,43,44,49";
const ITALIEN_VOM_28_12_2026 = `${KOPFZEILE}IT,Italy,,39,Italy,60,60,0.0101,,NO
IT,Italy,,393,Italy - Mobile,60,60,0.2501,,NO
IT,Italy,"${EWR}",393,Italy - Mobile - Non Surcharged,60,60,0.0301,,NO
IT,Italy,,39333999,Italy - Mobile,60,60,13.9200,,YES
`;
const HANDY_TEURER = ITALIEN_VOM_28_12_2026.replace("0.2501", "0.4200");

const uebersicht = ({ handyAusNordamerika }) => ({
  nummernlaender: ["US", "CA", "GB"],
  laender: [
    {
      land: "IT",
      verbrauch: {
        US: { festnetz: [1, 1], handy: [handyAusNordamerika, handyAusNordamerika] },
        CA: { festnetz: [1, 1], handy: [handyAusNordamerika, handyAusNordamerika] },
        GB: { festnetz: [1, 1], handy: [1, 1] },
      },
    },
  ],
});
const UEBERSICHT_VOM_28_12_2026 = uebersicht({ handyAusNordamerika: 3 });
const NICHT_VERFUEGBAR = Object.freeze({ status: 503, inhalt: { error: "nicht_verfuegbar" } });

const GESPEICHERTE_PREISE = [
  { land: "IT", zielvorwahl: "39", beschreibung: "Italy", herkunft: [], mikroUsd: 10_100 },
  { land: "IT", zielvorwahl: "393", beschreibung: "Italy - Mobile", herkunft: [], mikroUsd: 250_100 },
  { land: "IT", zielvorwahl: "393", beschreibung: "Italy - Mobile - Non Surcharged", herkunft: ["44"], mikroUsd: 30_100 },
];
const OHNE_BESCHREIBUNG_SQL = `INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau) VALUES ('IT', '39', '{}', 10100, false)`;
const PREISE_NICHT_LESBAR_SQL = "ALTER TABLE telnyx_preis RENAME COLUMN herkunft TO herkunft_nicht_lesbar";
const PREISE_LESBAR_SICHERN_SQL = `DO $$ BEGIN
  IF EXISTS (SELECT FROM information_schema.columns WHERE table_name = 'telnyx_preis' AND column_name = 'herkunft_nicht_lesbar') THEN
    ALTER TABLE telnyx_preis RENAME COLUMN herkunft_nicht_lesbar TO herkunft;
  END IF;
END $$`;
const FRANZOESISCHE_VORWAHLEN = Array.from({ length: 1_200 }, (_, nummer) => ({
  land: "FR",
  zielvorwahl: String(330_000 + nummer),
  beschreibung: "France",
  herkunft: [],
  mikroUsd: 10_100,
}));

let fassungen = 0;

async function speicherePreise(srv, preise) {
  fassungen += 1;
  for (const { text, werte } of preislisteSaat(preise)) await srv.sql(text, werte);
  await srv.sql("UPDATE telnyx_preisliste SET link = $1", [`https://preisliste.invalid/fassung-${fassungen}.csv`]);
}

async function starteHermes(t, { env = { TELNYX_API_KEY: "" }, vorStart = LEERE_PREISLISTE } = {}) {
  const srv = await starteHermesAufTestdatenbank({ env, vorStart });
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  return srv;
}

const gemeinsam = await starteHermes(dateiKontext());

const rufeAb = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/minutenverbrauch`, { headers: { Origin: "https://sundartha.com", "X-Forwarded-For": "203.0.113.7" } });

async function antwortVon(srv) {
  const antwort = await rufeAb(srv);
  return { status: antwort.status, inhalt: await antwort.json().catch(() => "kein JSON") };
}

test("Wer nicht angemeldet ist, erfährt je Land nur den Minutenverbrauch, keinen Preis: Italien, Handy, Nummer aus den USA: 3, und sobald Telnyx nach einem Tag eine neue Preisliste nennt, ohne Neustart 4", ZEITGRENZE, async (t) => {
  const { umgebung, nenneNeueFassung } = await starteTelnyxMitPreisliste(t, sendeGanz(ITALIEN_VOM_28_12_2026));
  const srv = await starteHermes(t, { env: umgebung, vorStart: LEERE_PREISLISTE });
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();
  assert.deepEqual(await antwortVon(srv), { status: 200, inhalt: UEBERSICHT_VOM_28_12_2026 }, "zuerst gelten die alten Werte");

  await nenneNeueFassung(sendeGanz(HANDY_TEURER));
  await srv.uhr.vorstellen(TAG_MS);
  await srv.hintergrund.starte("preisliste");

  assert.deepEqual(await antwortVon(srv), { status: 200, inhalt: uebersicht({ handyAusNordamerika: 4 }) });
});

const AUSFAELLE = [
  { was: "leer", falleAus: (srv) => leerePreisliste(srv.sql), behebe: (srv) => speicherePreise(srv, GESPEICHERTE_PREISE) },
  {
    was: "von einer älteren Fassung von Hermes ohne Beschreibungen geladen",
    falleAus: async (srv) => {
      await speicherePreise(srv, []);
      await srv.sql(OHNE_BESCHREIBUNG_SQL);
    },
    behebe: (srv) => speicherePreise(srv, GESPEICHERTE_PREISE),
  },
  {
    was: "von Telnyx ganz ohne Beschreibungen geliefert",
    falleAus: (srv) => speicherePreise(srv, GESPEICHERTE_PREISE.map((preis) => ({ ...preis, beschreibung: "" }))),
    behebe: (srv) => speicherePreise(srv, GESPEICHERTE_PREISE),
  },
  {
    was: "nicht lesbar",
    falleAus: async (srv, t) => {
      await speicherePreise(srv, GESPEICHERTE_PREISE);
      await srv.sql(PREISE_NICHT_LESBAR_SQL);
      t.after(() => srv.sql(PREISE_LESBAR_SICHERN_SQL));
    },
    behebe: (srv) => srv.sql(PREISE_LESBAR_SICHERN_SQL),
  },
];

for (const { was, falleAus, behebe } of AUSFAELLE) {
  test(`Ist die Preisliste ${was}, meldet die Übersicht „nicht verfügbar“ statt einer leeren Tabelle, und sobald sie wieder da ist, kommen die Werte`, ZEITGRENZE, async (t) => {
    const srv = gemeinsam;

    await falleAus(srv, t);
    assert.deepEqual(await antwortVon(srv), NICHT_VERFUEGBAR);

    await behebe(srv);
    assert.deepEqual(await antwortVon(srv), { status: 200, inhalt: UEBERSICHT_VOM_28_12_2026 });
  });
}

test("Schon der erste Besucher nach dem Start bekommt die fertig berechneten Werte, auch wenn die Preise inzwischen nicht mehr lesbar sind", ZEITGRENZE, async (t) => {
  const srv = await starteHermes(t, { vorStart: preislisteSaat(GESPEICHERTE_PREISE) });

  await srv.sql(PREISE_NICHT_LESBAR_SQL);

  assert.deepEqual(await antwortVon(srv), { status: 200, inhalt: UEBERSICHT_VOM_28_12_2026 });
});

test("Stehen in der Preisliste 1.200 französische Vorwahlen vor Italien, nennt die Übersicht beide Länder", ZEITGRENZE, async () => {
  await speicherePreise(gemeinsam, [...FRANZOESISCHE_VORWAHLEN, ...GESPEICHERTE_PREISE]);

  const { status, inhalt } = await antwortVon(gemeinsam);

  assert.deepEqual({ status, laender: inhalt.laender?.map(({ land }) => land) }, { status: 200, laender: ["FR", "IT"] });
});

const FREIGABEN = [
  { lage: "mit Werten", herstellen: () => speicherePreise(gemeinsam, GESPEICHERTE_PREISE), status: 200 },
  { lage: "„nicht verfügbar“", herstellen: () => leerePreisliste(gemeinsam.sql), status: 503 },
];

for (const { lage, herstellen, status } of FREIGABEN) {
  test(`Die Website auf sundartha.com darf die Antwort ${lage} lesen, ohne Cookies`, ZEITGRENZE, async () => {
    await herstellen();

    const antwort = await rufeAb(gemeinsam);

    assert.deepEqual(
      {
        status: antwort.status,
        lesenDarf: antwort.headers.get("access-control-allow-origin"),
        mitCookies: antwort.headers.get("access-control-allow-credentials"),
      },
      { status, lesenDarf: "*", mitCookies: null },
    );
  });
}

test("Fragen zwei Besucher gleichzeitig als Erste nach einer neuen Preisliste, bekommen beide dieselben richtigen Werte", ZEITGRENZE, async () => {
  await speicherePreise(gemeinsam, GESPEICHERTE_PREISE);

  const antworten = await Promise.all([antwortVon(gemeinsam), antwortVon(gemeinsam)]);

  const richtig = { status: 200, inhalt: UEBERSICHT_VOM_28_12_2026 };
  assert.deepEqual(antworten, [richtig, richtig]);
});
