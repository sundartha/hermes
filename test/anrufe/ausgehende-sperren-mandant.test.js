import { test } from "node:test";
import assert from "node:assert/strict";
import { seedCall } from "../helpers.js";
import { RENDER_ENV } from "../prod-env.js";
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
  wahlenBeimAnbieter,
} from "../helpers/ausgehende-sperren.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const TEXTE = {
  kyc: "kyc",
  abo: "abo",
  stunde: "stundenlimit",
  ziel: "ziel_limit",
};

const KOPIE_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";

const kopieSetzen = (srv, name, aboZustand) => srv.sql(KOPIE_SETZEN_SQL, [`t-${name}`, aboZustand]);

test("3395-R4: Mandanten-Sperren - KYC, Abo, Zahlung offen, Name, Nummer, unbekannte Identitaet", async () => {
  const zeilen = [
    { name: "ok", tenant: kontingentSaat() },
    { name: "otp", tenant: { kycLevel: "otp", ...kontingentSaat() } },
    { name: "none", tenant: { kycLevel: "none", ...kontingentSaat() } },
    { name: "ohnekyc", tenant: { kycLevel: undefined, ...kontingentSaat() } },
    { name: "gesperrt", tenant: { status: "suspended", ...kontingentSaat() } },
    { name: "offen", tenant: kontingentSaat() },
    { name: "beendet", tenant: kontingentSaat() },
    { name: "aktiv", tenant: kontingentSaat() },
    { name: "ohnename", tenant: { ownerName: "", ...kontingentSaat() } },
    { name: "ohnenummer", nr: null, tenant: kontingentSaat() },
  ];
  await mitServer({ seed: aufbau(zeilen), env: { FAKE_ORIGINATE: "false" } }, async (srv) => {
    await kopieSetzen(srv, "offen", "zahlung_offen");
    await kopieSetzen(srv, "beendet", "beendet");
    await kopieSetzen(srv, "aktiv", "aktiv");
    abgelehnt(await rufe(srv, "otp"), [HTTP_FORBIDDEN, "kyc"], TEXTE.kyc);
    abgelehnt(await rufe(srv, "none"), [HTTP_FORBIDDEN, "kyc"], TEXTE.kyc);
    abgelehnt(await rufe(srv, "ohnekyc"), [HTTP_FORBIDDEN, "kyc"], TEXTE.kyc);
    abgelehnt(await rufe(srv, "gesperrt"), [HTTP_FORBIDDEN, "abo"], TEXTE.abo);
    abgelehnt(await rufe(srv, "offen"), [HTTP_FORBIDDEN, "abo"], TEXTE.abo);
    abgelehnt(await rufe(srv, "beendet"), [HTTP_FORBIDDEN, "abo"], TEXTE.abo);
    abgelehnt(await rufe(srv, "ohnename"), [HTTP_FORBIDDEN, "keine_identitaet"], "keine_identitaet",
    );
    abgelehnt(await rufe(srv, "ohnenummer"), [HTTP_FORBIDDEN, "keine_tenant_nummer"], "keine_tenant_nummer",
    );
    abgelehnt(await rufe(srv, "unbekannt"), [HTTP_FORBIDDEN, "tenant_unbekannt"], "tenant_unbekannt",
    );
    for (const name of ["otp", "none", "ohnekyc", "gesperrt", "offen", "beendet", "ohnename", "ohnenummer"])
      assert.deepEqual(await anrufeVon(srv, name), [], `${name}: kein Call-Datensatz`);
    assert.equal(wahlenBeimAnbieter(srv), 0, "kein abgelehnter Kunde loest beim Anbieter eine Wahl aus");

    const erlaubt = ["ok", "aktiv"];
    for (const name of erlaubt) {
      const antwort = await rufe(srv, name);
      assert.equal(antwort.status, HTTP_OK, `${name}: ein freigeschalteter Mandant wird nicht abgelehnt (${JSON.stringify(antwort.body)})`);
      assert.equal((await anrufeVon(srv, name)).length, 1);
    }
    assert.equal(wahlenBeimAnbieter(srv), erlaubt.length, "jeder erlaubte Anruf wird beim Anbieter genau einmal gewaehlt");
  });
});

test("3395-R4: Stundenlimit - Profil, globales Limit und Fenstergrenze", async () => {
  const alterAnruf = (name, sekunden) =>
    seedCall({ id: `alt_${name}`, tenantId: `t-${name}`, status: "completed", to: "+4915199990000", startedAt: isoVor(sekunden) });
  const zeilen = [
    { name: "keinprofil", tenant: kontingentSaat() },
    { name: "eins", tenant: kontingentSaat() },
    { name: "fuenf", tenant: kontingentSaat() },
    { name: "vorbei", tenant: kontingentSaat() },
    { name: "knapp", tenant: kontingentSaat() },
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

test("Produktion: ein Kunde startet 20 Anrufe je Stunde, der 21. wird mit stundenlimit abgelehnt", async () => {
  const fruehere = Array.from({ length: 19 }, (_, index) =>
    seedCall({ id: `alt_${index}`, tenantId: "t-kunde", status: "completed", to: `+49151999900${10 + index}`, startedAt: isoVor(MIN_S) }),
  );
  const seed = aufbau([{ name: "kunde", tenant: kontingentSaat() }], { calls: fruehere });
  await mitServer({ seed, env: { MAX_CALLS_PER_HOUR: RENDER_ENV.MAX_CALLS_PER_HOUR } }, async (srv) => {
    const zwanzigster = await rufe(srv, "kunde", { to: "+4915112340001" });
    assert.equal(zwanzigster.status, HTTP_OK, `der 20. Anruf der Stunde muss angenommen werden: ${JSON.stringify(zwanzigster.body)}`);
    abgelehnt(await rufe(srv, "kunde", { to: "+4915112340002" }), [HTTP_TOO_MANY, "stundenlimit"], TEXTE.stunde);
  });
});

test("3395-R4: Wiederhol-Limit je Ziel - Obergrenze und Fenstergrenze", async () => {
  const frueher = (name, sekunden) =>
    seedCall({ id: `alt_${name}`, tenantId: `t-${name}`, status: "completed", to: ZIEL, startedAt: isoVor(sekunden) });
  const zeilen = [{ name: "innen", tenant: kontingentSaat() }, { name: "aussen", tenant: kontingentSaat() }, { name: "andere", tenant: kontingentSaat() }];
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
  const zeilen = [{ name: "at", tenant: kontingentSaat() }, { name: "frei", tenant: kontingentSaat() }];
  const seed = aufbau(zeilen, { profile: { at: { allowedCountryCodes: ["+43"] } } });
  await mitServer({ seed, env: { ALLOWED_COUNTRY_CODES: "+43,+49" } }, async (srv) => {
    abgelehnt(await rufe(srv, "at"), [HTTP_FORBIDDEN, "land"], "land",
    );
    assert.equal((await rufe(srv, "at", { to: AT_ZIEL })).status, HTTP_OK);
    assert.equal((await rufe(srv, "frei")).status, HTTP_OK);
    assert.equal((await rufe(srv, "frei", { to: AT_ZIEL })).status, HTTP_OK);
    abgelehnt(await rufe(srv, "frei", { to: "+33612345678" }), [HTTP_FORBIDDEN, "land"], "land",
    );
  });
});
