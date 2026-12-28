import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ankerAmTitel, ankerBeiDerRede, ankerBeiKleopatrasAnruf, ankerBeimKlingeln, ankerImSchlafzimmer, zoomImSchlafzimmer } from "../src/scripts/geschichte/anker.js";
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

  for (const { name, card, phone, middleOfPhone } of [
    { name: "Neben der Karte ist viel Platz: Das Telefon des Kochs klingelt an seinem gewohnten Platz", card: 60, phone: 10, middleOfPhone: 0.87 },
    { name: "Neben die Karte passt das Telefon gerade noch: Es klingelt in der Mitte der freien Fläche", card: 84, phone: 10, middleOfPhone: 0.92 },
    { name: "Neben die Karte passt das Telefon nicht: Es wartet rechts außerhalb des Bildes", card: 90, phone: 10, middleOfPhone: 1.07 },
  ]) {
    test(name, () => assert.equal(rounded(ankerBeimKlingeln({ breite: 100, karteRechts: card, telefonBreite: phone })), middleOfPhone));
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
    { name: "Handy: Dafür müsste es zu klein werden, es bleibt in voller Größe und zeigt nur Caesar", width: 70, zoom: 1 },
  ]) {
    test(name, () => assert.equal(rounded(zoomImSchlafzimmer({ breite: width, vomTelefonZumKopf: 74, telefonBreite: 16 })), zoom));
  }
});

describe("Geschichte: Im Senat ist jeder ganz zu sehen oder gar nicht", () => {
  const SENATE = { mitte: 120, mittigBis: 200, linksHoechstens: 90, rechts: Object.values({ bothSenators: 200, oneSenator: 180, phoneOnly: 160 }), caesar: { von: 100, bis: 135 }, telefon: 0.3 };

  for (const { name, width, middleOfCaesar } of [
    { name: "Der ganze Senat passt ins Fenster: Das Rednerpult steht in der Mitte", width: 200, middleOfCaesar: 0.5 },
    { name: "Halbes Fenster: Rechts sind beide Senatoren noch ganz zu sehen", width: 125, middleOfCaesar: 0.36 },
    { name: "Schmales Fenster: Rechts ist ein Senator ganz zu sehen", width: 100, middleOfCaesar: 0.4 },
    { name: "Handy: Rechts endet das Bild hinter Caesars Telefon", width: 80, middleOfCaesar: 0.5 },
  ]) {
    test(name, () => assert.equal(rounded(ankerBeiDerRede({ breite: width, ortX: 120 }, SENATE)), middleOfCaesar));
  }

  for (const { name, width, middleOfPhone } of [
    { name: "Kleopatra ruft an und Caesar passt neben das Telefon: Er bleibt ganz im Bild", width: 180, middleOfPhone: 0.3 },
    { name: "Kleopatra ruft an und Caesar wäre angeschnitten: Das Telefon rückt nach links, bis er nicht mehr zu sehen ist", width: 100, middleOfPhone: 0.15 },
  ]) {
    test(name, () => assert.equal(rounded(ankerBeiKleopatrasAnruf({ breite: width, telefonX: 150 }, SENATE)), middleOfPhone));
  }
});

describe("Geschichte: Am Tisch des Gastmahls ist kein Gast angeschnitten", () => {
  const TABLE = [{ von: 0, bis: 200, abZoom: 0.7 }, { von: 20, bis: 120, abZoom: 0 }];

  for (const { name, width, middle, zoom } of [
    { name: "Das Fenster ist breiter als der Tisch: Alle Gäste sitzen in voller Größe da", width: 220, middle: 100, zoom: 1 },
    { name: "Halbes Fenster: Das Bild wird kleiner, bis alle Gäste hineinpassen", width: 150, middle: 100, zoom: 0.75 },
    { name: "Schmales Fenster: Zu sehen sind die Gäste in der Mitte, in voller Größe", width: 130, middle: 70, zoom: 1 },
    { name: "Handy: Auch die Gäste in der Mitte werden kleiner, bis sie hineinpassen", width: 80, middle: 70, zoom: 0.8 },
  ]) {
    test(name, () => assert.deepEqual(tafelImBild(TABLE, width), { mitte: middle, zoom }));
  }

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
