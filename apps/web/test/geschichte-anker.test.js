import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ankerAmTitel, ankerBeimKlingeln, ankerImSchlafzimmer } from "../src/scripts/geschichte/anker.js";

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
    { name: "Dafür müsste Caesar zu weit an den Rand: Er rückt nach links, bis vom Telefon nichts mehr zu sehen ist", distance: 69, phone: 16, middleOfHead: 0.59 },
    { name: "Das Telefon am Bett ist ohnehin außerhalb des Bildes: Caesar bleibt an seinem gewohnten Platz", distance: 90, phone: 16, middleOfHead: 0.62 },
  ]) {
    test(name, () => assert.equal(rounded(ankerImSchlafzimmer({ breite: 100, vomTelefonZumKopf: distance, telefonBreite: phone })), middleOfHead));
  }
});
