import assert from "node:assert/strict";
import { test } from "node:test";

import { BREITEN, messe, REGELN, THEMEN, ZUSTAENDE } from "./widget-designregeln.mjs";
import { findChrome } from "./widget-im-rahmen.js";

const chrome = findChrome();
const OPTIONS = { timeout: 300000 };

for (const zustand of ZUSTAENDE) {
  for (const thema of Object.keys(THEMEN)) {
    for (const breite of Object.keys(BREITEN)) {
      test(`Widget im Zustand ${zustand}, Thema ${thema}, Breite ${breite} hält alle Designregeln ein`, OPTIONS, async (t) => {
        assert.ok(chrome, "kein Chromium gefunden (CHROME_BIN setzen): die Designregeln laufen nie ohne Browser");
        const messung = await messe(chrome, { zustand, thema, breite });
        for (const [regel, pruefe] of Object.entries(REGELN)) {
          await t.test(`Regel ${regel}`, () => {
            const befunde = pruefe(messung);
            assert.deepEqual(befunde, [], `${zustand}, ${thema}, ${breite}: Regel ${regel} soll keinen Befund melden:\n${befunde.join("\n")}`);
          });
        }
      });
    }
  }
}
