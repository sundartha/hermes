import { before, test } from "node:test";
import assert from "node:assert/strict";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { appOhneAbhaengigkeiten } from "../gemeinsam/app-ohne-abhaengigkeiten.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;

const [{ config }] = await importNachKonfiguration(
  {},
  { auth: { sessionSecret: WEB_SITZUNGS_GEHEIMNIS }, server: { deployedCommit: "abc1234" } },
  () => import("../../src/config.ts"),
);

let speicher;
before(async () => {
  ({ speicher } = await oeffneFassadeAufTestdatenbank());
});

const hermesMitGescheitertemWebLogin = (t) =>
  appOhneAbhaengigkeiten(t, {
    config,
    store: speicher,
    audit: () => {},
    createPortalRunner: () => Promise.reject(new Error("Datenbank des Portals nicht erreichbar")),
  });

test("Scheitert der Web-Login beim Start, startet Hermes trotzdem, und /healthz meldet es als gesund mit seinem Commit", async (t) => {
  const basis = await hermesMitGescheitertemWebLogin(t);

  const antwort = await abrufMitFrist(`${basis}/healthz`);

  assert.equal(antwort.status, HTTP_OK);
  const { ok, commit } = await antwort.json();
  assert.deepEqual({ ok, commit }, { ok: true, commit: "abc1234" });
});

test("Scheitert der Web-Login beim Start, gibt es die Betreiberseite mit den Plattformkosten nicht, statt dass sie ohne Anmeldung offen steht", async (t) => {
  const basis = await hermesMitGescheitertemWebLogin(t);

  const antwort = await abrufMitFrist(`${basis}/api/billing/platform-costs`, { headers: { "x-forwarded-for": "203.0.113.7" } });

  assert.equal(antwort.status, HTTP_NICHT_GEFUNDEN);
});
