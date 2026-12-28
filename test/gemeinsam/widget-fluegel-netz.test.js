import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDeformContext, deform } from "../../src/ui/widgets/gemeinsam/fluegel-netz.ts";
import { fluegelBrowser } from "../helpers/fluegel-browser.js";

const BILD = { naturalWidth: 224, naturalHeight: 224 };
const GITTER = { spalten: 8, zeilen: 12, wurzel: { anteilX: 0.26, anteilY: 0.86 } };
const VOLLER_SCHLAG = { beat: 0, flap: 1, lift: 0, bend: 0, compression: 0, tipLag: 0, rootRotation: 0, intensity: 1 };

for (const { fall, spalte, zeile, wegPx, toleranzPx } of [
  { fall: "bleibt der Flügel an seiner Wurzel stehen", spalte: 2, zeile: 10, wegPx: 0, toleranzPx: 0.5 },
  { fall: "schwingt die Flügelspitze weit aus", spalte: 8, zeile: 0, wegPx: 65.9, toleranzPx: 1 },
]) {
  test(`Bei einem vollen Schlag ${fall}`, () => {
    const netz = buildDeformContext(BILD, GITTER, fluegelBrowser().host.ownerDocument);
    deform(netz, VOLLER_SCHLAG, netz.live);
    const stelle = (zeile * (GITTER.spalten + 1) + spalte) * 2;
    const weg = Math.hypot(netz.live[stelle] - netz.original[stelle], netz.live[stelle + 1] - netz.original[stelle + 1]);
    assert.ok(Math.abs(weg - wegPx) <= toleranzPx, `Gitterpunkt in Spalte ${spalte}, Zeile ${zeile} bewegt sich ${weg.toFixed(1)} px, erwartet ${wegPx} (± ${toleranzPx})`);
  });
}
