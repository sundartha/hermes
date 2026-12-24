import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const KEIN_TREFFER = 1;
const RESTE_DER_KOPIE = [
  "gleicheAn",
  "gleicheNummerAn",
  "nummerAlsGelesen",
  "auftragAlsGelesen",
  "nummerAusDatenbankUndKopie",
  "nummernSichern",
  "nummernWiederholen",
  "nachschreiben",
];

function fundstellen(woerter, ordner) {
  const suche = spawnSync("git", ["grep", "--untracked", "-n", "-w", ...woerter.flatMap((wort) => ["-e", wort]), "--", ordner], { cwd: WURZEL, encoding: "utf8" });
  if (suche.status === KEIN_TREFFER) return [];
  assert.equal(suche.status, 0, `git grep scheitert: ${suche.stderr}`);
  return suche.stdout.trim().split("\n");
}

test("Nummern ohne Kopie: kein Quelltext unter src/ gleicht eine Kopie der Nummern an, sichert oder schreibt sie nach (gleicheAn, nummerAlsGelesen, auftragAlsGelesen, nummerAusDatenbankUndKopie, nummernSichern, nummernWiederholen, nachschreiben)", () => {
  assert.deepEqual(
    fundstellen(RESTE_DER_KOPIE, "src"),
    [],
    "Nummern stehen nur in der Datenbank; ein Weg, der eine Kopie im Speicher angleicht oder nachschreibt, laesst einen Server nach altem Stand entscheiden",
  );
});
