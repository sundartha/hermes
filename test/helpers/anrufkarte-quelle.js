import assert from "node:assert/strict";

const DATEIEN = {
  konstanten: () => import("../../src/ui/widgets/call/konstanten.ts"),
  laufzeit: () => import("../../src/ui/widgets/call/laufzeit.ts"),
  anzeige: () => import("../../src/ui/widgets/call/anzeige.ts"),
  ergebnis: () => import("../../src/ui/widgets/call/ergebnis.ts"),
  abfrage: () => import("../../src/ui/widgets/call/abfrage.ts"),
  buesten: () => import("../../src/ui/widgets/call/buesten.ts"),
  satz: () => import("../../src/ui/widgets/call/satz.ts"),
  bewegung: () => import("../../src/ui/widgets/call/bewegung.ts"),
};

export async function ausKarte(datei, name) {
  let grund = "";
  const modul = await DATEIEN[datei]().catch((fehler) => {
    if (fehler.code !== "ERR_MODULE_NOT_FOUND") grund = `: ${fehler.message}`;
    return {};
  });
  assert.notEqual(modul[name], undefined, `src/ui/widgets/call/${datei}.ts stellt ${name} bereit${grund}`);
  return modul[name];
}
