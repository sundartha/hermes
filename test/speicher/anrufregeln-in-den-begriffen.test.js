import assert from "node:assert/strict";
import { test } from "node:test";

import { cappedEndedAtMs, classifyCallTime, remainingMaxDurationMs } from "../../src/begriffe/anrufdauer.ts";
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

test("anrufregeln-in-den-begriffen: istKlingelRueckfrage ist wahr genau dann, wenn askedAt vor der Grenze liegt", () => {
  assert.equal(istKlingelRueckfrage({ askedAt: VOR_30_S }, JETZT_MS), true);
  assert.equal(istKlingelRueckfrage({ askedAt: "2026-12-01T10:00:00.000Z" }, JETZT_MS), false);
  assert.equal(istKlingelRueckfrage({ askedAt: "2026-12-01T10:00:05.000Z" }, JETZT_MS), false);
});
