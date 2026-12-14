import { test } from "node:test";
import assert from "node:assert/strict";
import { seedCall } from "../helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import {
  HTTP_OK,
  HTTP_FORBIDDEN,
  HTTP_TOO_MANY,
  MIN_S,
  STUNDE_S,
  TAG_S,
  ZIEL,
  AT_ZIEL,
  aufbau,
  mitServer,
  rufe,
  anrufeVon,
  abgelehnt,
} from "../helpers/ausgehende-sperren.js";

const TEXTE = {
  kyc: "Verification insufficient (KYC) for outbound calls. Please confirm your identity.",
  abo: "Subscription inactive (account suspended). Outbound calls are blocked.",
  halt: "Outbound blocked: payment problem. Please check your payment method or contact the operator.",
  stunde: "Hourly limit for outbound calls reached. Please try again later.",
  ziel: "Repeat limit for this destination reached. Please try again later.",
};

test("3395-R4: Mandanten-Sperren - KYC, Abo, Zahlungsstopp, Name, Nummer, unbekannte Identitaet", async () => {
  const zeilen = [
    { name: "ok" },
    { name: "otp", tenant: { kycLevel: "otp" } },
    { name: "none", tenant: { kycLevel: "none" } },
    { name: "ohnekyc", tenant: { kycLevel: undefined } },
    { name: "gesperrt", tenant: { status: "suspended" } },
    { name: "halt", tenant: { billingHold: "payment_failed" } },
    { name: "haltvorbei", tenant: { billingHold: "payment_failed", billingHoldDueAt: isoVor(MIN_S) } },
    { name: "haltspaeter", tenant: { billingHold: "payment_failed", billingHoldDueAt: isoVor(-STUNDE_S) } },
    { name: "ohnename", tenant: { ownerName: "" } },
    { name: "ohnenummer", nr: null },
  ];
  await mitServer({ seed: aufbau(zeilen) }, async (srv) => {
    abgelehnt(await rufe(srv, "otp"), [HTTP_FORBIDDEN, "kyc"], TEXTE.kyc);
    abgelehnt(await rufe(srv, "none"), [HTTP_FORBIDDEN, "kyc"], TEXTE.kyc);
    abgelehnt(await rufe(srv, "ohnekyc"), [HTTP_FORBIDDEN, "kyc"], TEXTE.kyc);
    abgelehnt(await rufe(srv, "gesperrt"), [HTTP_FORBIDDEN, "abo"], TEXTE.abo);
    abgelehnt(await rufe(srv, "halt"), [HTTP_FORBIDDEN, "billing_hold"], TEXTE.halt);
    abgelehnt(await rufe(srv, "haltvorbei"), [HTTP_FORBIDDEN, "billing_hold"], TEXTE.halt);
    abgelehnt(await rufe(srv, "ohnename"), [HTTP_FORBIDDEN, "keine_identitaet"], "Kein registrierter Auftraggeber-Name fuer diesen Tenant.",
    );
    abgelehnt(await rufe(srv, "ohnenummer"), [HTTP_FORBIDDEN, "keine_tenant_nummer"], "Kein aktive Absendernummer fuer diesen Tenant.",
    );
    abgelehnt(await rufe(srv, "unbekannt"), [HTTP_FORBIDDEN, "tenant_unbekannt"], "Kein Tenant fuer diese Identitaet.",
    );
    for (const name of ["otp", "none", "ohnekyc", "gesperrt", "halt", "haltvorbei", "ohnename", "ohnenummer"])
      assert.deepEqual(await anrufeVon(srv, name), [], `${name}: kein Call-Datensatz`);

    for (const name of ["ok", "haltspaeter"]) {
      const antwort = await rufe(srv, name);
      assert.equal(antwort.status, HTTP_OK, `${name}: ${JSON.stringify(antwort.body)}`);
      assert.equal((await anrufeVon(srv, name)).length, 1);
    }
  });
});

test("3395-R4: Stundenlimit - Profil, globales Limit und Fenstergrenze", async () => {
  const alterAnruf = (name, sekunden) =>
    seedCall({ id: `alt_${name}`, tenantId: `t-${name}`, status: "completed", to: "+4915199990000", startedAt: isoVor(sekunden) });
  const zeilen = [
    { name: "keinprofil" },
    { name: "eins" },
    { name: "fuenf" },
    { name: "vorbei" },
    { name: "knapp" },
  ];
  const seed = aufbau(zeilen, {
    profile: { eins: { maxCallsPerHour: 1 }, fuenf: { maxCallsPerHour: 5 }, vorbei: { maxCallsPerHour: 1 }, knapp: { maxCallsPerHour: 1 } },
    calls: [alterAnruf("vorbei", STUNDE_S + MIN_S), alterAnruf("knapp", STUNDE_S - MIN_S)],
  });
  delete seed.profiles["t-keinprofil"];
  await mitServer({ seed, env: { MAX_CALLS_PER_HOUR: "2" } }, async (srv) => {
    abgelehnt(await rufe(srv, "keinprofil"), [HTTP_TOO_MANY, "stundenlimit"], TEXTE.stunde);
    assert.equal((await rufe(srv, "eins", { to: "+4915112340001" })).status, HTTP_OK);
    abgelehnt(await rufe(srv, "eins", { to: "+4915112340002" }), [HTTP_TOO_MANY, "stundenlimit"], TEXTE.stunde);

    assert.equal((await rufe(srv, "fuenf", { to: "+4915112340001" })).status, HTTP_OK);
    assert.equal((await rufe(srv, "fuenf", { to: "+4915112340002" })).status, HTTP_OK);
    abgelehnt(await rufe(srv, "fuenf", { to: "+4915112340003" }), [HTTP_TOO_MANY, "stundenlimit"], TEXTE.stunde);

    assert.equal((await rufe(srv, "vorbei")).status, HTTP_OK);
    abgelehnt(await rufe(srv, "knapp"), [HTTP_TOO_MANY, "stundenlimit"], TEXTE.stunde);
  });
});

test("3395-R4: Wiederhol-Limit je Ziel - Obergrenze und Fenstergrenze", async () => {
  const frueher = (name, sekunden) =>
    seedCall({ id: `alt_${name}`, tenantId: `t-${name}`, status: "completed", to: ZIEL, startedAt: isoVor(sekunden) });
  const zeilen = [{ name: "innen" }, { name: "aussen" }, { name: "andere" }];
  const seed = aufbau(zeilen, {
    calls: [frueher("innen", TAG_S - STUNDE_S), frueher("aussen", TAG_S + STUNDE_S), frueher("andere", MIN_S)],
  });
  seed.calls[2].to = "+4915199990000";
  await mitServer({ seed, env: { PER_TARGET_CALL_CAP: "1" } }, async (srv) => {
    abgelehnt(await rufe(srv, "innen"), [HTTP_TOO_MANY, "ziel_limit"], TEXTE.ziel);
    assert.equal((await rufe(srv, "aussen")).status, HTTP_OK);
    assert.equal((await rufe(srv, "andere")).status, HTTP_OK);
    abgelehnt(await rufe(srv, "andere"), [HTTP_TOO_MANY, "ziel_limit"], TEXTE.ziel);
  });
});

test("3395-R4: Laenderfreigabe - Profil und globale Liste muessen beide passen", async () => {
  const zeilen = [{ name: "at" }, { name: "frei" }];
  const seed = aufbau(zeilen, { profile: { at: { allowedCountryCodes: ["+43"] } } });
  await mitServer({ seed, env: { ALLOWED_COUNTRY_CODES: "+43,+49" } }, async (srv) => {
    abgelehnt(await rufe(srv, "at"), [HTTP_FORBIDDEN, "land"], `Country code of ${ZIEL} is not allowed. Call refused.`,
    );
    assert.equal((await rufe(srv, "at", { to: AT_ZIEL })).status, HTTP_OK);
    assert.equal((await rufe(srv, "frei")).status, HTTP_OK);
    assert.equal((await rufe(srv, "frei", { to: AT_ZIEL })).status, HTTP_OK);
    abgelehnt(await rufe(srv, "frei", { to: "+33612345678" }), [HTTP_FORBIDDEN, "land"], "Country code of +33612345678 is not allowed. Call refused.",
    );
  });
});
