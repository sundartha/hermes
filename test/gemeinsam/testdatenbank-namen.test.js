import assert from "node:assert/strict";
import { test } from "node:test";

import { maskNumbersInText } from "../../src/utils/eingang.ts";
import { nameMitProzess } from "./testdatenbank-namen.js";

const VIELE = 20_000;

for (const prozess of ["5777", "4194304"]) {
  test(`Hermes hält den Namen einer Testrolle aus Prozess ${prozess} nie für eine Rufnummer und zeigt ihn im Protokoll ganz`, (t) => {
    const vorher = process.env.HERMES_TESTDATENBANK_PROZESS;
    t.after(() => {
      if (vorher === undefined) delete process.env.HERMES_TESTDATENBANK_PROZESS;
      else process.env.HERMES_TESTDATENBANK_PROZESS = vorher;
    });
    process.env.HERMES_TESTDATENBANK_PROZESS = prozess;

    const rollen = Array.from({ length: VIELE }, () => `${nameMitProzess("test")}_Zwischen`);

    assert.deepEqual(rollen.filter((rolle) => maskNumbersInText(rolle) !== rolle).slice(0, 3), []);
  });
}
