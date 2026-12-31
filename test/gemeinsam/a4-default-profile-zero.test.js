import { after, test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { resolveProfileFrom, sanitizeProfile } from "../../src/begriffe/profil.ts";
import { BOOTSTRAP_TENANT_ID, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "./vorspann-fahrzeug.js";
import { kontingentSaat } from "./kontingent-saat.js";

const TO = "+4915112345678";
const abbrechend = await starteAbbrechendeAttrappe("a4", [BOOTSTRAP_TENANT_ID, "t_np", "t_paid"]);
after(() => abbrechend.close());
const MT = { ...abbrechend.env, MULTI_TENANT: "true", ALLOWED_COUNTRY_CODES: "*" };

const postCall = (url, to, identity) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to, objective: "Test", opening_sentence: "Here's what I'm calling about: Test.", language: "en" }),
  });

const subscriberTenant = (id, idpSubject) => ({
  id,
  status: "active",
  idpSubject,
  ownerName: `${id} Tester`,
  kycLevel: KYC_LEVEL.CARD,
  ...kontingentSaat(),
});
const activeNumber = (id, e164, tenantId) => vorspannSeedNummer({ tenantId, nummer: e164, id });

const TENANT_OHNE_PROFIL = "t_ohne_profil";

test("[NIE1] Standardprofil ohne Rechte mit 0 Calls pro Stunde, Owner-Profil mit allen drei Rechten", () => {
  assert.deepEqual(resolveProfileFrom(TENANT_OHNE_PROFIL, undefined), {
    allowedNumbers: [],
    allowedCountryCodes: [],
    unrestricted: false,
    allowCalendar: false,
    allowConsult: false,
    allowBooking: false,
    maxCallsPerHour: 0,
  });
  assert.deepEqual(resolveProfileFrom(BOOTSTRAP_TENANT_ID, undefined), {
    allowedNumbers: [],
    allowedCountryCodes: [],
    unrestricted: false,
    allowCalendar: true,
    allowConsult: true,
    allowBooking: true,
    maxCallsPerHour: null,
  });
});

test("Aendert jemand ein ausgelesenes Rechteprofil, gelten beim naechsten Auslesen wieder die Vorgaben", () => {
  resolveProfileFrom(BOOTSTRAP_TENANT_ID, undefined).allowCalendar = false;
  assert.equal(resolveProfileFrom(BOOTSTRAP_TENANT_ID, undefined).allowCalendar, true, "der Betreiber behaelt sein Kalenderrecht");

  resolveProfileFrom(TENANT_OHNE_PROFIL, undefined).allowCalendar = true;
  assert.equal(resolveProfileFrom(TENANT_OHNE_PROFIL, undefined).allowCalendar, false, "ein Kunde ohne Profil bekommt kein Kalenderrecht");
});

test("Ein gespeichertes Rechteprofil gilt, und was darin fehlt, kommt aus den Vorgaben ohne Rechte", () => {
  assert.deepEqual(resolveProfileFrom(TENANT_OHNE_PROFIL, { allowedNumbers: ["+4915112345678"], allowedCountryCodes: ["DE"] }), {
    allowedNumbers: ["+4915112345678"],
    allowedCountryCodes: ["DE"],
    unrestricted: false,
    allowCalendar: false,
    allowConsult: false,
    allowBooking: false,
    maxCallsPerHour: 0,
  });
});

test("[NIE3] sanitizeProfile uebernimmt nur Felder aus PROFILE_FIELDS mit passendem Typ", () => {
  assert.deepEqual(
    sanitizeProfile({
      unrestricted: true,
      allowCalendar: true,
      allowConsult: false,
      allowLookup: true,
      allowBooking: false,
      maxCallsPerHour: 7,
      unbekannt: true,
    }),
    {
      unrestricted: true,
      allowCalendar: true,
      allowConsult: false,
      allowBooking: false,
      maxCallsPerHour: 7,
    },
  );
  assert.deepEqual(sanitizeProfile({ maxCallsPerHour: null }), { maxCallsPerHour: null });
  assert.deepEqual(sanitizeProfile({ maxCallsPerHour: "7", unrestricted: "yes" }), {});
  assert.deepEqual(
    sanitizeProfile({ allowedNumbers: "+4915112345678", allowedCountryCodes: 49 }),
    {},
  );
  assert.deepEqual(sanitizeProfile(undefined), {});
});

test("[NIE3] sanitizeProfile verwirft ein Listenfeld ganz, wenn ein Eintrag kein String ist", () => {
  assert.deepEqual(sanitizeProfile({ allowedNumbers: ["+4915112345678", 5] }), {});
  assert.deepEqual(sanitizeProfile({ allowedCountryCodes: ["DE", null] }), {});
  assert.deepEqual(
    sanitizeProfile({ allowedNumbers: ["+4915112345678"], allowedCountryCodes: ["DE", 1] }),
    { allowedNumbers: ["+4915112345678"] },
  );
});

test("[NIE3] sanitizeProfile bereinigt allowedNumbers mit normNum und allowedCountryCodes nur per trim", () => {
  assert.deepEqual(sanitizeProfile({ allowedNumbers: ["+49 151-1234 (5678)", "  ", ""] }), {
    allowedNumbers: ["+4915112345678"],
  });
  assert.deepEqual(sanitizeProfile({ allowedCountryCodes: [" DE ", "", "  ", "4 9"] }), {
    allowedCountryCodes: ["DE", "4 9"],
  });
});

test("[NIE3] sanitizeProfile verwirft geerbte Schluessel aus JSON.parse still", () => {
  const eingabe = JSON.parse(
    '{"constructor":{},"toString":1,"__proto__":{"allowCalendar":true},"allowBooking":true}',
  );
  assert.deepEqual(sanitizeProfile(eingabe), { allowBooking: true });
});

test("A4: provisioniertes Tier-Profil + Owner passieren das Gate (500)", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: MT,
    seed: seedState({
      tenants: [subscriberTenant("t_paid", "sub-paid")],
      numbers: [activeNumber("num_paid", "+4915110000092", "t_paid")],
      profiles: { t_paid: planProfileFor("starter") },
    }),
  });
  try {
    assert.equal(
      (await postCall(srv.localUrl, TO, "sub-paid")).status,
      500,
      "provisioniert (maxCallsPerHour=null) -> passiert, scheitert erst am Offline-Originate",
    );
    assert.equal(
      (await postCall(srv.localUrl, TO, null)).status,
      500,
      "Owner (kein Header -> BOOTSTRAP) -> OWNER_PROFILE, unberuehrt -> passiert",
    );
  } finally {
    await srv.stop();
  }
});
