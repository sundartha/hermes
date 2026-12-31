import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ankerAmTitel, ankerBeiDerRede, ankerImSchlafzimmer, kopfAmBett, zoomBeimGespraech, zoomImSchlafzimmer } from "../src/scripts/geschichte/anker.js";
import { hebung } from "../src/scripts/geschichte/kamera.js";
import { istNieAngeschnitten } from "../src/scripts/geschichte/statisten.js";
import { tafelImBild } from "../src/scripts/geschichte/tafel.js";

const TWO_DIGITS = 2;
const rounded = (value) => Number(value.toFixed(TWO_DIGITS));

describe("Geschichte: Ein Telefon ist ganz zu sehen oder gar nicht", () => {
  for (const { name, window, distance, middleOfTerrace } of [
    { name: "Das Telefon am Bett ist auf dem Titelbild weit außerhalb: Die Terrasse steht in der Mitte", window: 100, distance: 60, middleOfTerrace: 0.5 },
    { name: "Vom Telefon wäre auf dem Titelbild ein schmaler Rest zu sehen: Die Terrasse rückt nach rechts, bis er weg ist", window: 100, distance: 45, middleOfTerrace: 0.57 },
    { name: "Das Fenster ist breiter als das gezeichnete Bild und zeigt einen Rest vom Telefon: Die Terrasse rückt nach rechts, bis er weg ist", window: 140, distance: 65, middleOfTerrace: 0.58 },
    { name: "Das Telefon ist auf dem Titelbild ganz zu sehen: Die Terrasse steht in der Mitte", window: 100, distance: 30, middleOfTerrace: 0.5 },
  ]) {
    test(name, () => assert.equal(rounded(ankerAmTitel({ breite: 100, fensterBreite: window, vonDerMitteZumTelefon: distance, telefonBreite: 16 })), middleOfTerrace));
  }

  for (const { name, distance, phone, middleOfHead } of [
    { name: "Das Telefon am Bett passt links von Caesar ins Bild: Caesar bleibt an seinem gewohnten Platz", distance: 50, phone: 16, middleOfHead: 0.62 },
    { name: "Das Telefon am Bett wäre angeschnitten: Caesar rückt nach rechts, bis es ganz zu sehen ist", distance: 63, phone: 16, middleOfHead: 0.73 },
    { name: "Dafür müsste Caesar zu weit an den Rand: Er rückt nach links, bis vom Telefon nichts mehr zu sehen ist", distance: 73, phone: 20, middleOfHead: 0.61 },
    { name: "Das Telefon am Bett ist ohnehin außerhalb des Bildes: Caesar bleibt an seinem gewohnten Platz", distance: 90, phone: 16, middleOfHead: 0.62 },
  ]) {
    test(name, () => assert.equal(rounded(ankerImSchlafzimmer({ breite: 100, vomTelefonZumKopf: distance, telefonBreite: phone })), middleOfHead));
  }

  for (const { name, width, zoom } of [
    { name: "Telefon und Caesar passen nebeneinander ins Schlafzimmer: Es bleibt in voller Größe", width: 110, zoom: 1 },
    { name: "Halbes Fenster: Das Schlafzimmer wird etwas kleiner, damit Telefon und Caesar zusammen zu sehen sind", width: 90, zoom: 0.9 },
    { name: "Handy: Dafür müsste es zu klein werden, es bleibt in voller Größe", width: 70, zoom: 1 },
  ]) {
    test(name, () => assert.equal(rounded(zoomImSchlafzimmer({ breite: width, vomTelefonZumKopf: 74, telefonBreite: 16 })), zoom));
  }

  for (const { name, windowPx, width, head } of [
    { name: "Am Handy rückt Caesars Bett an das Telefon heran, bis beide zusammen im Bild sind", windowPx: 390, width: 80, head: 72.4 },
    { name: "Im halben Fenster passen beide ohnehin ins Bild: Das Bett bleibt an seinem Platz", windowPx: 900, width: 110, head: 90 },
  ]) {
    test(name, () => assert.equal(rounded(kopfAmBett({ fensterPx: windowPx, breite: width }, { links: 10, telefonBreite: 16, kopf: 90 })), head));
  }
});

describe("Geschichte: Personen und Telefone stehen über den Tasten", () => {
  for (const { name, buttons, table, lift } of [
    { name: "Die Tasten enden unter der Tischkante: Die Szene bleibt stehen", buttons: 12, table: 20, lift: 0 },
    { name: "Die Tasten reichen genau bis zur Tischkante: Die Szene bleibt stehen", buttons: 20, table: 20, lift: 0 },
    { name: "Safaris Leiste schiebt die Tasten über die Tischkante: Die Szene steigt um den Rest", buttons: 33, table: 20, lift: 13 },
  ]) {
    test(name, () => assert.equal(hebung(buttons, table), lift));
  }

  for (const { name, buttons, zoom } of [
    { name: "Die Tasten liegen tief: Taverne und Senat bleiben in voller Größe", buttons: 28, zoom: 1 },
    { name: "Die Tasten liegen höher: Taverne und Senat werden kleiner, damit das Gespräch über den Köpfen Platz hat", buttons: 38, zoom: 0.85 },
    { name: "Die Tasten liegen sehr hoch: Kleiner als 68 Prozent werden Taverne und Senat nicht", buttons: 60, zoom: 0.68 },
  ]) {
    test(name, () => assert.equal(rounded(zoomBeimGespraech(buttons)), zoom));
  }
});

describe("Geschichte: Im Senat ist jeder ganz zu sehen oder gar nicht", () => {
  const SENATE = { mitte: 120, mittigBis: 200, linksHoechstens: 90, rechts: Object.values({ bothSenators: 200, oneSenator: 180, phoneOnly: 160 }) };

  for (const { name, width, middleOfCaesar } of [
    { name: "Der ganze Senat passt ins Fenster: Das Rednerpult steht in der Mitte", width: 200, middleOfCaesar: 0.5 },
    { name: "Halbes Fenster: Rechts sind beide Senatoren noch ganz zu sehen", width: 125, middleOfCaesar: 0.36 },
    { name: "Schmales Fenster: Rechts ist ein Senator ganz zu sehen", width: 100, middleOfCaesar: 0.4 },
    { name: "Handy: Rechts endet das Bild hinter Caesars Telefon", width: 80, middleOfCaesar: 0.5 },
  ]) {
    test(name, () => assert.equal(rounded(ankerBeiDerRede({ breite: width, ortX: 120 }, SENATE)), middleOfCaesar));
  }
});

describe("Geschichte: Am Tisch des Gastmahls ist kein Gast angeschnitten", () => {
  const TABLE = { von: 20, bis: 120 };

  for (const { name, width, zoom } of [
    { name: "Halbes Fenster: Das Bild wird größer, bis die Gäste es füllen", width: 125, zoom: 1.25 },
    { name: "Die Gäste passen genau ins Fenster: Sie sitzen in voller Größe da", width: 100, zoom: 1 },
    { name: "Handy: Das Bild wird kleiner, bis die Gäste hineinpassen", width: 80, zoom: 0.8 },
  ]) {
    test(name, () => assert.deepEqual(tafelImBild(TABLE, width), { mitte: 70, zoom }));
  }

  test("Breites Fenster: Die Gäste werden nur so groß, dass der Zettel über Caesar noch Platz hat", () => {
    const WIDE_WINDOW = 150;
    assert.deepEqual(tafelImBild({ ...TABLE, zoomHoechstens: 1.05 }, WIDE_WINDOW), { mitte: 70, zoom: 1.05 });
  });

  const STOPS = [{ from: 0, to: 100 }, { from: 50, to: 150 }].map(Object.values);

  for (const { name, guest, isSeated } of [
    { name: "Ein Gast, der bei jedem Halt ganz im Bild ist, sitzt da", guest: { von: 60, bis: 80 }, isSeated: true },
    { name: "Ein Gast, der bei keinem Halt im Bild ist, sitzt da", guest: { von: 200, bis: 220 }, isSeated: true },
    { name: "Ein Gast, den bei einem Halt der linke Rand schneidet, fehlt", guest: { von: 40, bis: 60 }, isSeated: false },
    { name: "Ein Gast, den bei einem Halt der rechte Rand schneidet, fehlt", guest: { von: 90, bis: 110 }, isSeated: false },
  ]) {
    test(name, () => assert.equal(istNieAngeschnitten(guest, STOPS), isSeated));
  }
});
