import { after, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { INBOUND_FROM, INBOUND_TO, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const BEGINN_VOR_S = 300;
const MAX_DAUER_S = 3600;
const LETZTER = "call_letzter";
const SCHWELLEN_WIE_LIVE = {
  OUTAGE_ALERT_WINDOW_MS: "3600000",
  OUTAGE_ALERT_MIN_FAILURES: "3",
  INBOUND_OUTAGE_ALERT_WINDOW_MS: "21600000",
  INBOUND_OUTAGE_ALERT_MIN_FAILURES: "2",
};

const geoeffnet = [];
after(async () => {
  await Promise.all(geoeffnet.map((schliessen) => schliessen()));
});

async function post(srv, pfad, felder = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", body: new URLSearchParams(felder) });
  assert.equal(antwort.status, HTTP_OK, `${pfad}\n${srv.stdout}`);
}

const beendet = (endedAt) => ({ status: "failed", endedAt, billedAt: endedAt });
const ausgehend = (id, extra = {}) => seedCall({ id, startedAt: isoVor(BEGINN_VOR_S), ...extra });
const eingehend = (id, extra = {}) =>
  seedCall({
    id,
    direction: "inbound",
    provider: "telnyx",
    from: INBOUND_FROM,
    to: INBOUND_TO,
    twilioSid: `v3:${id}`,
    maxDurationS: MAX_DAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
    startedAt: isoVor(BEGINN_VOR_S),
    answeredAt: isoVor(BEGINN_VOR_S),
    ...extra,
  });

const RICHTUNGEN = [
  {
    name: "der dritte ausgehende Anruf mit demselben Fehlergrund",
    grund: "not-placed:invite-403",
    fehler: 3,
    laufend: () => ausgehend(LETZTER),
    gescheitert: (id, ende) => ausgehend(id, { failureReason: "not-placed:invite-403", ...beendet(ende) }),
    scheitern: (srv) => post(srv, `/voice/status?callId=${LETZTER}`, { CallStatus: "failed", SipHangupCause: "403" }),
  },
  {
    name: "der zweite eingehende Anruf mit gescheiterter Uebergabe",
    grund: "inbound-el:uebergabe",
    fehler: 2,
    laufend: () => eingehend(LETZTER),
    gescheitert: (id, ende) => eingehend(id, { failureReason: "el_uebergabe_gescheitert", elFallbackAt: isoVor(BEGINN_VOR_S), ...beendet(ende) }),
    scheitern: async (srv) => {
      await post(srv, `/voice/el-rueckfall?callId=${LETZTER}&quelle=frist`);
      await post(srv, `/voice/status?callId=${LETZTER}`, { CallStatus: "completed" });
    },
  },
];

const ENDEN = [
  { wann: "die frueheren endeten vor ihm", endeVorS: 120 },
  { wann: "die frueher gespeicherten endeten kurz nach ihm", endeVorS: -60 },
];

async function starteUmgebung(calls) {
  const eingang = await starteBetterStackAttrappe();
  geoeffnet.push(eingang.close);
  const el = await starteAnbieterAttrappe();
  geoeffnet.push(el.close);
  const srv = await starteHermesAufTestdatenbank({
    env: { ...SCHWELLEN_WIE_LIVE, BETTERSTACK_ALERT_URL: eingang.url, ELEVENLABS_API_BASE: el.url, ELEVENLABS_API_KEY: "test-key" },
    seed: { ...seedState({ settings: { allowSummaries: false }, calls }), outageAlerts: [] },
  });
  return { eingang, srv };
}

const ausfallZeilen = (srv) => (srv.stdout.match(/^\[outage\].*$/gm) ?? []).join(" | ");

async function ausfallBearbeitet(srv, grund) {
  const marker = (await srv.leseSpeicher()).outageAlerts.find(({ code }) => code === grund);
  return marker && (marker.reportedAt || srv.stdout.includes(`outage_detected klasse=${grund}`));
}

for (const { name, grund, fehler, laufend, gescheitert, scheitern } of RICHTUNGEN) {
  for (const { wann, endeVorS } of ENDEN) {
    test(`Ausfallmeldung geht sofort und genau einmal raus: ${name}, ${wann}`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const fruehere = Array.from({ length: fehler - 1 }, (_, i) => gescheitert(`call_frueher_${i}`, isoVor(endeVorS)));
      const { eingang, srv } = await starteUmgebung([...fruehere, laufend()]);
      try {
        await scheitern(srv);
        await srv.warteBis(t, () => ausfallBearbeitet(srv, grund), [eingang.ereignisse]);
        await eingang.schranke();
        const meldungen = eingang.meldungen.map(({ id, status, text }) => ({ id, status, fehler: /fehler=\d+/.exec(text)?.[0] }));
        assert.deepEqual(meldungen, [{ id: grund, status: "alert", fehler: `fehler=${fehler}` }], `Meldungen beim Eingang; Hermes schrieb: ${ausfallZeilen(srv)}`);
      } finally {
        await srv.stop();
      }
    });
  }
}
