import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";

import { KEINE_TELEMETRIE } from "../../src/utils/telemetrie.ts";
import { anfrageMessung } from "../../src/utils/anfrage-messung.ts";

const DREIHUNDERT_MS_IN_NS = 300_000_000n;

test("Die Zeile zu einer langsamen Anfrage verrät weder Token noch Kennung noch Rufnummer", () => {
  const zeilen = [];
  let nanos = 0n;
  const middleware = anfrageMessung(KEINE_TELEMETRIE, {
    zeit: { hrtime: () => nanos, jetzt: () => 0 },
    schreibe: (zeile) => zeilen.push(zeile),
  });
  const anfrage = {
    method: "POST",
    originalUrl: "/gibt/es/nicht/4711?token=geheim",
    headers: { authorization: "Bearer geheim" },
    body: { nummer: "+4915112345678" },
  };
  const antwort = Object.assign(new EventEmitter(), { statusCode: 404 });

  middleware(anfrage, antwort, () => {});
  nanos += DREIHUNDERT_MS_IN_NS;
  antwort.emit("close");

  assert.equal(zeilen.length, 1, "zur langsamen Anfrage gibt es genau eine Zeile");
  assert.doesNotMatch(zeilen[0], /geheim|4711|4915112345678/);
});
