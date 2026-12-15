import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { KEINE_TELEMETRIE } from "../../src/utils/telemetrie.ts";
import { anfrageMessung, ECHTE_ZEIT } from "../../src/utils/anfrage-messung.ts";

const NS_JE_MS = 1_000_000n;
const LANGSAME_ANFRAGE_MS = 500n;
const MAX_LANGSAM_JE_STUNDE = 20;
const ANFRAGEN_IN_DERSELBEN_STUNDE = MAX_LANGSAM_JE_STUNDE + 5;
const FESTE_UHRZEIT_MS = 1_800_000_000_000;

test("langsam-zeilen-zaehlen-je-echter-stunde: mit der Uhrzeit der Zeitquelle schreibt Hermes in derselben Stunde hoechstens 20 Langsam-Zeilen", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FESTE_UHRZEIT_MS });
  let nanos = 0n;
  const zeilen = [];
  const middleware = anfrageMessung(KEINE_TELEMETRIE, {
    zeit: { hrtime: () => nanos, jetzt: ECHTE_ZEIT.jetzt },
    schreibe: (zeile) => zeilen.push(zeile),
  });

  for (let anfrage = 0; anfrage < ANFRAGEN_IN_DERSELBEN_STUNDE; anfrage += 1) {
    const res = new EventEmitter();
    res.statusCode = 200;
    middleware({ method: "GET", originalUrl: "/langsam" }, res, () => {});
    nanos += LANGSAME_ANFRAGE_MS * NS_JE_MS;
    res.emit("close");
  }

  assert.equal(
    zeilen.length,
    MAX_LANGSAM_JE_STUNDE,
    "ECHTE_ZEIT.jetzt liest die Uhrzeit aus der Zeitquelle (jetztMs); alle Anfragen liegen in derselben Stunde, also nur 20 Zeilen (MAX_LANGSAM_JE_STUNDE in src/utils/anfrage-messung.ts)",
  );
});
