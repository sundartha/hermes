import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import {
  CONSENT_VERSION,
  afterLogAttempt,
  buildConsent,
  logPayload,
  needsReload,
  newConsentId,
  revokedCategories,
  shouldPrompt,
} from "../../apps/web/src/scripts/consent-core.js";
import { mitCookieProtokoll } from "../helpers/cookie-consent-dienst.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NOW = new Date("2026-09-25T12:00:00.000Z");
const ID = "3f2b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f";
const OTHER_ID = "0b6f1d2c-3e4a-4b5c-9d6e-7f8091a2b3c4";
const ALL = Object.freeze({ statistics: true, marketing: true });
const NONE = Object.freeze({ statistics: false, marketing: false });

const consentWith = (choice, previous = null) =>
  buildConsent({ choice, previous, id: ID, now: NOW });

test("newConsentId: UUID v4 - mit randomUUID und im getRandomValues-Rueckfall", () => {
  assert.match(newConsentId(webcrypto), UUID_V4);
  const withoutRandomUuid = { getRandomValues: (bytes) => webcrypto.getRandomValues(bytes) };
  assert.match(newConsentId(withoutRandomUuid), UUID_V4);
});

test("buildConsent: Kennung bleibt ueber Aenderung und Widerruf dieselbe", () => {
  const first = buildConsent({ choice: ALL, previous: null, id: ID, now: NOW });
  const revoked = buildConsent({ choice: NONE, previous: first, id: OTHER_ID, now: NOW });
  assert.equal(first.id, ID);
  assert.equal(revoked.id, ID, "ein Widerruf ist Teil derselben Folge, keine neue Person");
  assert.equal(revoked.version, CONSENT_VERSION);
  assert.equal(revoked.necessary, true);
  assert.equal(revoked.ts, NOW.toISOString());
});

test("buildConsent: Altbestand ohne Kennung bekommt beim naechsten Entscheiden eine", () => {
  const legacy = { version: CONSENT_VERSION, ts: NOW.toISOString(), necessary: true, ...ALL };
  assert.equal(
    buildConsent({ choice: NONE, previous: legacy, id: OTHER_ID, now: NOW }).id,
    OTHER_ID,
  );
});

test("logPayload: genau vier Felder", () => {
  const payload = logPayload(consentWith({ statistics: true }));
  assert.deepEqual(Object.keys(payload).sort(), ["id", "marketing", "statistics", "version"]);
});

test("Nicht angekommene Entscheidungen warten in ihrer Reihenfolge und geben nach fuenf Versuchen auf", () => {
  const accepted = consentWith(ALL);
  const revoked = consentWith(NONE, accepted);
  const attempts = (consent) => consent.unlogged.map(({ statistics, attempts: count }) => [statistics, count]);
  assert.deepEqual(attempts(revoked), [[true, 0], [false, 0]], "Zustimmung zuerst, dann Widerruf");
  assert.deepEqual(attempts(afterLogAttempt(revoked, { arrived: true })), [[false, 0]]);
  let failing = revoked;
  for (const expected of [1, 2, 3, 4]) {
    failing = afterLogAttempt(failing, { arrived: false });
    assert.deepEqual(attempts(failing), [[true, expected], [false, 0]]);
  }
  assert.deepEqual(attempts(afterLogAttempt(failing, { arrived: false })), [[false, 0]]);
});

test("revokedCategories: nur, was vorher erlaubt war und jetzt nicht mehr", () => {
  assert.deepEqual(revokedCategories(null, consentWith(NONE)), []);
  assert.deepEqual(revokedCategories(consentWith(ALL), consentWith(NONE)), [
    "statistics",
    "marketing",
  ]);
  assert.deepEqual(revokedCategories(consentWith({ statistics: true }), consentWith(ALL)), []);
});

test("needsReload: Widerruf einer Kategorie mit LAUFENDEM Skript laedt neu, sonst nicht", () => {
  const previous = consentWith(ALL);
  const next = consentWith({ marketing: true });
  assert.equal(needsReload({ previous, next, activated: new Set(["statistics"]) }), true);
  assert.equal(
    needsReload({ previous, next, activated: new Set() }),
    false,
    "nichts geladen -> nichts zu entladen",
  );
  assert.equal(
    needsReload({ previous, next, activated: new Set(["marketing"]) }),
    false,
    "marketing bleibt erlaubt",
  );
  assert.equal(needsReload({ previous: null, next, activated: new Set(["statistics"]) }), false);
});

test("shouldPrompt: Banner ungefragt genau dann, wenn noch keine Entscheidung vorliegt", () => {
  assert.equal(shouldPrompt({ consent: null }), true, "erster Besuch -> fragen");
  assert.equal(
    shouldPrompt({ consent: consentWith(NONE) }),
    false,
    "abgelehnt -> nicht erneut fragen",
  );
  assert.equal(
    shouldPrompt({ consent: consentWith(ALL) }),
    false,
    "zugestimmt -> nicht erneut fragen",
  );
});

const renderYaml = readFileSync(new URL("../../render.yaml", import.meta.url), "utf8");
const webService = renderYaml.slice(renderYaml.indexOf("name: hermes-web"));
const gatewayOrigin = webService.match(
  /key:\s*PUBLIC_GATEWAY_URL[\s\S]*?value:\s*"?(https:\/\/[^"\s]+)"?/,
)[1];

test("Die Website schickt die Entscheidung an eine Adresse des Gateways, die sie annimmt und richtig speichert", async () => {
  process.env.PUBLIC_GATEWAY_URL = gatewayOrigin;
  const { COOKIE_CONSENT_URL } = await import("../../apps/web/src/lib/routes.js");
  const ziel = new URL(COOKIE_CONSENT_URL);
  assert.equal(ziel.origin, gatewayOrigin);
  await mitCookieProtokoll(async ({ sende, zeilen }) => {
    const body = JSON.stringify(logPayload(consentWith({ statistics: true })));
    const antwort = await sende({ pfad: ziel.pathname, body, origin: "https://sundartha.com" });
    assert.equal(antwort.status, 204);
    assert.deepEqual(await zeilen(), [
      { consent_id: ID, version: CONSENT_VERSION, statistics: true, marketing: false, site: "sundartha.com" },
    ]);
  });
});

test("render.yaml: CSP der Static Site erlaubt den Beacon an den Gateway (connect-src)", () => {
  const csp = webService.match(/name:\s*Content-Security-Policy\s*\n\s*value:\s*"([^"]+)"/)[1];
  const connectSrc = csp
    .split(";")
    .map((directive) => directive.trim())
    .find((directive) => directive.startsWith("connect-src"));
  assert.ok(connectSrc, "connect-src fehlt in der CSP");
  assert.ok(
    connectSrc.split(/\s+/).includes(gatewayOrigin),
    `connect-src nennt ${gatewayOrigin} nicht`,
  );
  assert.ok(!connectSrc.includes("*"), "kein Wildcard in connect-src");
});
