import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufstartOhneDatenbank } from "../gemeinsam/anrufstart-ohne-datenbank.js";

for (const { name, sekundenSeitAuftrag, ausgang, spur } of [
  {
    name: "Ist die Wartefrist von 120 Sekunden vorbei, endet der Anruf ohne Wahl, auch wenn jetzt eine Leitung frei ist",
    sekundenSeitAuftrag: 120,
    ausgang: "abgelaufen",
    spur: ["beendet:wartefrist"],
  },
  {
    name: "Eine Millisekunde vor Ende der Wartefrist wird der Anruf noch gewählt",
    sekundenSeitAuftrag: 119.999,
    ausgang: "gestartet",
    spur: ["leitung-belegt", "start-vermerkt", "gewaehlt", "zeitgrenzen-gestellt"],
  },
])
  test(name, async () => {
    const anrufstart = anrufstartOhneDatenbank({ sekundenSeitAuftrag });
    assert.equal(await anrufstart.fuehreAus(), ausgang);
    assert.deepEqual(anrufstart.spur, spur);
  });
