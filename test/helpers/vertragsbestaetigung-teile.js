import assert from "node:assert/strict";
import { rechtstext } from "./vertragsbestaetigung-ablauf.js";

const FIRMA = "Sundartha UG (haftungsbeschränkt)";

const BELEHRUNG = Object.freeze({
  de: {
    ueberschrift: "WIDERRUFSBELEHRUNG",
    abschnitt: "Widerrufsrecht für Verbraucher",
    teile: ["Widerrufsrecht", "Folgen des Widerrufs", "Muster-Widerrufsformular"],
  },
  en: {
    ueberschrift: "INSTRUCTIONS ON WITHDRAWAL",
    abschnitt: "Right of withdrawal for consumers",
    teile: ["Right of withdrawal", "Effects of withdrawal", "Model withdrawal form"],
  },
});

const woerter = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function stelleDerZeile(text, zeile) {
  const stellen = [...`\n${text}\n`.matchAll(/\n(?=([^\n]*)\n)/g)].filter(
    (treffer) => treffer[1] === zeile,
  );
  assert.equal(stellen.length, 1, `„${zeile}“ steht genau einmal als eigene Zeile in der Mail`);
  return stellen[0].index;
}

export function teileDerMail(text, sprache) {
  const { ueberschrift } = BELEHRUNG[sprache];
  const agbTitel = rechtstext(`terms.${sprache}.json`).title.toUpperCase();
  const belehrungAb = stelleDerZeile(text, ueberschrift);
  const agbAb = stelleDerZeile(text, agbTitel);
  const fussAb = stelleDerZeile(text, FIRMA);
  assert.ok(belehrungAb < agbAb, "die Widerrufsbelehrung steht vor den AGB");
  assert.ok(agbAb < fussAb, "die Fußzeile steht nach den AGB");
  const vorFuss = text.slice(agbAb + agbTitel.length, fussAb);
  assert.match(vorFuss, /\n\n--\n$/, "über der Fußzeile steht nach einer Leerzeile die Trennzeile --");
  return {
    belehrung: text.slice(belehrungAb, agbAb).trim(),
    agb: vorFuss.slice(0, -"--\n".length).trim(),
    fuss: text.slice(fussAb).trim(),
  };
}

export function pruefeBelehrung(belehrung, sprache) {
  const { abschnitt, teile } = BELEHRUNG[sprache];
  const quelle = rechtstext(`terms.${sprache}.json`).sections.find(
    ({ heading }) => heading === abschnitt,
  );
  assert.ok(quelle, `Testaufbau: die AGB (${sprache}) haben den Abschnitt „${abschnitt}“`);
  const absaetze = belehrung.split(/\n{2,}/).slice(1);
  assert.deepEqual(
    absaetze.map((absatz) => absatz.split("\n")[0]),
    teile,
    "die Widerrufsbelehrung hat drei Teile mit eigener Überschrift",
  );
  for (const absatz of absaetze) {
    assert.ok(absatz.split("\n")[1]?.trim(), `unter „${absatz.split("\n")[0]}“ steht der Text`);
  }
  assert.deepEqual(
    woerter(belehrung),
    woerter(quelle.text),
    "die Widerrufsbelehrung enthält jedes Wort des Rechtstexts in derselben Reihenfolge und genau einmal",
  );
}

export function pruefeAgb(agb, sprache) {
  const { sections, note } = rechtstext(`terms.${sprache}.json`);
  const uebrige = sections.filter(({ heading }) => heading !== BELEHRUNG[sprache].abschnitt);
  assert.equal(uebrige.length, sections.length - 1, "Testaufbau: genau ein Abschnitt ist die Belehrung");
  assert.deepEqual(
    agb.split(/\n{2,}/),
    [...uebrige.map(({ heading, text }) => `${heading}\n${text}`), ...(note ? [note] : [])],
    "alle übrigen AGB-Abschnitte stehen wörtlich mit Überschrift in der Reihenfolge der Website, danach der Hinweis",
  );
}

const FUSSZEILE = Object.freeze({
  de: {
    anbieter: "Anbieter",
    land: "Deutschland",
    links: ["Impressum: https://sundartha.com/impressum", "Datenschutz: https://sundartha.com/datenschutz"],
  },
  en: {
    anbieter: "Provider",
    land: "Germany",
    links: ["Legal notice: https://sundartha.com/legal/imprint", "Privacy: https://sundartha.com/legal/privacy"],
  },
});

export function pruefeFusszeile(fuss, sprache) {
  const { anbieter, land, links } = FUSSZEILE[sprache];
  const [firma, anschrift, ...rest] = fuss.split("\n").filter((zeile) => zeile.trim());
  assert.equal(firma, FIRMA);
  assert.ok(anschrift?.endsWith(land), `unter der Firma steht die Anschrift mit Land: „${anschrift}“`);
  const impressum = rechtstext(`imprint.${sprache}.json`).sections.find(
    ({ heading }) => heading === anbieter,
  );
  assert.ok(
    impressum?.text.includes(`, ${anschrift} — `),
    `die Anschrift „${anschrift}“ ist die ganze Anschrift aus dem Impressum: „${impressum?.text}“`,
  );
  assert.deepEqual(
    rest,
    ["kontakt@sundartha.com", ...links],
    "danach stehen nur noch Kontaktadresse, Impressum und Datenschutz in der Sprache der Mail",
  );
}
