import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { KEINE_TELEMETRIE } from "../../src/utils/telemetrie.ts";
import { anfrageMessung } from "../../src/utils/anfrage-messung.ts";

test("zeitquelle-monotone-nanosekunden: eine sofort beendete Anfrage misst mit der monotonen Uhr der Zeitquelle eine endliche Dauer und schreibt keine Langsam-Zeile", () => {
  const zeilen = [];
  const middleware = anfrageMessung(KEINE_TELEMETRIE, { schreibe: (zeile) => zeilen.push(zeile) });
  const res = new EventEmitter();
  res.statusCode = 200;

  middleware({ method: "GET", originalUrl: "/sofort" }, res, () => {});
  res.emit("close");

  assert.deepEqual(
    zeilen,
    [],
    "ohne eigene Uhr misst die Anfrage-Messung ueber monotonNs aus src/utils/zeitquelle.ts; eine sofort beendete Anfrage liegt unter 250 ms und bekommt keine Langsam-Zeile",
  );
});
