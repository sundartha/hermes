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
  mitHermesAufPostgresHartNeustartbar,
  neueAnrufe,
  postgresVorhanden,
  rufeAnMit,
  vorspannAbgespielt,
} from "./hermes-mit-postgres.js";

const SPEICHERDATEI = "store.json";

function keineSpeicherdatei(srv) {
  assert.equal(fs.existsSync(path.join(srv.dataDir, SPEICHERDATEI)), false, "im Datenordner entsteht keine store.json");
}

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;

const FRISTEN_ENV = Object.freeze({ FRISTEN_TAKT_MS: "40" });

const beendet = (anruf) => anruf.status !== "active";
const gestartet = (anruf) => Boolean(anruf.konversation);

async function aufgelegt(t, anbieter, anruf) {
  await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.beendetAnruf(anruf.id));
}

async function startet(srv, auftrag) {
  assert.equal((await rufeAnMit(srv, auftrag)).status, HTTP_OK);
}

test("PG-MAXDAUER: ein EL-Anruf endet per SQL nach seiner Max-Dauer, ein zugleich gestarteter laengerer laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  await mitHermesAufPostgres(t, { env: FRISTEN_ENV, aenderungen: true }, async ({ srv, anbieter, sql, aenderungen }) => {
    const warten = { t, aenderungen };
    const [lang, kurz] = [ziel(), ziel()];
    await startet(srv, { to: lang });
    await startet(srv, { to: kurz });
    await vorspannAbgespielt(sql, kurz, warten);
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

