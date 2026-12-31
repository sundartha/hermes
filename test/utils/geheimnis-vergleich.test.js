import assert from "node:assert/strict";
import { test } from "node:test";

import { safeEqual } from "../../src/utils/eingang.ts";

const GEHEIMNIS = "geheimnis-abc";

for (const { angabe, vorgelegt, passt } of [
  { angabe: "das Geheimnis selbst", vorgelegt: "geheimnis-abc", passt: true },
  { angabe: "eine leere Angabe", vorgelegt: "", passt: false },
  { angabe: "gar keine Angabe", vorgelegt: undefined, passt: false },
  { angabe: "ein gleich langer falscher Wert", vorgelegt: "geheimnis-abd", passt: false },
  { angabe: "nur der Anfang des Geheimnisses", vorgelegt: "geheimnis-ab", passt: false },
  { angabe: "das Geheimnis mit Anhang", vorgelegt: "geheimnis-abcx", passt: false },
])
  test(`Ein Geheimnis öffnet nur sich selbst: ${angabe} wird ${passt ? "angenommen" : "abgelehnt"}`, () => {
    assert.equal(safeEqual(vorgelegt, GEHEIMNIS), passt);
  });
