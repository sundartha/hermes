import assert from "node:assert/strict";
import { rechtstext } from "./vertragsbestaetigung-ablauf.js";

const FIRMA = "Sundartha UG (haftungsbeschränkt)";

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
    impressum?.text.split("\n").includes(anschrift),
    `die Anschrift „${anschrift}“ ist die ganze Anschrift aus dem Impressum: „${impressum?.text}“`,
  );
  assert.deepEqual(
    rest,
    ["kontakt@sundartha.com", ...links],
    "danach stehen nur noch Kontaktadresse, Impressum und Datenschutz in der Sprache der Mail",
  );
}
