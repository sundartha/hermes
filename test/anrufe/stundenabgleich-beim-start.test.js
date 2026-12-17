import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../../src/utils/timer.ts";

const ZEITGRENZE_MS = 120_000;
const AKTIV_SEIT_MINUTEN = 40;
const GESPRAECHSDAUER_S = 185;
const HTTP_OK = 200;
const HTTP_STOERUNG = 500;
const ABGLEICH_KENNZEICHEN = "[abgleich] anrufe";

const BEENDET = Object.freeze({ anruf: "call_abgleich_beendet", gespraech: "conv_abgleich_beendet" });
const GESTOERT = Object.freeze({ anruf: "call_abgleich_gestoert", gespraech: "conv_abgleich_gestoert" });

async function starteElevenLabsAttrappe() {
  const server = http.createServer((anfrage, antwort) => {
    const beendet = anfrage.url.endsWith(`/${BEENDET.gespraech}`);
    antwort.writeHead(beendet ? HTTP_OK : HTTP_STOERUNG, { "content-type": "application/json" });
    antwort.end(
      JSON.stringify(
        beendet
          ? { conversation_id: BEENDET.gespraech, status: "done", transcript: [], metadata: { call_duration_secs: GESPRAECHSDAUER_S } }
          : { detail: { status: "internal_error" } },
      ),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const haengenderAnruf = ({ anruf, gespraech }, abgehobenUm) =>
  seedCall({
    id: anruf,
    provider: "telnyx",
    status: "active",
    startedAt: abgehobenUm,
    answeredAt: abgehobenUm,
    maxDurationS: 3600,
    elevenlabsConversationId: gespraech,
  });

const abgleichZeile = (ausgabe, anruf) =>
  ausgabe
    .split("\n")
    .slice(0, -1)
    .find((zeile) => zeile.includes(ABGLEICH_KENNZEICHEN) && zeile.includes(anruf));

const anrufAus = (stand, id) => stand.calls.find((eintrag) => eintrag.id === id);

test("Der Abgleich beim Start beendet einen hängenden Anruf rückwirkend, rechnet ihn ab und lässt einen Anruf mit gestörtem Abruf offen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const abgehobenMs = nowSeconds() * MS_PER_SECOND - AKTIV_SEIT_MINUTEN * MS_PER_MINUTE;
  const abgehobenUm = new Date(abgehobenMs).toISOString();
  const elevenLabs = await starteElevenLabsAttrappe();
  let srv;
  try {
    srv = await starteHermesAufPglite({
      env: { SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS, ELEVENLABS_API_BASE: elevenLabs.url, ELEVENLABS_API_KEY: "test-key" },
      seed: seedState({ calls: [haengenderAnruf(BEENDET, abgehobenUm), haengenderAnruf(GESTOERT, abgehobenUm)] }),
    });
    const stand = await srv.warteBis(t, async () => {
      if (!abgleichZeile(srv.stdout, GESTOERT.anruf)) return false;
      const gelesen = await srv.leseSpeicher();
      const ersterBehandelt = anrufAus(gelesen, BEENDET.anruf).billedAt || abgleichZeile(srv.stdout, BEENDET.anruf);
      return ersterBehandelt && gelesen;
    });

    const beendet = anrufAus(stand, BEENDET.anruf);
    assert.equal(beendet.status, "completed", "ein Anruf, dessen Ende ElevenLabs kennt, wird beim Start beendet");
    assert.equal(
      Date.parse(beendet.endedAt),
      abgehobenMs + GESPRAECHSDAUER_S * MS_PER_SECOND,
      "das Ende liegt genau die gemeldete Gesprächsdauer nach dem Abheben",
    );
    assert.ok(beendet.billedAt, "der beendete Anruf ist abgerechnet");

    const gestoert = anrufAus(stand, GESTOERT.anruf);
    assert.equal(gestoert.status, "active", "eine Störung bei ElevenLabs beendet keinen Anruf");
    assert.equal(gestoert.endedAt ?? null, null, "eine Störung bei ElevenLabs setzt kein Ende");
    assert.equal(gestoert.billedAt ?? null, null, "eine Störung bei ElevenLabs rechnet nichts ab");
    assert.ok(
      abgleichZeile(srv.stdout, GESTOERT.anruf).includes(`HTTP ${HTTP_STOERUNG}`),
      "das Log nennt die Ursache, warum der Anruf nicht abgeglichen wurde",
    );
  } finally {
    await srv?.stop();
    await elevenLabs.close();
  }
});
