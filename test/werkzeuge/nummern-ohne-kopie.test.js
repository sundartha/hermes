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

const ZUSTAND_IN_DER_NUMMERN_FACHLOGIK = [
  String.raw`\bsave\(`,
  String.raw`\beinreihen\b`,
  String.raw`\brequireState\b`,
  String.raw`\.load\(`,
  String.raw`\bstate\b`,
];
const NUMMERN_FACHLOGIK = [
  "src/nummern/",
  ":(exclude)src/nummern/queue/",
  "src/store/zustand/nummern.ts",
  ":(glob)src/store/nummern-*",
];

function suche(argumente, pfade) {
  const lauf = spawnSync("git", ["grep", "--untracked", "-n", ...argumente, "--", ...pfade], { cwd: WURZEL, encoding: "utf8" });
  if (lauf.status === KEIN_TREFFER) return [];
  assert.equal(lauf.status, 0, `git grep scheitert: ${lauf.stderr}`);
  return lauf.stdout.trim().split("\n");
}

function fundstellen(woerter, ordner) {
  return suche(["-w", ...woerter.flatMap((wort) => ["-e", wort])], [ordner]);
}

function nummernDateien() {
  return suche(["-l", "-e", ""], NUMMERN_FACHLOGIK);
}

test("Nummern ohne Kopie: kein Quelltext unter src/ gleicht eine Kopie der Nummern an, sichert oder schreibt sie nach (gleicheAn, nummerAlsGelesen, auftragAlsGelesen, nummerAusDatenbankUndKopie, nummernSichern, nummernWiederholen, nachschreiben)", () => {
  assert.deepEqual(
    fundstellen(RESTE_DER_KOPIE, "src"),
    [],
    "Nummern stehen nur in der Datenbank; ein Weg, der eine Kopie im Speicher angleicht oder nachschreibt, laesst einen Server nach altem Stand entscheiden",
  );
});

test("Nummern ohne Kopie: die Suche über die Nummern-Fachlogik sieht src/nummern/ ohne queue/, zustand/nummern.ts und die Speicherdateien der Nummern", () => {
  const dateien = nummernDateien();
  assert.ok(dateien.includes("src/nummern/provisioning.ts"), `src/nummern/ fehlt in der Suche: ${dateien.join(", ")}`);
  assert.ok(dateien.includes("src/store/zustand/nummern.ts"), "src/store/zustand/nummern.ts fehlt in der Suche");
  assert.ok(dateien.includes("src/store/nummern-sql.js"), "src/store/nummern-* fehlt in der Suche");
  assert.deepEqual(dateien.filter((datei) => datei.startsWith("src/nummern/queue/")), [], "src/nummern/queue/ ist ausgenommen, dort meint state eine Spalte von pg-boss");
});

test("Nummern ohne Kopie: die Nummern-Fachlogik rechnet auf einem Nummernbild und kennt weder save(), einreihen, requireState, .load( noch state", () => {
  assert.deepEqual(
    suche(["-P", ...ZUSTAND_IN_DER_NUMMERN_FACHLOGIK.flatMap((muster) => ["-e", muster])], NUMMERN_FACHLOGIK),
    [],
    "Nummern stehen nur in der Datenbank; ein Weg in der Nummern-Fachlogik, der den Zustand im Speicher nimmt, lädt oder speichert, kann wieder nach einer alten Kopie entscheiden",
  );
});
