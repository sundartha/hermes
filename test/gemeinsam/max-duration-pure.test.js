import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  createCall,
  setCallEndedAt,
  remainingMaxDurationMs,
  cappedEndedAtMs,
  classifyCallTime,
} from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { ELEVENLABS_HOECHSTDAUER_S } from "../../src/begriffe/anrufe.ts";

const ANCHOR = Date.parse("2026-01-01T00:00:00.000Z");
const DEFAULT_MAX_S = 300;
const SECONDS_60 = 60;
const SECONDS_400 = 400;
const MS_PER_S = 1000;

const call = (overrides) => ({
  startedAt: null,
  answeredAt: null,
  maxDurationS: null,
  ...overrides,
});

test("remainingMaxDurationMs: answeredAt vor 60s, max 180s -> 120000 verbleibend", () => {
  const c = call({ answeredAt: new Date(ANCHOR).toISOString(), maxDurationS: 180 });
  const remaining = remainingMaxDurationMs(c, ANCHOR + SECONDS_60 * MS_PER_S, DEFAULT_MAX_S);
  assert.equal(remaining, 120000);
});

test("remainingMaxDurationMs: answeredAt vor 400s, max 180s -> 0 (Clamp, Zombie ueberzogen)", () => {
  const c = call({ answeredAt: new Date(ANCHOR).toISOString(), maxDurationS: 180 });
  const remaining = remainingMaxDurationMs(c, ANCHOR + SECONDS_400 * MS_PER_S, DEFAULT_MAX_S);
  assert.equal(remaining, 0);
});

test("remainingMaxDurationMs: maxDurationS=null -> injizierter Default (300s) greift", () => {
  const c = call({ answeredAt: new Date(ANCHOR).toISOString(), maxDurationS: null });
  const remaining = remainingMaxDurationMs(c, ANCHOR + SECONDS_60 * MS_PER_S, DEFAULT_MAX_S);
  assert.equal(remaining, 240000);
});

test("remainingMaxDurationMs: answeredAt fehlt -> Anker faellt auf startedAt zurueck", () => {
  const c = call({
    answeredAt: null,
    startedAt: new Date(ANCHOR).toISOString(),
    maxDurationS: 180,
  });
  const remaining = remainingMaxDurationMs(c, ANCHOR + SECONDS_60 * MS_PER_S, DEFAULT_MAX_S);
  assert.equal(remaining, 120000);
});

test("remainingMaxDurationMs: kein Anker (answeredAt+startedAt null) -> 0, kein Throw/NaN-Leak", () => {
  const c = call({ answeredAt: null, startedAt: null, maxDurationS: 180 });
  const remaining = remainingMaxDurationMs(c, ANCHOR + SECONDS_60 * MS_PER_S, DEFAULT_MAX_S);
  assert.equal(remaining, 0);
});

test("cappedEndedAtMs: Zombie (now weit nach Limit) -> gekappt auf anchor+limit, NIE Boot-Abstand", () => {
  const c = call({ answeredAt: new Date(ANCHOR).toISOString(), maxDurationS: 180 });
  const nowMs = ANCHOR + SECONDS_400 * MS_PER_S;
  assert.equal(cappedEndedAtMs(c, nowMs, DEFAULT_MAX_S), ANCHOR + 180000);
});

test("cappedEndedAtMs: Live-Cap (now vor Limit) -> now selbst gewinnt", () => {
  const c = call({ answeredAt: new Date(ANCHOR).toISOString(), maxDurationS: 180 });
  const nowMs = ANCHOR + SECONDS_60 * MS_PER_S;
  assert.equal(cappedEndedAtMs(c, nowMs, DEFAULT_MAX_S), nowMs);
});

test("cappedEndedAtMs: now == anchor+limit -> beide Grenzen gleich, deterministisch anchor+limit", () => {
  const c = call({ answeredAt: new Date(ANCHOR).toISOString(), maxDurationS: 180 });
  const nowMs = ANCHOR + 180000;
  assert.equal(cappedEndedAtMs(c, nowMs, DEFAULT_MAX_S), ANCHOR + 180000);
});

test("cappedEndedAtMs: kein Anker (answeredAt+startedAt null) -> 0, kein Throw/NaN-Leak", () => {
  const c = call({ answeredAt: null, startedAt: null, maxDurationS: 180 });
  assert.equal(cappedEndedAtMs(c, ANCHOR + SECONDS_60 * MS_PER_S, DEFAULT_MAX_S), 0);
});

test("classifyCallTime: aktiv im Zeitfenster -> expired=false, remaining wie remainingMaxDurationMs", () => {
  const c = call({ answeredAt: new Date(ANCHOR).toISOString(), maxDurationS: 180 });
  const nowMs = ANCHOR + SECONDS_60 * MS_PER_S;
  assert.deepEqual(classifyCallTime(c, nowMs, DEFAULT_MAX_S), { remaining: 120000, expired: false });
});

test("classifyCallTime: ueberzogen (remaining=0) -> expired=true", () => {
  const c = call({ answeredAt: new Date(ANCHOR).toISOString(), maxDurationS: 180 });
  const nowMs = ANCHOR + SECONDS_400 * MS_PER_S;
  assert.deepEqual(classifyCallTime(c, nowMs, DEFAULT_MAX_S), { remaining: 0, expired: true });
});

const GRENZE_EINES_LAUFENDEN_ANRUFS = [
  { fall: "klingelt seit 40 s", gewaehltVorS: 40, abgelaufen: false },
  { fall: "klingelt seit 1900 s", gewaehltVorS: 1900, abgelaufen: false },
  { fall: "nie abgehoben, vor 7201 s gewaehlt", gewaehltVorS: 7201, abgelaufen: true },
  { fall: "vor 5 s abgehoben, Hoechstdauer noch nicht geschrieben", gewaehltVorS: 45, abgehobenVorS: 5, abgelaufen: false },
  { fall: "vor 5 s abgehoben, Hoechstdauer 0", gewaehltVorS: 45, abgehobenVorS: 5, maxDurationS: 0, abgelaufen: false },
  { fall: "vor 181 s abgehoben, Hoechstdauer 180 s", gewaehltVorS: 200, abgehobenVorS: 181, maxDurationS: 180, abgelaufen: true },
  { fall: "vor 1801 s abgehoben, Hoechstdauer 7200 s", gewaehltVorS: 1830, abgehobenVorS: 1801, maxDurationS: 7200, abgelaufen: false },
];

test("classifyCallTime mit dem Hoechstwert 7200 s: Anker ist answeredAt, sonst startedAt; Grenze ist maxDurationS, sonst 7200 s", () => {
  const vor = (sekunden) => (sekunden === undefined ? null : new Date(ANCHOR - sekunden * MS_PER_S).toISOString());
  for (const { fall, gewaehltVorS, abgehobenVorS, maxDurationS = null, abgelaufen } of GRENZE_EINES_LAUFENDEN_ANRUFS) {
    const c = call({ startedAt: vor(gewaehltVorS), answeredAt: vor(abgehobenVorS), maxDurationS });
    assert.equal(classifyCallTime(c, ANCHOR, ELEVENLABS_HOECHSTDAUER_S).expired, abgelaufen, fall);
  }
});

test("setCallEndedAt: aktiver Call wird terminalisiert mit dem EXPLIZITEN Anker (nicht Date.now())", () => {
  const s = makeDefaultState();
  const c = createCall(s, {
    direction: "outbound",
    from: "+491700000000",
    to: "+491701111111",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  const explicitAnchorIso = new Date(ANCHOR + 180000).toISOString();

  const result = setCallEndedAt(s, c.id, "completed", explicitAnchorIso);

  assert.equal(result.changed, true);
  assert.equal(result.call.status, "completed");
  assert.equal(result.call.endedAt, explicitAnchorIso);
});

test("setCallEndedAt: bereits terminaler Call ist ein No-op (changed=false, endedAt unveraendert)", () => {
  const s = makeDefaultState();
  const c = createCall(s, {
    direction: "outbound",
    from: "+491700000000",
    to: "+491701111111",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  const firstEndedAt = new Date(ANCHOR + 60000).toISOString();
  setCallEndedAt(s, c.id, "completed", firstEndedAt);

  const second = setCallEndedAt(s, c.id, "failed", new Date(ANCHOR + 999000).toISOString());

  assert.equal(
    second.changed,
    false,
    "aus einem bereits terminalen Status heraus kein Ueberschreiben",
  );
  assert.equal(second.call.status, "completed", "Status bleibt der zuerst gesetzte");
  assert.equal(second.call.endedAt, firstEndedAt, "endedAt bleibt der zuerst gesetzte Anker");
});
