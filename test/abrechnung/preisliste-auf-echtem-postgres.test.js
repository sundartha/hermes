import assert from "node:assert/strict";
import { test } from "node:test";

import { adminAdresse, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { hintergrundDesKindes, speicherSpitzeDesKindes } from "../gemeinsam/kind-fragen.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { leerePreisliste } from "../gemeinsam/preisliste-saat.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { DREI_ZEILEN, KOPFZEILE, sendeStueckweise, starteTelnyxMitPreisliste } from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 180_000 });
const ZEITGRENZE_GROSSE_LISTE = Object.freeze({ timeout: 300_000 });
const GROSSE_LISTE_ZEILEN = 400_000;
const ZEILEN_JE_STUECK = 1_000;
const LANDESNAME = "Landesname ".repeat(95);
const BYTES_JE_KIB = 1024;

const gespeichertePreise = () =>
  mitVerbindung(adminAdresse(db.adresse), async (verbindung) => {
    const { rows } = await verbindung.query("SELECT count(*)::int AS anzahl FROM telnyx_preis");
    return rows[0].anzahl;
  });

async function starte(t, umgebung) {
  const srv = await starteHermesAufEchtemPostgres(db.adresse, umgebung);
  t.after(() => srv.stop());
  return { srv, geladen: () => hintergrundDesKindes(srv.child).abwarten() };
}

const alleGeladen = (server) => Promise.all(server.map(({ geladen }) => geladen()));

const laedtNoch = (server, ereignis) => Promise.race([ereignis, alleGeladen(server)]);

const db = await echteDatenbankMitRolle(dateiKontext());
await (await starteHermesAufEchtemPostgres(db.adresse)).stop();

const ohnePreisliste = () => mitVerbindung(adminAdresse(db.adresse), (verbindung) => leerePreisliste((text, werte) => verbindung.query(text, werte)));

test("Lädt ein Server die Preisliste gerade, hört ein zweiter ohne Meldung an den Betreiber auf, und sie steht danach einmal in der Datenbank", ZEITGRENZE, async (t) => {
  await ohnePreisliste();
  const freigabe = Promise.withResolvers();
  const betterStack = await starteBetterStackAttrappe();
  t.after(() => betterStack.close());
  const { datei, umgebung: telnyx } = await starteTelnyxMitPreisliste(t, (antwort) => freigabe.promise.then(() => antwort.end(DREI_ZEILEN)));
  const umgebung = { ...telnyx, BETTERSTACK_ALERT_URL: betterStack.url };
  const server = [await starte(t, umgebung), await starte(t, umgebung)];

  await Promise.race([...server.map(({ geladen }) => geladen()), datei.warteAufAnfragen(t, 2)]);
  freigabe.resolve();
  await alleGeladen(server);

  assert.deepEqual({ preise: await gespeichertePreise(), meldungen: betterStack.meldungen }, { preise: 3, meldungen: [] });
});

function* grosseListe() {
  yield KOPFZEILE;
  for (let beginn = 0; beginn < GROSSE_LISTE_ZEILEN; beginn += ZEILEN_JE_STUECK) {
    yield Array.from({ length: ZEILEN_JE_STUECK }, (_leer, stelle) => `DE,${LANDESNAME},,${49_000_000 + beginn + stelle},Germany,60,60,0.0100,,NO\n`).join("");
  }
}

test("Lädt Hermes 400.000 Preise, wächst sein Speicher um weniger als die halbe Datei", ZEITGRENZE_GROSSE_LISTE, async (t) => {
  await ohnePreisliste();
  const freigabe = Promise.withResolvers();
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, (antwort) => freigabe.promise.then(() => sendeStueckweise(grosseListe())(antwort)));
  const { srv, geladen } = await starte(t, umgebung);
  await laedtNoch([{ geladen }], datei.warteAufAnfragen(t, 1));

  const vorher = await speicherSpitzeDesKindes(srv.child);
  freigabe.resolve();
  await geladen();
  const gewachsenBytes = ((await speicherSpitzeDesKindes(srv.child)) - vorher) * BYTES_JE_KIB;

  assert.equal(await gespeichertePreise(), 400_000);
  const dateiBytes = grosseListe().reduce((summe, stueck) => summe + Buffer.byteLength(stueck), 0);
  assert.ok(gewachsenBytes < dateiBytes / 2, `der Speicher wächst um ${gewachsenBytes} Bytes, die Datei hat ${dateiBytes} Bytes`);
});
