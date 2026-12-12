import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { updateArtBestimmen } from "../../tools/mutation-laeufe.mjs";

const lesen = (pfad) => readFileSync(new URL(`../../${pfad}`, import.meta.url), "utf8");
const npm = (name, alt, neu) => ({ name, alt, neu });
const action = (name, alt, neu) => ({ name, alt, neu, oekosystem: "actions" });

const WARTEZEITEN = "test/sicherheit/abhaengigkeits-updates-wartezeiten.test.js";
const PRUEFER = "test/werkzeuge/pruefer-eingabe.test.js";
const NACHKONTROLLE = "test/werkzeuge/deploy-nachkontrolle.test.js";

const ZEILEN = [
  {
    zeile: "Patch",
    arten: [
      ["patch", { pakete: [npm("a", "1.2.3", "1.2.4")] }],
      ["actions", { pakete: [action("actions/checkout", "v4.1.0", "v4.2.0")] }],
    ],
    belege: [
      [WARTEZEITEN, "wartet wirksam"],
      [PRUEFER, "Minor ohne Changelog steht in fehlend, Patch ohne Changelog nicht"],
    ],
  },
  {
    zeile: "Minor",
    arten: [["minor", { pakete: [npm("a", "1.2.3", "1.3.0")] }]],
    belege: [
      [PRUEFER, "Minor ohne Changelog steht in fehlend, Patch ohne Changelog nicht"],
    ],
  },
  {
    zeile: "Major",
    arten: [
      ["major", { pakete: [npm("typescript", "6.0.3", "7.0.0"), npm("eslint", "9.1.0", "9.1.2")] }],
      ["major", { pakete: [action("actions/checkout", "v4", "v5")] }],
    ],
    belege: [
      [WARTEZEITEN, "Major nie in einer Gruppe"],
    ],
  },
  {
    zeile: "Nachkontrolle und Revert-PR",
    arten: [],
    belege: [
      [NACHKONTROLLE, "falscher Commit bis Fristende: genau ein Revert-PR mit dem Update-Token und ein Issue"],
      [NACHKONTROLLE, "zweiter Lauf zum selben Commit: kein zweiter PR, das Issue wird ersetzt"],
      [NACHKONTROLLE, "Token fehlt: rot, kein PR, Issue mit Hinweis auf den Handweg"],
    ],
  },
  {
    zeile: "Sperrliste",
    arten: [],
    belege: [
      [WARTEZEITEN, "Sperrliste: ein Eintrag ohne Grund wird rot"],
      [WARTEZEITEN, "Sperrliste: ein abgelaufenes Datum wird rot"],
    ],
  },
];

for (const { zeile, arten, belege } of ZEILEN) {
  test(`Gesamtprobe, Zeile ${zeile}: jede Art wird erkannt und jeder belegende Test existiert`, () => {
    for (const [erwartet, eingabe] of arten) {
      assert.equal(updateArtBestimmen(eingabe), erwartet);
    }
    assert.ok(belege.length > 0);
    for (const [datei, name] of belege) {
      assert.ok(lesen(datei).includes(name), `${datei}: Test "${name}" fehlt`);
    }
  });
}
