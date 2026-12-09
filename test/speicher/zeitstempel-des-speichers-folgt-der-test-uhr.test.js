import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState, seedCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite, waitForStoreStatePg } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const EINE_STUNDE_MS = 3_600_000;
const HTTP_OK = 200;
const HOECHSTENS_AUF_HINWEIS_WARTEN_MS = 20_000;
const VOR_DEM_VORSTELLEN = "zeit_speicher_vorher";
const NACH_DEM_VORSTELLEN = "zeit_speicher_nachher";
const ZIEL = "+4915112345678";

const zustand = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" }],
    calls: [VOR_DEM_VORSTELLEN, NACH_DEM_VORSTELLEN].map((id) =>
      seedCall({ id, from: DOMESTIC_TEST_NUMBER.e164, to: ZIEL }),
    ),
  });

const meldeBesetzt = (srv, anrufId) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${anrufId}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "busy" }),
  });

async function hinweisNachBesetzt(srv, anrufId) {
  assert.equal((await meldeBesetzt(srv, anrufId)).status, HTTP_OK);
  const stand = await waitForStoreStatePg(
    srv,
    (st) => (st.notifications ?? []).some((eintrag) => eintrag.callId === anrufId),
    HOECHSTENS_AUF_HINWEIS_WARTEN_MS,
  );
  return stand.notifications.find((eintrag) => eintrag.callId === anrufId);
}

test("zeitstempel-des-speichers: angehalten und um eine Stunde vorgestellt, liegt der Hinweis des Speichers genau eine Stunde nach dem Hinweis davor", async () => {
  const srv = await starteHermesAufPglite({ seed: zustand() });
  try {
    await uhrAnhalten(srv);
    const vorher = await hinweisNachBesetzt(srv, VOR_DEM_VORSTELLEN);
    await uhrVorstellen(srv, EINE_STUNDE_MS);
    const nachher = await hinweisNachBesetzt(srv, NACH_DEM_VORSTELLEN);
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
