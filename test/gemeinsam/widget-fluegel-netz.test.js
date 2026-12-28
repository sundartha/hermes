import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDeformContext, deform } from "../../src/ui/widgets/gemeinsam/fluegel-netz.ts";
import { fluegelBrowser } from "../helpers/fluegel-browser.js";

const BILD = { naturalWidth: 224, naturalHeight: 224 };
const GITTER = { spalten: 8, zeilen: 12, wurzel: { anteilX: 0.26, anteilY: 0.86 } };
const RUHE = { flap: 0, bend: 0, compression: 0, tipLag: 0 };
const TOLERANZ_PX = 0.5;

for (const { verhalten, bewegung, spalte, zeile, erwartet } of [
  { verhalten: "Bei einem vollen Schlag bleibt der Flügel an seiner Wurzel stehen", bewegung: { flap: 1 }, spalte: 2, zeile: 10, erwartet: { x: 56, y: 186.7 } },
  { verhalten: "Bei einem vollen Schlag schwingt die Flügelspitze weit aus", bewegung: { flap: 1 }, spalte: 8, zeile: 0, erwartet: { x: 268, y: 49.1 } },
  { verhalten: "Die Flügelspitze schwingt in Schlagrichtung nach", bewegung: { tipLag: 1 }, spalte: 8, zeile: 0, erwartet: { x: 262, y: 40.8 } },
  { verhalten: "Zieht sich der Flügel zusammen, rückt die Spitze um gut ein Viertel zur Wurzel hin", bewegung: { compression: 1 }, spalte: 8, zeile: 0, erwartet: { x: 177.6, y: 53.9 } },
  { verhalten: "Zieht sich der Flügel zusammen, rückt seine Mitte weniger stark zur Wurzel hin als die Spitze", bewegung: { compression: 1 }, spalte: 5, zeile: 5, erwartet: { x: 130.5, y: 104.8 } },
]) {
  test(verhalten, () => {
    const netz = buildDeformContext(BILD, GITTER, fluegelBrowser().host.ownerDocument);
    deform(netz, { ...RUHE, ...bewegung }, netz.live);
    const stelle = (zeile * (GITTER.spalten + 1) + spalte) * 2;
    const [x, y] = netz.live.slice(stelle, stelle + 2);
    const abstandPx = Math.hypot(x - erwartet.x, y - erwartet.y);
    assert.ok(abstandPx <= TOLERANZ_PX, `Gitterpunkt in Spalte ${spalte}, Zeile ${zeile} liegt bei ${x.toFixed(1)} / ${y.toFixed(1)} px, erwartet ${erwartet.x} / ${erwartet.y} px (± ${TOLERANZ_PX})`);
  });
}
