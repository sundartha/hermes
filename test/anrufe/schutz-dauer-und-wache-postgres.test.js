import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { warteBis } from "../pg-helpers.js";
import {
  anrufAnBis,
  hoechstdauerFaellig,
  hoechstdauerGespeichert,
  mitHermesAufPostgres,
  mitHermesAufPostgresGeseedet,
  mitHermesAufPostgresHartNeustartbar,
  neueAnrufe,
  postgresVorhanden,
  rufeAnMit,
  seedeLaufendenAnruf,
  seedeVerbrauch,
  vorspannAbgespielt,
} from "./hermes-mit-postgres.js";

const SPEICHERDATEI = "store.json";

function keineSpeicherdatei(srv) {
  assert.equal(fs.existsSync(path.join(srv.dataDir, SPEICHERDATEI)), false, "im Datenordner entsteht keine store.json");
}

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_PAYMENT_REQUIRED = 402;

const KOSTENDECKE_CENT = 1000;
const RESTBUDGET_UNTER_DEN_LAUFENDEN_KOSTEN_CENT = 210;
const RESTBUDGET_UEBER_DEN_LAUFENDEN_KOSTEN_CENT = 230;
const TARIF_CENT = "20";
const LAUFENDER_ANRUF_MS = (9 * 60 + 5) * 1000;
const LAUFENDER_ANRUF_MAX_S = 1800;
const VERBRAUCH_SQL = "SELECT cost_eur * 100 AS cent FROM usage";

const FRISTEN_ENV = Object.freeze({ FRISTEN_TAKT_MS: "40" });

const WACHE_ENV = Object.freeze({
  ...FRISTEN_ENV,
  DEFAULT_TENANT_BUDGET_CENTS: String(KOSTENDECKE_CENT),
  VOICE_TARIFF_DOMESTIC_CENTS: TARIF_CENT,
  VOICE_TARIFF_DEFAULT_CENTS: TARIF_CENT,
  BUDGET_WATCHDOG_INTERVAL_MS: "200",
});

const beendet = (anruf) => anruf.status !== "active";
const gestartet = (anruf) => Boolean(anruf.konversation);

function laufenderAnrufBeiVerbrauch(ziel, verbraucht) {
  return async (sql) => {
    await seedeLaufendenAnruf(sql, {
      ziel,
      laeuftSeitMs: LAUFENDER_ANRUF_MS,
      maxDurationS: LAUFENDER_ANRUF_MAX_S,
    });
    await seedeVerbrauch(sql, verbraucht);
  };
}

async function aufgelegt(t, anbieter, anruf) {
  await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.beendetAnruf(anruf.id));
}

async function startet(srv, auftrag) {
  assert.equal((await rufeAnMit(srv, auftrag)).status, HTTP_OK);
}

async function endeMitBudget(t, { srv, anbieter, sql, aenderungen }, ziel) {
  await startet(srv, { to: ziel });
  const anruf = await anrufAnBis(sql, { ziel, genug: beendet, t, aenderungen });
  assert.equal(anruf.failure_reason, "budget-exhausted");
  await aufgelegt(t, anbieter, anruf);
}

test("PG-MAXDAUER: ein EL-Anruf endet per SQL nach seiner Max-Dauer, ein zugleich gestarteter laengerer laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  await mitHermesAufPostgres(t, { env: FRISTEN_ENV, aenderungen: true }, async ({ srv, anbieter, sql, aenderungen }) => {
    const warten = { t, aenderungen };
    const [lang, kurz] = [ziel(), ziel()];
    await startet(srv, { to: lang });
    await startet(srv, { to: kurz });
    await hoechstdauerFaellig(sql, kurz, warten);
    const anruf = await anrufAnBis(sql, { ziel: kurz, genug: beendet, ...warten });
    assert.equal(anruf.status, "completed");
    assert.equal(anruf.failure_reason, "max-duration-cap");
    await aufgelegt(t, anbieter, anruf);
    const langer = await anrufAnBis(sql, { ziel: lang, genug: gestartet, ...warten });
    assert.equal(langer.status, "active");
    assert.equal(anbieter.beendetGespraech(langer.konversation), false);
    keineSpeicherdatei(srv);
  });
});

test("PG-MAXDAUER-NEUSTART: nach hartem Neustart beendet der zweite Lauf den laufenden Anruf mit seiner Max-Dauer", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  const optionen = { env: FRISTEN_ENV, aenderungen: true };
  await mitHermesAufPostgresHartNeustartbar(t, optionen, async ({ srv, anbieter, sql, neustartHart, aenderungen }) => {
    const warten = { t, aenderungen };
    const to = ziel();
    await startet(srv, { to });
    const laufend = await anrufAnBis(sql, { ziel: to, genug: gestartet, ...warten });
    assert.equal(laufend.status, "active");
    await hoechstdauerGespeichert(sql, to, warten);
    await vorspannAbgespielt(sql, to, warten);
    const zweiter = await neustartHart();
    await hoechstdauerFaellig(sql, to, warten);
    const anruf = await anrufAnBis(sql, { ziel: to, genug: beendet, ...warten });
    assert.equal(anruf.failure_reason, "max-duration-cap");
    await aufgelegt(t, zweiter.anbieter, anruf);
    assert.equal(anbieter.beendetGespraech(anruf.konversation), false);
    keineSpeicherdatei(zweiter.srv);
  });
});

test("PG-GELD-WACHE: reisst ein laufender Anruf die Kostendecke, beendet die Geld-Wache einen neuen EL-Anruf mit budget-exhausted", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  const seed = laufenderAnrufBeiVerbrauch(
    ziel(),
    KOSTENDECKE_CENT - RESTBUDGET_UNTER_DEN_LAUFENDEN_KOSTEN_CENT,
  );
  await mitHermesAufPostgresGeseedet(t, { env: WACHE_ENV, seed, aenderungen: true }, async (lauf) => {
    await endeMitBudget(t, lauf, ziel());
    keineSpeicherdatei(lauf.srv);
  });
});

test("PG-GELD-WACHE Kontrolle: unter der Kostendecke endet der EL-Anruf an seiner Max-Dauer, nicht an der Geld-Wache", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  const seed = laufenderAnrufBeiVerbrauch(
    ziel(),
    KOSTENDECKE_CENT - RESTBUDGET_UEBER_DEN_LAUFENDEN_KOSTEN_CENT,
  );
  await mitHermesAufPostgresGeseedet(t, { env: WACHE_ENV, seed, aenderungen: true }, async ({ srv, sql, aenderungen }) => {
    const warten = { t, aenderungen };
    const to = ziel();
    await startet(srv, { to });
    await hoechstdauerFaellig(sql, to, warten);
    const anruf = await anrufAnBis(sql, { ziel: to, genug: beendet, ...warten });
    assert.equal(anruf.failure_reason, "max-duration-cap");
    keineSpeicherdatei(srv);
  });
});

test("PG-GELD-WACHE-NEUSTART: reisst der Verbrauch die Decke, waehrend Hermes steht, beendet der zweite Lauf den laufenden Anruf mit budget-exhausted", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  const seed = async () => {};
  await mitHermesAufPostgresGeseedet(
    t,
    { env: WACHE_ENV, seed, aenderungen: true },
    async ({ srv, sql, neustartHartNach, aenderungen }) => {
      const warten = { t, aenderungen };
      const to = ziel();
      await startet(srv, { to });
      assert.equal((await anrufAnBis(sql, { ziel: to, genug: gestartet, ...warten })).status, "active");
      await vorspannAbgespielt(sql, to, warten);
      const zweiter = await neustartHartNach((verwaltung) =>
        seedeVerbrauch(verwaltung, KOSTENDECKE_CENT),
      );
      const anruf = await anrufAnBis(sql, { ziel: to, genug: beendet, ...warten });
      assert.equal(anruf.failure_reason, "budget-exhausted");
      await aufgelegt(t, zweiter.anbieter, anruf);
      keineSpeicherdatei(zweiter.srv);
    },
  );
});

test("PG-KOSTENDECKE-NEUSTART: nach einem Ende mit budget-exhausted und hartem Neustart lehnt Hermes den naechsten Anruf mit 402 ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  const seed = laufenderAnrufBeiVerbrauch(
    ziel(),
    KOSTENDECKE_CENT - RESTBUDGET_UNTER_DEN_LAUFENDEN_KOSTEN_CENT,
  );
  await mitHermesAufPostgresGeseedet(t, { env: WACHE_ENV, seed, aenderungen: true }, async (lauf) => {
    await endeMitBudget(t, lauf, ziel());
    await warteBis(t, { quellen: [lauf.aenderungen] }, async () => {
      const [verbrauch] = (await lauf.sql(VERBRAUCH_SQL)).rows;
      return Number(verbrauch?.cent) >= KOSTENDECKE_CENT;
    });
    const zweiter = await lauf.neustartHartNach(async () => {});
    assert.equal((await rufeAnMit(zweiter.srv, { to: ziel() })).status, HTTP_PAYMENT_REQUIRED);
    assert.equal(zweiter.anbieter.starts().length, 0);
    keineSpeicherdatei(zweiter.srv);
  });
});
