import assert from "node:assert/strict";
import { test } from "node:test";

import { DOMESTIC_TEST_NUMBER, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const EINE_STUNDE_MS = 60 * 60 * 1000;
const ZEITGRENZE_MS = 120_000;
const VOR_DEM_VORSTELLEN = "zeit_speicher_vorher";
const NACH_DEM_VORSTELLEN = "zeit_speicher_nachher";
const ZIEL = "+4915112345678";
const ANRUF_IM_POSTEINGANG = "call_posteingang_test_uhr";

const DATENBANK_UHR_SQL = "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms";

const zweiAnrufe = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" }],
    calls: [VOR_DEM_VORSTELLEN, NACH_DEM_VORSTELLEN].map((id) => seedCall({ id, from: DOMESTIC_TEST_NUMBER.e164, to: ZIEL })),
  });

const anrufImPosteingang = () =>
  seedState({
    calls: [
      seedCall({
        id: ANRUF_IM_POSTEINGANG,
        direction: "inbound",
        status: "completed",
        startedAt: "2026-12-08T09:55:00.000Z",
        inboxEntryAt: "2026-12-08T10:00:00.000Z",
        inboxSeenAt: null,
      }),
    ],
  });

const meldeBesetzt = (srv, anrufId) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${anrufId}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "busy" }),
  });

async function hinweisNachBesetzt(t, srv, anrufId) {
  assert.equal((await meldeBesetzt(srv, anrufId)).status, HTTP_OK);
  const stand = await srv.warteBis(t, async () => {
    const zustand = await srv.leseSpeicher();
    return (zustand.notifications ?? []).some((eintrag) => eintrag.callId === anrufId) && zustand;
  });
  return stand.notifications.find((eintrag) => eintrag.callId === anrufId);
}

async function datenbankUhrMs(srv) {
  const { rows } = await srv.sql(DATENBANK_UHR_SQL);
  return rows[0].ms;
}

test("zeitstempel-des-speichers: angehalten und um eine Stunde vorgestellt, liegt der Hinweis des Speichers genau eine Stunde nach dem Hinweis davor", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ seed: zweiAnrufe() });
  try {
    await uhrAnhalten(srv);
    const vorher = await hinweisNachBesetzt(t, srv, VOR_DEM_VORSTELLEN);
    await uhrVorstellen(srv, EINE_STUNDE_MS);
    const nachher = await hinweisNachBesetzt(t, srv, NACH_DEM_VORSTELLEN);
    assert.equal(
      Date.parse(nachher.at) - Date.parse(vorher.at),
      EINE_STUNDE_MS,
      `der Speicher setzt den Zeitpunkt eines Hinweises aus der Zeitquelle: unter angehaltener und um eine Stunde ` +
        `vorgestellter Test-Uhr liegt ${nachher.at} genau eine Stunde nach ${vorher.at}`,
    );
  } finally {
    await srv.stop();
  }
});

test("zeitstempel-des-speichers: angehalten und um eine Stunde vorgestellt, traegt die Gesehen-Marke des Posteingangs-Abrufs die Zeit der Test-Uhr", async () => {
  const srv = await starteHermesAufPglite({ seed: anrufImPosteingang() });
  try {
    const vorDemAnhalten = await datenbankUhrMs(srv);
    await uhrAnhalten(srv);
    await uhrVorstellen(srv, EINE_STUNDE_MS);
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/inbox/poll`, { method: "POST" });
    const nachDemAbruf = await datenbankUhrMs(srv);
    assert.equal(antwort.status, HTTP_OK);
    const { entries } = await antwort.json();
    assert.deepEqual(
      entries.map((eintrag) => eintrag.call_id),
      [ANRUF_IM_POSTEINGANG],
    );

    const { rows } = await srv.sql("SELECT inbox_seen_at AS gesehen FROM call WHERE id = $1", [ANRUF_IM_POSTEINGANG]);
    const gesehenMs = Date.parse(rows[0].gesehen);
    assert.ok(
      gesehenMs >= vorDemAnhalten + EINE_STUNDE_MS,
      `der Speicher setzt die Gesehen-Marke aus der Zeitquelle: sie traegt die um eine Stunde vorgestellte Zeit der Test-Uhr, nicht die echte Uhr (${rows[0].gesehen})`,
    );
    assert.ok(
      gesehenMs <= nachDemAbruf + EINE_STUNDE_MS,
      `die Gesehen-Marke liegt nicht hinter der um eine Stunde vorgestellten Test-Uhr (${rows[0].gesehen})`,
    );
  } finally {
    await srv.stop();
  }
});
