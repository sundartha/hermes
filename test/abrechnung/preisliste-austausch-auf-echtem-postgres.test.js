import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { macheAbrechnungsdaten } from "../../src/billing/eingang.ts";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { prozessAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import {
  PREISE_ALT,
  PREISE_NEU,
  preiseAusDenUsa,
  PREISLISTE_ERFRAGEN,
  sendeGanz,
  sendeStueckweise,
  starteTelnyxMitPreisliste,
  telnyxNenntPreisliste,
  ZWEI_FASSUNGEN,
} from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 180_000 });
const LAUF = "preisliste";
const TAG_MS = 86_400_000;
const STUECKE = 60;
const ZEILEN_JE_STUECK = 1_000;
const BESCHREIBUNG = "Beschreibung ".repeat(80);

async function hermesEinenTagSpaeter(t, db, umgebung) {
  const srv = await prozessAnAdresse(t, db.adresse, umgebung);
  await srv.hintergrund.abwarten();
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();
  await srv.uhr.vorstellen(TAG_MS);
  return srv;
}

const preiseIn = (db) =>
  mitVerbindung(db.adresse, async (verbindung) => {
    await verbindung.query("SET lock_timeout = '10s'");
    const runner = { withClient: (arbeit) => arbeit(verbindung) };
    const { preisliste } = macheAbrechnungsdaten({ runner, schreiber: runner });
    return preiseAusDenUsa(preisliste.preisJeMinute);
  });

function* sechzigMegabyteAndereZiele() {
  for (let stueck = 0; stueck < STUECKE; stueck += 1) {
    yield Array.from({ length: ZEILEN_JE_STUECK }, (_leer, zeile) => `GB,United Kingdom,,${44_000_000 + stueck * ZEILEN_JE_STUECK + zeile},${BESCHREIBUNG},60,60,0.0100,,NO\n`).join("");
  }
}

function neueFassungMitHalt() {
  const grossteilGelesen = Promise.withResolvers();
  const freigabe = Promise.withResolvers();
  async function* stuecke() {
    yield ZWEI_FASSUNGEN.neu;
    yield* sechzigMegabyteAndereZiele();
    grossteilGelesen.resolve();
    await freigabe.promise;
  }
  return { sende: sendeStueckweise(stuecke()), grossteilGelesen: grossteilGelesen.promise, freigeben: freigabe.resolve };
}

async function mittenImAustausch(t, db) {
  const { umgebung, nenneNeueFassung } = await starteTelnyxMitPreisliste(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  const srv = await hermesEinenTagSpaeter(t, db, umgebung);
  const neue = neueFassungMitHalt();
  await nenneNeueFassung(neue.sende);
  const lauf = srv.hintergrund.starte(LAUF);
  await Promise.race([neue.grossteilGelesen, lauf]);
  return { srv, lauf, freigeben: neue.freigeben };
}

test("Während Hermes eine neue Preisliste lädt, gelten alle alten Preise, danach nur die neuen", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const { lauf, freigeben } = await mittenImAustausch(t, db);
  assert.deepEqual(await preiseIn(db), PREISE_ALT, "während des Ladens");

  freigeben();
  await lauf;
  assert.deepEqual(await preiseIn(db), PREISE_NEU, "nach dem Laden");
});

test("Wird Hermes beim Austausch der Preisliste abgeschaltet, endet es ohne Fehler, und die alten Preise gelten weiter", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const { srv, lauf } = await mittenImAustausch(t, db);
  const laufende = Promise.allSettled([lauf]);

  const beendet = once(srv.child, "exit");
  srv.child.kill("SIGTERM");
  const [exitCode] = await beendet;
  await laufende;

  assert.deepEqual({ exitCode, preise: await preiseIn(db) }, { exitCode: 0, preise: PREISE_ALT });
});

test("Hat ein anderer Server die neue Preisliste inzwischen geladen, lädt der zweite sie nicht noch einmal", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const { nachbau, umgebung, zurueckziehen } = await starteTelnyxMitPreisliste(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  const erster = await hermesEinenTagSpaeter(t, db, umgebung);
  const zweiter = await hermesEinenTagSpaeter(t, db, umgebung);
  await zurueckziehen();
  const antwortAnZweiten = await nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, ausbleibt: true });
  const { datei } = await telnyxNenntPreisliste(t, nachbau, sendeGanz(ZWEI_FASSUNGEN.neu));

  const laufDesZweiten = zweiter.hintergrund.starte(LAUF);
  await Promise.race([nachbau.warteAufAnfragen(t, PREISLISTE_ERFRAGEN, 2), laufDesZweiten]);
  await erster.hintergrund.starte(LAUF);
  await nachbau.nimmZurueck(antwortAnZweiten);
  await laufDesZweiten;

  assert.deepEqual({ dateiGeladen: datei.anfragen.length, preise: await preiseIn(db) }, { dateiGeladen: 1, preise: PREISE_NEU });
});
