import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { adminAdresse, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { hintergrundDesKindes, speicherSpitzeDesKindes } from "../gemeinsam/kind-fragen.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import {
  DREI_ZEILEN,
  KOPFZEILE,
  PREISLISTE_ERFRAGEN,
  sendeAnfangUndBleibHaengen,
  sendeGanz,
  sendeStueckweise,
  starteTelnyxMitPreisliste,
  telnyxNenntPreisliste,
} from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 180_000 });
const ZEITGRENZE_GROSSE_LISTE = Object.freeze({ timeout: 300_000 });
const GROSSE_LISTE_ZEILEN = 200_000;
const ZEILEN_JE_STUECK = 1_000;
const BESCHREIBUNG = "Beschreibung ".repeat(80);
const BYTES_JE_KIB = 1024;

const preiseIn = (db) =>
  mitVerbindung(adminAdresse(db.adresse), async (verbindung) => {
    const { rows } = await verbindung.query("SELECT count(*)::int AS anzahl FROM telnyx_preis");
    return rows[0].anzahl;
  });

async function starte(t, db, umgebung) {
  const srv = await starteHermesAufEchtemPostgres(db.adresse, umgebung);
  t.after(() => srv.stop());
  return { srv, geladen: () => hintergrundDesKindes(srv.child).abwarten() };
}

const alleGeladen = (server) => Promise.all(server.map(({ geladen }) => geladen()));

const laedtNoch = (server, ereignis) => Promise.race([ereignis, alleGeladen(server)]);

async function angelegteDatenbank(t) {
  const db = await echteDatenbankMitRolle(t);
  if (db) await (await starteHermesAufEchtemPostgres(db.adresse)).stop();
  return db;
}

async function telnyxHaeltZweiAntwortenZurueck(t) {
  const nachbau = await starteNachbau(t);
  const haltErster = await nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, ausbleibt: true });
  const haltZweiter = await nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, ausbleibt: true });
  const { umgebung } = await telnyxNenntPreisliste(t, nachbau, sendeGanz(DREI_ZEILEN));
  return { nachbau, umgebung, haltErster, haltZweiter };
}

const zeilenZurPreisliste = ({ srv }) => srv.stdout.split("\n").filter((zeile) => /preisliste/i.test(zeile));

test("Lädt ein Server die Preisliste gerade, hört ein zweiter ohne Fehler auf, und sie steht danach einmal in der Datenbank", ZEITGRENZE, async (t) => {
  const db = await angelegteDatenbank(t);
  if (!db) return;
  const freigabe = Promise.withResolvers();
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, (antwort) => freigabe.promise.then(() => antwort.end(DREI_ZEILEN)));
  const server = [await starte(t, db, umgebung), await starte(t, db, umgebung)];

  await Promise.race([...server.map(({ geladen }) => geladen()), datei.warteAufAnfragen(t, 2)]);
  freigabe.resolve();
  await alleGeladen(server);

  assert.deepEqual({ preise: await preiseIn(db), fehler: server.flatMap(zeilenZurPreisliste) }, { preise: 3, fehler: [] });
});

test("Hat ein anderer Server die Preisliste inzwischen geladen, lädt der zweite sie nicht noch einmal dazu", ZEITGRENZE, async (t) => {
  const db = await angelegteDatenbank(t);
  if (!db) return;
  const { nachbau, umgebung, haltErster, haltZweiter } = await telnyxHaeltZweiAntwortenZurueck(t);
  const server = [await starte(t, db, umgebung), await starte(t, db, umgebung)];
  await laedtNoch(server, nachbau.warteAufAnfragen(t, PREISLISTE_ERFRAGEN, 2));

  await nachbau.nimmZurueck(haltErster);
  await Promise.race(server.map(({ geladen }) => geladen()));
  assert.equal(await preiseIn(db), 3, "der erste Server hat die Preisliste geladen, der zweite wartet noch auf Telnyx");
  await nachbau.nimmZurueck(haltZweiter);
  await alleGeladen(server);

  assert.deepEqual({ preise: await preiseIn(db), fehler: server.flatMap(zeilenZurPreisliste) }, { preise: 3, fehler: [] });
});

test("Wird Hermes beim Laden der Preisliste abgeschaltet, endet es ohne auf sie zu warten, und nichts von ihr ist gespeichert", ZEITGRENZE, async (t) => {
  const db = await angelegteDatenbank(t);
  if (!db) return;
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, sendeAnfangUndBleibHaengen(DREI_ZEILEN));
  const { srv, geladen } = await starte(t, db, umgebung);
  await laedtNoch([{ geladen }], datei.warteAufAnfragen(t, 1));

  const beendet = once(srv.child, "exit");
  srv.child.kill("SIGTERM");
  const [exitCode] = await beendet;

  assert.deepEqual({ exitCode, preise: await preiseIn(db) }, { exitCode: 0, preise: 0 });
});

function* grosseListe() {
  yield KOPFZEILE;
  for (let beginn = 0; beginn < GROSSE_LISTE_ZEILEN; beginn += ZEILEN_JE_STUECK) {
    yield Array.from({ length: ZEILEN_JE_STUECK }, (_leer, stelle) => `DE,Germany,,${49_000_000 + beginn + stelle},${BESCHREIBUNG},60,60,0.0100,,NO\n`).join("");
  }
}

test("Lädt Hermes 200.000 Preise, wächst sein Speicher um weniger als die halbe Datei", ZEITGRENZE_GROSSE_LISTE, async (t) => {
  const db = await angelegteDatenbank(t);
  if (!db) return;
  const freigabe = Promise.withResolvers();
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, (antwort) => freigabe.promise.then(() => sendeStueckweise(grosseListe())(antwort)));
  const { srv, geladen } = await starte(t, db, umgebung);
  await laedtNoch([{ geladen }], datei.warteAufAnfragen(t, 1));

  const vorher = await speicherSpitzeDesKindes(srv.child);
  freigabe.resolve();
  await geladen();
  const gewachsenBytes = ((await speicherSpitzeDesKindes(srv.child)) - vorher) * BYTES_JE_KIB;

  assert.equal(await preiseIn(db), 200_000);
  const dateiBytes = grosseListe().reduce((summe, stueck) => summe + Buffer.byteLength(stueck), 0);
  assert.ok(gewachsenBytes < dateiBytes / 2, `der Speicher wächst um ${gewachsenBytes} Bytes, die Datei hat ${dateiBytes} Bytes`);
});
