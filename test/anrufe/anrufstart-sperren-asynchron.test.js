import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufstartOhneDatenbank } from "../gemeinsam/anrufstart-ohne-datenbank.js";

for (const { fall, eingefroren, pausiert, ausgang, spur } of [
  {
    fall: "Greift keine Sperre, wird gewählt",
    eingefroren: false,
    pausiert: false,
    ausgang: "gestartet",
    spur: ["leitung-belegt", "start-vermerkt", "gewaehlt", "zeitgrenzen-gestellt"],
  },
  { fall: "Greift OUTBOUND_FROZEN, wird nicht gewählt", eingefroren: true, pausiert: false, ausgang: "abgesperrt", spur: ["beendet:outbound-frozen"] },
  { fall: "Greift die Anrufpause, wird nicht gewählt", eingefroren: false, pausiert: true, ausgang: "abgesperrt", spur: ["beendet:anrufpause"] },
  { fall: "Greifen beide, nennt das Ende OUTBOUND_FROZEN", eingefroren: true, pausiert: true, ausgang: "abgesperrt", spur: ["beendet:outbound-frozen"] },
])
  test(`Anrufstart, Sperren kommen erst mit der Antwort der Datenbank: ${fall}`, async () => {
    const anrufstart = anrufstartOhneDatenbank({ eingefroren: async () => eingefroren, pausiert: async () => pausiert });
    assert.equal(await anrufstart.fuehreAus(), ausgang);
    assert.deepEqual(anrufstart.spur, spur);
  });
