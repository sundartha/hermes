import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";

import { BESTELLSTATUS } from "../../src/begriffe/nummern-vergabe.ts";
import { TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BASE_ENV, ROOT } from "../helpers.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";
import { neuePglite, pgliteSocketServer } from "../pglite-helfer.js";
import {
  EIGENE_VERBINDUNG,
  FREMDE_VERBINDUNG,
  bindungAnlegen,
  nummerAnlegen,
  telnyxAttrappeStarten,
  telnyxNummer,
} from "./telnyx-bestand-hilfen.js";

const BEFEHL = "nummern:ohne-konto";
const ZEITGRENZE_MS = 120_000;
const BEFEHL_FRIST_MS = 60_000;
const RUFNUMMER = /\+\d{7,}/;

const BEKANNT = { id: "pn_bekannt", e164: "+4930555003001" };
const WAISE = { id: "pn_waise", e164: "+4930555003002" };
const WEITERE_WAISE = { id: "pn_waise_2", e164: "+4930555003003" };

const mitBekannterNummer = (db) => nummerAnlegen(db, { id: "num_bekannt", e164: BEKANNT.e164, anbieterId: BEKANNT.id });

async function datenbank(aufbau) {
  const db = await neuePglite();
  await db.exec("CREATE ROLE liste_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT CREATE ON SCHEMA public TO liste_rolle; SET ROLE liste_rolle;");
  const store = makePgStoreMitSperre({ withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) });
  await store.init();
  await aufbau(db);
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  return db;
}

async function befehlAusfuehren(umgebung) {
  const kind = spawn("npm", ["run", "--silent", BEFEHL], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, npm_config_update_notifier: "false", ...umgebung }),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: BEFEHL_FRIST_MS,
  });
  let ausgabe = "";
  let fehlerausgabe = "";
  kind.stdout.on("data", (teil) => (ausgabe += teil));
  kind.stderr.on("data", (teil) => (fehlerausgabe += teil));
  const [code, signal] = await once(kind, "close");
  assert.equal(signal, null, `der Befehl endet innerhalb von ${BEFEHL_FRIST_MS} ms:\n${ausgabe}${fehlerausgabe}`);
  return { code, ausgabe, fehlerausgabe, zeilen: ausgabe.split("\n") };
}

async function listeAbrufen(t, { nummern, telnyx = {}, aufbau = mitBekannterNummer, umgebung = {} }) {
  const { attrappe, basis } = await telnyxAttrappeStarten(t);
  Object.assign(attrappe, { nummern }, telnyx);
  const server = pgliteSocketServer(await datenbank(aufbau));
  await server.start();
  try {
    const lauf = await befehlAusfuehren({
      ...pgSpeicherUmgebung(`postgres://postgres@${server.getServerConn()}/postgres?sslmode=disable`),
      TELNYX_API_BASE: basis,
      TELNYX_API_KEY: TELNYX_RESERVIERUNG_SCHLUESSEL,
      TELNYX_CONNECTION_ID: EIGENE_VERBINDUNG,
      ...umgebung,
    });
    assert.deepEqual(attrappe.schreibend, [], "der Befehl liest bei Telnyx nur");
    return lauf;
  } finally {
    await server.stop();
  }
}

const gelisteteNummern = ({ zeilen }) => zeilen.flatMap((zeile) => RUFNUMMER.exec(zeile) ?? []).toSorted();

function assertListe(lauf, erwartet) {
  assert.equal(lauf.code, 0, `der Befehl gelingt:\n${lauf.ausgabe}${lauf.fehlerausgabe}`);
  assert.deepEqual(gelisteteNummern(lauf), erwartet.map(({ e164 }) => e164).toSorted(), `genau die Nummern ohne Konto stehen je einmal in der Liste:\n${lauf.ausgabe}`);
  const uebrige = lauf.zeilen.filter((zeile) => !RUFNUMMER.test(zeile));
  assert.ok(uebrige.some((zeile) => new RegExp(`\\b${erwartet.length}\\b`).test(zeile)), `die Ausgabe nennt die Gesamtzahl ${erwartet.length}:\n${lauf.ausgabe}`);
}

function assertAbbruch(lauf, grund) {
  assert.notEqual(lauf.code, 0, `der Befehl endet mit Fehlercode:\n${lauf.ausgabe}`);
  assert.match(lauf.fehlerausgabe, grund, "die Fehlerausgabe nennt den Grund");
  assert.deepEqual(gelisteteNummern(lauf), [], `es erscheint keine Teilliste:\n${lauf.ausgabe}`);
}

test("Nummern ohne Konto: der Befehl listet jede mit voller Rufnummer, Telnyx-Kennung, Kaufdatum und Verbindung, auch junge und fremde, und veraendert bei Telnyx nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fremd = { id: "pn_staging", e164: "+4930555003004" };
  const jung = { id: "pn_jung", e164: "+4930555003005" };
  const ohneDatum = { id: "pn_ohne_datum", e164: "+4930555003006" };
  const lauf = await listeAbrufen(t, {
    nummern: [
      telnyxNummer(BEKANNT),
      telnyxNummer(WAISE, { gekauftAm: "2026-03-04T10:00:00.000Z" }),
      telnyxNummer(fremd, { verbindung: FREMDE_VERBINDUNG, gekauftAm: "2026-05-06T10:00:00.000Z" }),
      telnyxNummer(jung, { gekauftAm: "2099-07-08T10:00:00.000Z" }),
      telnyxNummer(ohneDatum, { gekauftAm: null }),
    ],
  });

  assertListe(lauf, [WAISE, fremd, jung, ohneDatum]);
  const angaben = [
    [WAISE, "2026-03-04", "eigene Verbindung"],
    [fremd, "2026-05-06", "andere Verbindung"],
    [jung, "2099-07-08", "eigene Verbindung"],
    [ohneDatum, "", "eigene Verbindung"],
  ];
  for (const [{ id, e164 }, kaufdatum, verbindung] of angaben) {
    const zeile = lauf.zeilen.find((eintrag) => eintrag.includes(e164));
    for (const angabe of [id, kaufdatum, verbindung]) assert.ok(zeile.includes(angabe), `die Zeile zu ${e164} nennt „${angabe}“: ${zeile}`);
  }
});

test("Nummern ohne Konto: Nummern von Kunden, Plattform-Bindungen und offenen Bestellungen fehlen in der Liste, eine freigegebene Nummer steht darin", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ueberKennung = { id: "pn_ueber_kennung", e164: "+4930555003007" };
  const plattform = { id: "pn_plattform", e164: "+4930555003008" };
  const bestellt = { id: "pn_bestellt", e164: "+4930555003009" };
  const lauf = await listeAbrufen(t, {
    nummern: [BEKANNT, ueberKennung, plattform, bestellt, WAISE].map((nummer) => telnyxNummer(nummer)),
    telnyx: { bestellungen: [{ status: BESTELLSTATUS.ERFOLG, customer_reference: "hermes-num_offen", phone_numbers: [{ phone_number: bestellt.e164 }] }] },
    aufbau: async (db) => {
      await mitBekannterNummer(db);
      await nummerAnlegen(db, { id: "num_ueber_kennung", tenantId: "t_liste_zweiter", anbieterId: ueberKennung.id });
      await bindungAnlegen(db, { id: "pnu_plattform", e164: plattform.e164 });
      await nummerAnlegen(db, { id: "num_offen", tenantId: "t_liste_dritter", status: "provisioning" });
      await nummerAnlegen(db, { id: "num_frei", tenantId: "t_liste_vierter", status: "released", anbieterId: WAISE.id });
    },
  });

  assertListe(lauf, [WAISE]);
});

test("Nummern ohne Konto: gehoert jede Nummer zu einem Konto, gelingt der Befehl mit Gesamtzahl 0", { timeout: ZEITGRENZE_MS }, async (t) => {
  assertListe(await listeAbrufen(t, { nummern: [telnyxNummer(BEKANNT)] }), []);
});

test("Nummern ohne Konto: liefert Telnyx eine unbekannte Nummer ohne Rufnummer, steht sie in der Liste, auch wenn Hermes selbst eine Nummer ohne Rufnummer fuehrt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await listeAbrufen(t, {
    nummern: [telnyxNummer({ id: BEKANNT.id }), telnyxNummer({ id: WAISE.id })],
    aufbau: (db) => nummerAnlegen(db, { id: "num_nur_kennung", anbieterId: BEKANNT.id }),
  });

  assert.equal(lauf.code, 0, `der Befehl gelingt:\n${lauf.ausgabe}${lauf.fehlerausgabe}`);
  const zeilenDerUnbekannten = lauf.zeilen.filter((zeile) => zeile.includes(WAISE.id));
  assert.equal(zeilenDerUnbekannten.length, 1, `die unbekannte Nummer steht genau einmal in der Liste:\n${lauf.ausgabe}`);
  assert.match(zeilenDerUnbekannten[0], /ohne Rufnummer/);
  assert.ok(!lauf.ausgabe.includes(BEKANNT.id), `die ueber ihre Telnyx-Kennung bekannte Nummer fehlt in der Liste:\n${lauf.ausgabe}`);
  const uebrige = lauf.zeilen.filter((zeile) => !zeile.includes(WAISE.id));
  assert.ok(uebrige.some((zeile) => /\b1\b/.test(zeile)), `die Ausgabe nennt die Gesamtzahl 1:\n${lauf.ausgabe}`);
});

const ABBRUCH_FAELLE = [
  ["scheitert die zweite Seite der Nummernliste bei Telnyx", { telnyx: { kaputteSeite: 2 } }, /Telnyx/],
  ["nennt Telnyx keine Seitenzahl", { telnyx: { ohneSeitenzahl: true } }, /Telnyx/],
  [
    "laesst sich eine offene Bestellung bei Telnyx nicht lesen",
    {
      telnyx: { bestellungenKaputt: true },
      aufbau: async (db) => {
        await mitBekannterNummer(db);
        await nummerAnlegen(db, { id: "num_offen", tenantId: "t_liste_dritter", status: "provisioning" });
      },
    },
    /Telnyx/,
  ],
  [
    "lassen sich die Plattform-Bindungen in der Datenbank nicht lesen",
    {
      aufbau: async (db) => {
        await mitBekannterNummer(db);
        await db.query("ALTER TABLE platform_number_use RENAME TO platform_number_use_unlesbar");
      },
    },
    /platform_number_use/,
  ],
  [
    "kennt Hermes nur freigegebene Nummern",
    { aufbau: (db) => nummerAnlegen(db, { id: "num_frei", status: "released", anbieterId: "pn_alt_frei" }) },
    /\b0 Nummern/,
  ],
  ["fehlt die eigene Verbindung, sodass eigene und andere nicht zu unterscheiden sind", { umgebung: { TELNYX_CONNECTION_ID: "" } }, /TELNYX_CONNECTION_ID/],
];

for (const [fall, lage, grund] of ABBRUCH_FAELLE) {
  test(`Nummern ohne Konto: ${fall}, endet der Befehl mit Fehlercode und Grund ohne Teilliste`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const nummern = [WAISE, BEKANNT, WEITERE_WAISE].map((nummer) => telnyxNummer(nummer));
    assertAbbruch(await listeAbrufen(t, { nummern, ...lage }), grund);
  });
}
