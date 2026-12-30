import assert from "node:assert/strict";
import test from "node:test";

import { beurteileAnsturm } from "../../scripts/last/ansturm-urteil.mjs";

const lauf = (durchschnitt, abstand = 0) => ({ gueltig: true, durchschnitt, abstand });

for (const [fall, dieser, fruehereNeuesterZuerst, rot] of [
  ["12 Käufer weniger bei Schwankung 20 sind keine Verschlechterung", lauf(900), [lauf(912, 20)], false],
  ["genau 20 Käufer weniger bei Schwankung 20 sind keine Verschlechterung", lauf(892), [lauf(912, 20)], false],
  ["21 Käufer weniger bei Schwankung 20 sind eine Verschlechterung", lauf(891), [lauf(912, 20)], true],
  ["mehr Käufer als zuvor sind keine Verschlechterung", lauf(950), [lauf(912, 20)], false],
  ["ein Käufer weniger ist eine Verschlechterung, wenn frühere Durchgänge nie schwankten", lauf(999), [lauf(1000, 0)], true],
  ["kam wie zuvor niemand an, ist das keine Verschlechterung", lauf(0), [lauf(0, 0)], false],
  ["ohne früheren Lauf gibt es keine Verschlechterung", lauf(1), [], false],
  ["ein ungültiger Lauf ist nie eine Verschlechterung", { gueltig: false }, [lauf(912, 20)], false],
  ["die eigene Schwankung dieses Laufs entschuldigt nichts", lauf(891, 300), [lauf(912, 20)], true],
  ["von mehreren früheren Läufen gilt die größte Schwankung", lauf(892), [lauf(912, 5), lauf(912, 20), lauf(912, 10)], false],
  ["verglichen wird mit dem neuesten früheren Lauf, nicht mit einem besseren davor", lauf(892), [lauf(912, 20), lauf(990, 5)], false],
  ["verglichen wird mit dem neuesten früheren Lauf, nicht mit einem schlechteren davor", lauf(891), [lauf(912, 20), lauf(800, 5)], true],
  ["von 32,2 auf 12,2 sind es genau 20 Käufer weniger, ein Rechenrest entscheidet nicht", lauf(12.2), [lauf(32.2, 20)], false],
]) {
  test(`Urteil über den Ansturm: ${fall}`, () => {
    assert.equal(beurteileAnsturm({ dieser, fruehere: fruehereNeuesterZuerst }).rot, rot);
  });
}
