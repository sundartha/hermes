import assert from "node:assert/strict";
import { test } from "node:test";

import { createQueue } from "../../src/nummern/eingang.ts";
import * as utils from "../../src/utils/eingang.ts";

const { zeitplanImProzess } = utils;
const TAKT_MS = 60_000;
const RESERVE_MS = 15 * 60_000;

const naechsteRunde = () => new Promise((weiter) => setImmediate(weiter));

function versprechen() {
  let erfuellen;
  const offen = new Promise((fertig) => {
    erfuellen = fertig;
  });
  return { offen, erfuellen };
}

const taktVonHand = (t, apis = ["setInterval"]) => t.mock.timers.enable({ apis, now: 0 });

test("Ein gestarteter Lauf endet erst, wenn auch die Arbeit fertig ist, die er losgelöst hat, samt deren eigener Folgearbeit", async (t) => {
  taktVonHand(t);
  const erledigt = [];
  const folge = async () => {
    utils.imHintergrund(async () => {
      await naechsteRunde();
      await naechsteRunde();
      erledigt.push("Folge der Folge");
    }, assert.ifError);
    await naechsteRunde();
    erledigt.push("Folge");
  };
  await zeitplanImProzess.plane("mit-folgearbeit", TAKT_MS, async () => {
    utils.imHintergrund(folge, assert.ifError);
    erledigt.push("Lauf");
  });

  await utils.starteGeplantenLauf("mit-folgearbeit");
  assert.deepEqual(erledigt, ["Lauf", "Folge", "Folge der Folge"]);
});

test("Scheitert Arbeit, die ein Lauf losgelöst hat, erfahren es ihr eigener Fehlerweg und der Aufrufer des Laufs", async (t) => {
  taktVonHand(t);
  const gemeldet = [];
  await zeitplanImProzess.plane("mit-scheiternder-folge", TAKT_MS, async () => {
    utils.imHintergrund(
      async () => {
        await naechsteRunde();
        throw new Error("Folgearbeit gescheitert");
      },
      (fehler) => gemeldet.push(fehler.message),
    );
  });

  await assert.rejects(utils.starteGeplantenLauf("mit-scheiternder-folge"), { message: "Folgearbeit gescheitert" });
  assert.deepEqual(gemeldet, ["Folgearbeit gescheitert"]);
});

test("Ein gestarteter Lauf wartet nicht auf Arbeit, die jemand anderes losgelöst hat", async (t) => {
  taktVonHand(t);
  const fremde = versprechen();
  t.after(fremde.erfuellen);
  let gelaufen = 0;
  utils.imHintergrund(() => fremde.offen, assert.ifError);
  await zeitplanImProzess.plane("neben-fremder-arbeit", TAKT_MS, () => {
    gelaufen += 1;
  });

  await utils.starteGeplantenLauf("neben-fremder-arbeit");
  assert.equal(gelaufen, 1);
});

test("Wird ein Name erneut geplant, startet er den neuen Lauf", async (t) => {
  taktVonHand(t);
  const gelaufen = [];
  await zeitplanImProzess.plane("erneut-geplant", TAKT_MS, () => gelaufen.push("alt"));
  await zeitplanImProzess.plane("erneut-geplant", TAKT_MS, () => gelaufen.push("neu"));

  await utils.starteGeplantenLauf("erneut-geplant");
  assert.deepEqual(gelaufen, ["neu"]);
});

test("Ein von Hand gestarteter Lauf zählt für die Überwachung der Zeitpläne als gelaufen", async (t) => {
  taktVonHand(t, ["setInterval", "Date"]);
  const queue = createQueue();
  let gestoert = true;
  await queue.plane("von-hand-puenktlich", TAKT_MS, {
    lauf: () => (gestoert ? Promise.reject(new Error("gestört")) : undefined),
    beiFehler: () => {},
  });
  t.mock.timers.tick(TAKT_MS + RESERVE_MS + 1);
  assert.deepEqual(await queue.ueberfaellige(), ["von-hand-puenktlich"], "ohne gelungenen Lauf ist der Zeitplan überfällig");

  gestoert = false;
  await utils.starteGeplantenLauf("von-hand-puenktlich");
  assert.deepEqual(await queue.ueberfaellige(), []);
});

test("Nach dem Anhalten löst kein Takt mehr aus, und das Anhalten wartet auf den Lauf, den ein Takt schon begonnen hat", async (t) => {
  taktVonHand(t);
  const ereignisse = [];
  await zeitplanImProzess.plane("angehalten", TAKT_MS, async () => {
    ereignisse.push("begonnen");
    await naechsteRunde();
    ereignisse.push("beendet");
  });
  t.mock.timers.tick(TAKT_MS);

  await utils.halteLauftakteAn();
  assert.deepEqual(ereignisse, ["begonnen", "beendet"], "der laufende Lauf ist beim Ende des Anhaltens fertig");
  t.mock.timers.tick(TAKT_MS);
  assert.deepEqual(ereignisse, ["begonnen", "beendet"], "der nächste Takt beginnt keinen Lauf");
});

test("Das Abwarten endet erst, wenn jede offene Arbeit samt ihrer Folgearbeit fertig ist, auch wenn eine davon scheitert", async () => {
  const erledigt = [];
  const gemeldet = [];
  utils.imHintergrund(
    async () => {
      await naechsteRunde();
      throw new Error("Arbeit gescheitert");
    },
    (fehler) => gemeldet.push(fehler.message),
  );
  utils.imHintergrund(async () => {
    await naechsteRunde();
    utils.imHintergrund(async () => {
      await naechsteRunde();
      await naechsteRunde();
      erledigt.push("Folge");
    }, assert.ifError);
    erledigt.push("Arbeit");
  }, assert.ifError);

  await utils.offeneArbeitAbwarten();
  assert.deepEqual({ erledigt, gemeldet }, { erledigt: ["Arbeit", "Folge"], gemeldet: ["Arbeit gescheitert"] });
});

test("Das Abwarten wartet nicht auf Arbeit, die erst nach seinem Aufruf beginnt", async (t) => {
  const vorher = versprechen();
  const spaeter = versprechen();
  t.after(spaeter.erfuellen);
  utils.imHintergrund(() => vorher.offen, assert.ifError);

  const abgewartet = utils.offeneArbeitAbwarten().then(() => "abgewartet");
  utils.imHintergrund(() => spaeter.offen, assert.ifError);
  vorher.erfuellen();
  assert.equal(await Promise.race([abgewartet, naechsteRunde().then(() => "wartet noch")]), "abgewartet");
});
