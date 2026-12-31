import assert from "node:assert/strict";
import { test } from "node:test";

import { starteGeteiltesHermes } from "./elevenlabs-waehlt-geteilt.js";

const ZEITGRENZE_MS = 120_000;
const ERSTES_ZIEL = "+4915112997501";
const ZWEITES_ZIEL = "+4915112997502";
const DRITTES_ZIEL = "+4915112997503";

test("ERÖFFNUNG-4: bricht ein Kunde einen seiner zwei Anrufe ab, bevor Telnyx ihn gemeldet hat, kann er sofort den nächsten starten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const geteilt = await starteGeteiltesHermes(t, { kennung: "abbruch_platz", faelle: 1 });
  const fall = await geteilt.naechsterFall();
  const ersterAnruf = await fall.starteAngenommen(ERSTES_ZIEL);
  await fall.starteAngenommen(ZWEITES_ZIEL);
  const abgelehnt = await fall.starte(DRITTES_ZIEL);
  assert.deepEqual({ status: abgelehnt.status, grund: abgelehnt.koerper.reason }, { status: 429, grund: "gleichzeitig_limit" }, "mit zwei laufenden Anrufen ist der Kunde voll");

  const { status, line_hangup_confirmed: aufgelegt } = await fall.brichAb(ersterAnruf);
  assert.deepEqual({ status, aufgelegt }, { status: "cancelled", aufgelegt: false });

  const danach = await fall.starte(DRITTES_ZIEL);
  assert.equal(danach.status, 200, `der Platz des abgebrochenen Anrufs ist frei: ${JSON.stringify(danach.koerper)}`);
});
