import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { LEBENSZEICHEN_TAKT_MS } from "../../src/begriffe/speicher.ts";
import { seedCall, seedState } from "../helpers.js";
import { oeffneFassadeAufPglite, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const EINE_STUNDE_MS = 60 * 60 * 1000;
const ANRUF = "call_posteingang_test_uhr";
const IM_POSTEINGANG_SEIT = "2026-12-08T10:00:00.000Z";
const BELEGUNGEN = 3;
const HOECHSTENS_AUF_LEBENSZEICHEN_WARTEN_MS = 20_000;

const DATENBANK_UHR_SQL = "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms";

async function datenbankUhrMs(srv) {
  const { rows } = await srv.sql(DATENBANK_UHR_SQL);
  return rows[0].ms;
}

const anrufImPosteingang = () =>
  seedState({
    calls: [
      seedCall({
        id: ANRUF,
        direction: "inbound",
        status: "completed",
        startedAt: "2026-12-08T09:55:00.000Z",
        inboxEntryAt: IM_POSTEINGANG_SEIT,
        inboxSeenAt: null,
      }),
    ],
  });

test("bei angehaltener und um eine Stunde vorgestellter Test-Uhr traegt die Gesehen-Marke, die der Speicher beim Posteingangs-Abruf setzt, die Zeit der Test-Uhr", async () => {
  const srv = await starteHermesAufPglite({ seed: anrufImPosteingang() });
  try {
    const vorDemAnhalten = await datenbankUhrMs(srv);
    await uhrAnhalten(srv);
    await uhrVorstellen(srv, EINE_STUNDE_MS);
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/inbox/poll`, { method: "POST" });
    const nachDemAbruf = await datenbankUhrMs(srv);
    assert.equal(antwort.status, HTTP_OK);
    const { entries } = await antwort.json();
    assert.deepEqual(entries.map((eintrag) => eintrag.call_id), [ANRUF]);

    const { rows } = await srv.sql("SELECT inbox_seen_at AS gesehen FROM call WHERE id = $1", [ANRUF]);
    const gesehenMs = Date.parse(rows[0].gesehen);
    assert.ok(
      gesehenMs >= vorDemAnhalten + EINE_STUNDE_MS,
      `die Gesehen-Marke traegt die um eine Stunde vorgestellte Zeit der Test-Uhr (Zeitquelle src/utils/zeitquelle.ts), nicht die echte Uhr: ${rows[0].gesehen}`,
    );
    assert.ok(gesehenMs <= nachDemAbruf + EINE_STUNDE_MS, `die Gesehen-Marke liegt nicht hinter der Test-Uhr: ${rows[0].gesehen}`);
  } finally {
    await srv.stop();
  }
});

const { speicher, db } = await oeffneFassadeAufPglite();

const lebendeInstanzen = async () => (await db.query("SELECT kennung FROM instanz_lebenszeichen")).rows;

const laufendeWecker = () => process.getActiveResourcesInfo().filter((art) => art === "Timeout").length;

async function lebenszeichenAbwarten() {
  const frist = AbortSignal.timeout(HOECHSTENS_AUF_LEBENSZEICHEN_WARTEN_MS);
  for (;;) {
    const zeilen = await lebendeInstanzen();
    if (zeilen.length > 0) return zeilen;
    if (frist.aborted) return zeilen;
    await new Promise(setImmediate);
  }
}

test("Lebenszeichen: nach stoppen() und abmelden() schreibt der Takt die Instanz auch nach der Taktzeit nicht wieder", async (t) => {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
  const takt = await speicher.starteInstanzTakt();
  assert.equal((await lebendeInstanzen()).length, 1, "der Start meldet die Instanz");

  await takt.stoppen();
  await takt.abmelden();
  assert.deepEqual(await lebendeInstanzen(), [], "abmelden loescht das Lebenszeichen");

  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  await takt.stoppen();
  assert.deepEqual(await lebendeInstanzen(), [], "ein gestoppter Takt meldet die Instanz nach der Taktzeit nicht wieder");
});

test("Lebenszeichen: ohne stoppen() meldet derselbe Takt die abgemeldete Instanz nach der Taktzeit wieder", async (t) => {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
  const takt = await speicher.starteInstanzTakt();
  t.after(async () => {
    await takt.stoppen();
    await takt.abmelden();
  });
  await takt.abmelden();
  assert.deepEqual(await lebendeInstanzen(), [], "abmelden loescht das Lebenszeichen");

  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  assert.equal(
    (await lebenszeichenAbwarten()).length,
    1,
    "der laufende Takt meldet die Instanz nach der Taktzeit wieder, also stellt starteInstanzTakt den Takt ueber die gemockte Uhr",
  );
});

test("Leitungsplaetze: nach fertigen Belegungen und Freigaben bleibt kein Wecker der Frist stehen, der den Prozess beim Abschalten aufhaelt", async () => {
  const vorher = laufendeWecker();
  for (let nr = 0; nr < BELEGUNGEN; nr += 1) {
    const callId = `call_wecker_${nr}`;
    const { entscheidung } = await speicher.leitungsplaetze.belegenAusgehend({
      callId,
      tenantId: "tenant_wecker",
      weg: "elevenlabs",
      maxDauerS: 60,
      hoechstzahlKunde: BELEGUNGEN,
    });
    assert.equal(entscheidung, speicher.LEITUNGSPLATZ_ENTSCHEIDUNG.FREI, "die Belegung gelingt");
    await speicher.leitungsplaetze.freigeben(callId);
  }
  assert.ok(
    laufendeWecker() <= vorher,
    `nach den Belegungen laeuft kein zusaetzlicher Wecker mehr (vorher ${vorher}, nachher ${laufendeWecker()})`,
  );
});
