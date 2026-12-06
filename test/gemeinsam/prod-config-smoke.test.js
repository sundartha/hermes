import { test } from "node:test";
import assert from "node:assert/strict";
import { placeCall } from "../helpers.js";
import {
  LIVE_ENV,
  LIVE_MEASURED,
  LIVE_UNMEASURED,
  PROD_ENV_EXEMPTIONS,
  RENDER_ENV,
  blueprintEnv,
  divergentGateKeys,
  prodEnv,
} from "../prod-env.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const TARGET_DOMESTIC = "+4915112345678";
const TARGET_INTERNATIONAL = "+12025550143";

test("Produktionskonfiguration (GAP-33) Meta: prodEnv() setzt jeden in BASE_ENV neutralisierten Gate-Schluessel auf den ausgelieferten Wert", () => {
  const env = prodEnv();
  const uncovered = divergentGateKeys().filter((key) => env[key] !== LIVE_ENV[key]);
  assert.deepEqual(
    uncovered,
    [],
    `Diese Env-Vars sind in BASE_ENV neutralisiert und live scharf gestellt, ` +
      `ohne dass ein Lauf sie auf den ausgelieferten Wert setzt: ${uncovered.join(", ")}`,
  );
});

test("Produktionskonfiguration (GAP-33) Meta: die ungemessenen Achsen sind widerspruchsfrei und keine Karteileichen", () => {
  const contradicting = Object.keys(LIVE_UNMEASURED).filter((key) => key in LIVE_MEASURED);
  assert.deepEqual(
    contradicting,
    [],
    `Als ungemessen gefuehrt UND gleichzeitig gemessen - einer der beiden Eintraege ist ` +
      `falsch: ${contradicting.join(", ")}`,
  );

  const orphaned = Object.keys(LIVE_UNMEASURED).filter((key) => !(key in RENDER_ENV));
  assert.deepEqual(
    orphaned,
    [],
    `Als ungemessen gefuehrt, kommt aber in render.yaml gar nicht mehr vor - der Eintrag ` +
      `ist tot und verschleiert nur noch eine Luecke: ${orphaned.join(", ")}`,
  );

  const doubled = Object.keys(LIVE_UNMEASURED).filter((key) => key in PROD_ENV_EXEMPTIONS);
  assert.deepEqual(
    doubled,
    [],
    `Steht in beiden Ersatzwert-Listen - der tatsaechlich gefahrene Wert ist damit ` +
      `nicht mehr ablesbar: ${doubled.join(", ")}`,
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

test("Produktionskonfiguration (GAP-33): Outbound ins Inland kommt unter ausgelieferten Werten bis zum Provider durch", async () => {
  const anbieter = await starteAbbrechendeAttrappe("prod", [BOOTSTRAP_TENANT_ID]);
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
    await anbieter.close();
  }
});

test("Produktionskonfiguration (GAP-33): Outbound ins Ausland kommt unter ausgelieferten Werten bis zum Provider durch", async () => {
  const anbieter = await starteAbbrechendeAttrappe("prod", [BOOTSTRAP_TENANT_ID]);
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
    await anbieter.close();
  }
});

test("Produktionskonfiguration (GAP-33): der Blueprint render.yaml bootet mit den Ersatzwerten aus PROD_ENV_EXEMPTIONS, die leere Pflicht-Menge der Kostenkorrektur bleibt Boot-Blocker", async () => {
  assert.equal(
    RENDER_ENV.COST_TRUING_REQUIRED_RECORD_TYPES,
    "",
    "bekannter Boot-Blocker: ein Deploy allein aus render.yaml startet mit leerer COST_TRUING_REQUIRED_RECORD_TYPES nicht",
  );
  assert.ok("COST_TRUING_REQUIRED_RECORD_TYPES" in PROD_ENV_EXEMPTIONS, "der Boot unten ersetzt den Blocker-Wert");
  let srv = null;
  try {
    srv = await starteHermesAufPglite({ env: blueprintEnv() });
  } catch (err) {
    assert.fail(
      `render.yaml ist die einzige versionierte Beschreibung des Dienstes und damit der ` +
        `Wiederherstellungs-Pfad - ein Deploy daraus startet nicht: ${err.message}`,
    );
  }
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200, "Boot unter den Blueprint-Werten muss /healthz bedienen");
  } finally {
    await srv.stop();
  }
});
