import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { callStartAnchorMs, cappedEndedAtMs, classifyCallTime, remainingMaxDurationMs } from "../../src/begriffe/anrufdauer.ts";
import { FROM_SOURCE, openingLineHash } from "../../src/begriffe/ausgehender-anruf.ts";
import { istKlingelRueckfrage } from "../../src/begriffe/rueckfrage.ts";

const JETZT_MS = Date.parse("2026-12-01T10:00:00.000Z");
const VOR_30_S = "2026-12-01T09:59:30.000Z";
const VOR_90_S = "2026-12-01T09:58:30.000Z";
const VOR_120_S = "2026-12-01T09:58:00.000Z";
const STANDARD_HOECHSTDAUER_S = 600;

const HOECHSTDAUER_FAELLE = [
  {
    name: "angenommen vor 30 s, Höchstdauer 60 s: 30 s Rest, nicht abgelaufen",
    anruf: { answeredAt: VOR_30_S, maxDurationS: 60 },
    erwartet: { remaining: 30_000, expired: false },
  },
  {
    name: "ohne answeredAt und startedAt: kein Rest, abgelaufen",
    anruf: { maxDurationS: 60 },
    erwartet: { remaining: 0, expired: true },
  },
  {
    name: "ohne maxDurationS gilt der Standardwert von 600 s",
    anruf: { answeredAt: VOR_30_S },
    erwartet: { remaining: 570_000, expired: false },
  },
  {
    name: "answeredAt zählt vor startedAt",
    anruf: { startedAt: VOR_90_S, answeredAt: VOR_30_S, maxDurationS: 60 },
    erwartet: { remaining: 30_000, expired: false },
  },
  {
    name: "gestartet vor 90 s, Höchstdauer 60 s: abgelaufen",
    anruf: { startedAt: VOR_90_S, maxDurationS: 60 },
    erwartet: { remaining: 0, expired: true },
  },
];

for (const fall of HOECHSTDAUER_FAELLE) {
  test(`anrufregeln-in-den-begriffen: classifyCallTime, ${fall.name}`, () => {
    assert.deepEqual(
      classifyCallTime(fall.anruf, JETZT_MS, STANDARD_HOECHSTDAUER_S),
      fall.erwartet,
    );
    assert.equal(
      remainingMaxDurationMs(fall.anruf, JETZT_MS, STANDARD_HOECHSTDAUER_S),
      fall.erwartet.remaining,
    );
  });
}

test("anrufregeln-in-den-begriffen: callStartAnchorMs nimmt answeredAt vor startedAt, sonst startedAt", () => {
  assert.equal(
    callStartAnchorMs({ startedAt: VOR_90_S, answeredAt: VOR_30_S }),
    Date.parse(VOR_30_S),
  );
  assert.equal(callStartAnchorMs({ startedAt: VOR_90_S }), Date.parse(VOR_90_S));
  assert.ok(Number.isNaN(callStartAnchorMs({})));
});

test("anrufregeln-in-den-begriffen: cappedEndedAtMs begrenzt auf Anfang plus Höchstdauer, 0 ohne Anfang", () => {
  assert.equal(
    cappedEndedAtMs({ answeredAt: VOR_90_S, maxDurationS: 60 }, JETZT_MS, STANDARD_HOECHSTDAUER_S),
    Date.parse(VOR_30_S),
  );
  assert.equal(
    cappedEndedAtMs({ answeredAt: VOR_30_S, maxDurationS: 60 }, JETZT_MS, STANDARD_HOECHSTDAUER_S),
    JETZT_MS,
  );
  assert.equal(
    cappedEndedAtMs({ startedAt: VOR_120_S }, JETZT_MS, 60),
    Date.parse(VOR_120_S) + 60_000,
  );
  assert.equal(cappedEndedAtMs({ maxDurationS: 60 }, JETZT_MS, STANDARD_HOECHSTDAUER_S), 0);
});

test("anrufregeln-in-den-begriffen: openingLineHash ist der SHA-256-Hex-Wert der Zeile in UTF-8", () => {
  assert.equal(
    openingLineHash("Hallo"),
    createHash("sha256").update("Hallo", "utf8").digest("hex"),
  );
  assert.equal(
    openingLineHash("Grüße"),
    createHash("sha256").update(Buffer.from("Grüße", "utf8")).digest("hex"),
  );
});

test("anrufregeln-in-den-begriffen: FROM_SOURCE ist eingefroren mit Mandanten-Nummer und gemessener Anbieter-Nummer", () => {
  assert.deepEqual(FROM_SOURCE, {
    TENANT_DID: "tenant_did",
    PROVIDER_MEASURED: "provider_measured",
  });
  assert.ok(Object.isFrozen(FROM_SOURCE));
});

test("anrufregeln-in-den-begriffen: istKlingelRueckfrage ist wahr genau dann, wenn askedAt vor der Grenze liegt", () => {
  assert.equal(istKlingelRueckfrage({ askedAt: VOR_30_S }, JETZT_MS), true);
  assert.equal(istKlingelRueckfrage({ askedAt: "2026-12-01T10:00:00.000Z" }, JETZT_MS), false);
  assert.equal(istKlingelRueckfrage({ askedAt: "2026-12-01T10:00:05.000Z" }, JETZT_MS), false);
});
