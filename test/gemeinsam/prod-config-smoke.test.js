import { test } from "node:test";
import assert from "node:assert/strict";
import { anthropicAttrappe, placeCall } from "../helpers.js";
import { RENDER_ENV, divergentGateKeys, prodEnv } from "../prod-env.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { beobachterUmgebung, pruefeNurLokal } from "../gemeinsam/netz-beobachtung.js";
import { starteAbbrechendeAttrappe, starteErfolgreicheAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const TARGET_DOMESTIC = "+4915112345678";
const TARGET_INTERNATIONAL = "+12025550143";

test("Produktionskonfiguration (GAP-33) Meta: prodEnv() setzt jeden in BASE_ENV neutralisierten Gate-Schluessel auf den ausgelieferten Wert", () => {
  const env = prodEnv();
  const uncovered = divergentGateKeys().filter((key) => env[key] !== RENDER_ENV[key]);
  assert.deepEqual(
    uncovered,
    [],
    `Diese Env-Vars sind in BASE_ENV neutralisiert und live scharf gestellt, ` +
      `ohne dass ein Lauf sie auf den ausgelieferten Wert setzt: ${uncovered.join(", ")}`,
  );
});

test("Produktionskonfiguration (GAP-33): der Server bootet unter den ausgelieferten Live-Werten", async () => {
  const srv = await starteHermesAufPglite({ env: prodEnv() });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200, "Boot unter ausgelieferten Werten muss /healthz bedienen");
  } finally {
    await srv.stop();
  }
});

test("Produktionskonfiguration (GAP-33): Outbound ins Inland kommt unter ausgelieferten Werten bis zum Provider durch", async (t) => {
  const anbieter = await starteAbbrechendeAttrappe("prod", [BOOTSTRAP_TENANT_ID]);
  t.after(() => anbieter.close());
  const srv = await starteHermesAufPglite({ env: { ...prodEnv(), ...anbieter.env } });
  try {
    const res = await placeCall(srv, TARGET_DOMESTIC);
    assert.equal(
      res.status,
      500,
      `${TARGET_DOMESTIC} muss unter den ausgelieferten Werten alle Gates passieren, ` +
        `Antwort war ${res.status}: ${await res.text()}`,
    );
  } finally {
    await srv.stop();
  }
});

test("Produktionskonfiguration (GAP-33): Outbound ins Ausland kommt unter ausgelieferten Werten bis zum Provider durch", async (t) => {
  const anbieter = await starteAbbrechendeAttrappe("prod", [BOOTSTRAP_TENANT_ID]);
  t.after(() => anbieter.close());
  const srv = await starteHermesAufPglite({ env: { ...prodEnv(), ...anbieter.env } });
  try {
    const res = await placeCall(srv, TARGET_INTERNATIONAL);
    assert.equal(
      res.status,
      500,
      `${TARGET_INTERNATIONAL} muss unter den ausgelieferten Werten alle Gates passieren ` +
        `(Owner-Entscheidung 7.11: weltweiter Start), Antwort war ${res.status}: ` +
        `${await res.text()}`,
    );
  } finally {
    await srv.stop();
  }
});

test("Produktionskonfiguration: ein angenommener Auftrag spricht unter ausgelieferten Werten mit eingeschaltetem Briefing nur Ziele auf diesem Rechner an", async (t) => {
  const beobachter = beobachterUmgebung();
  const anbieter = await starteErfolgreicheAttrappe("prod", [BOOTSTRAP_TENANT_ID]);
  t.after(() => anbieter.close());
  const anfragenVorher = anthropicAttrappe.anfragen();
  const srv = await starteHermesAufPglite({ env: { ...prodEnv({ PRECALL_BRIEFING_ENABLED: "true" }), ...anbieter.env, ...beobachter.env } });
  try {
    const res = await placeCall(srv, TARGET_DOMESTIC);
    assert.equal(res.status, 200, await res.text());
  } finally {
    await srv.stop();
  }
  pruefeNurLokal(beobachter.eintraege());
  assert.ok(
    anthropicAttrappe.anfragen() > anfragenVorher,
    "Das Briefing vor dem Anruf lief nicht, der Test sieht damit den Aufruf des Sprachmodells nicht",
  );
});
