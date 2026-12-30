import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { fuegeBestandszeileEin } from "../gemeinsam/testdatenbank-bestand.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { neueAnrufNummer } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const EIGENE_NUMMER = "+15005550006";
const FRIST_S = 75;
const EINE_MS_VOR_FRIST_S = 74.999;
const KURZ_NACH_DEM_START_S = 5;
const MEHRERE_ABFRAGEN = 3;
const POLL_MS = 100;
const GESPRAECH_PFAD = /^\/v1\/convai\/conversations\/([^/?]+)/;
const NAECHSTE_ABFRAGE_SQL = "SELECT faellig_um FROM anruf_frist WHERE call_id = $1 AND art = 'abfrage'";

const { EL_CONVAI_SIP, TELNYX_BUDGET } = KOSTENPROFIL;
const GESPROCHEN = [{ role: "agent", message: "Guten Tag" }];
const dauer = (sekunden) => ({ call_duration_secs: sekunden });
const besetzt = (reason) => ({ ...dauer(0), error: { reason } });
const laufend = (zusatz = {}) => ({ status: "in-progress", transcript: [], metadata: dauer(0), ...zusatz });
const beendet = (zusatz = {}) => laufend({ status: "done", ...zusatz });

const umgebung = {};
let testUhrMs = Date.parse(isoVor(0));
let nummer = 0;

async function starteAnbieter() {
  const gespraeche = new Map();
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    req.resume();
    const kennung = GESPRAECH_PFAD.exec(req.url)?.[1];
    const gespraech = gespraeche.get(kennung);
    if (req.method === "GET" && gespraech) gespraech.abfragen += 1;
    if (req.method === "DELETE" && gespraech) gespraech.beendet += 1;
    ereignisse.emit("aenderung", "attrappe");
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(req.method === "GET" ? { conversation_id: kennung, ...gespraech?.antwort } : {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    gespraeche,
    ereignisse,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

before(async () => {
  umgebung.anbieter = await starteAnbieter();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ELEVENLABS_API_BASE: umgebung.anbieter.url,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: String(POLL_MS),
      FRISTEN_TAKT_MS: "40",
    },
  });
  await umgebung.srv.uhr.stellen(isoVor(0, testUhrMs));
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.anbieter?.close();
}, GRENZE);

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.anbieter.ereignisse]);

async function stelleVor(ms) {
  testUhrMs += ms;
  await uhrVorstellen(umgebung.srv, ms);
}

async function legeAnrufAn({ alterS, antwort, costProfile = EL_CONVAI_SIP }) {
  nummer += 1;
  const id = `nicht_erreicht_${nummer}`;
  const kennung = `conv_${id}`;
  const gespraech = { antwort, abfragen: 0, beendet: 0 };
  umgebung.anbieter.gespraeche.set(kennung, gespraech);
  const start = isoVor(alterS, testUhrMs);
  const werte = {
    id,
    tenantId: BOOTSTRAP_TENANT_ID,
    direction: "outbound",
    provider: "telnyx",
    costProfile,
    streamToken: `token-${id}`,
    from: EIGENE_NUMMER,
    to: neueAnrufNummer(nummer),
    language: "de",
    status: "active",
    startedAt: start,
    answeredAt: start,
    maxDurationS: 3600,
    elevenlabsConversationId: kennung,
  };
  await fuegeBestandszeileEin({ query: umgebung.srv.sql }, "calls", { werte, pfad: id });
  await setzeFrist(umgebung.srv.sql, { callId: id, art: "abfrage", um: isoVor(0, testUhrMs) });
  return { id, start, gespraech };
}

async function leseAnruf(id) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${id}`);
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

const istBeendet = async (id) => (await leseAnruf(id)).status !== "active";

async function abfrageAusgewertet(id) {
  const { rows } = await umgebung.srv.sql(NAECHSTE_ABFRAGE_SQL, [id]);
  return rows.length === 1 && Date.parse(rows[0].faellig_um) === testUhrMs + POLL_MS;
}

async function pruefeLaeuftWeiter(t, { id, gespraech }, abfragen = MEHRERE_ABFRAGEN) {
  for (let runde = 1; runde <= abfragen; runde += 1) {
    if (runde > 1) await stelleVor(POLL_MS);
    await warteAuf(t, async () => (await abfrageAusgewertet(id)) || (await istBeendet(id)));
    assert.equal((await leseAnruf(id)).status, "active", "der Anruf läuft weiter");
    assert.equal(gespraech.abfragen, runde, "Hermes hat das Gespräch beim Anbieter abgefragt");
    assert.equal(gespraech.beendet, 0, "Hermes beendet das Gespräch beim Anbieter nicht");
  }
}

async function pruefeEnde(t, { id, start }, { status, grund }) {
  await warteAuf(t, () => istBeendet(id));
  await umgebung.srv.hintergrund.abwarten();
  const anruf = await leseAnruf(id);
  assert.equal(anruf.status, status);
  assert.equal(anruf.failureReason ?? null, grund);
  assert.equal(anruf.answeredAt, start, "die Meldung von ElevenLabs ändert den Zeitpunkt der Annahme nicht");
}

async function pruefeNichtErreicht(t, anruf) {
  await pruefeEnde(t, anruf, { status: "failed", grund: "no-answer" });
  await warteAuf(t, () => anruf.gespraech.beendet > 0);
}

for (const [name, costProfile] of [["ElevenLabs", EL_CONVAI_SIP], ["Telnyx", TELNYX_BUDGET]]) {
  test(`Nimmt über ${name} niemand ab, läuft der Anruf 1 ms vor Ablauf der 75 s noch und endet danach als no-answer, auch beim Anbieter`, GRENZE, async (t) => {
    const anruf = await legeAnrufAn({ alterS: EINE_MS_VOR_FRIST_S, antwort: laufend(), costProfile });
    await pruefeLaeuftWeiter(t, anruf, 1);
    await stelleVor(POLL_MS);
    await pruefeNichtErreicht(t, anruf);
  });
}

for (const { name, alterS, antwort } of [
  { name: "der Anruf hat gerade erst begonnen", alterS: 0, antwort: laufend() },
  { name: "nach 150 s belegen gesprochene Zeilen die Annahme", alterS: FRIST_S * 2, antwort: laufend({ transcript: GESPROCHEN }) },
  { name: "nach 150 s belegt die Dauer beim Anbieter die Annahme", alterS: FRIST_S * 2, antwort: laufend({ metadata: dauer(12) }) },
]) {
  test(`Hermes lässt den Anruf weiterlaufen: ${name}`, GRENZE, async (t) => {
    await pruefeLaeuftWeiter(t, await legeAnrufAn({ alterS, antwort }));
  });
}

for (const { name, antwort } of [
  { name: "Zeilen ohne Text", antwort: laufend({ transcript: [{ role: "agent", message: "" }, null] }) },
  { name: "eine Dauer, die keine Zahl ist", antwort: laufend({ metadata: dauer("12") }) },
  { name: "ein Gespräch ohne metadata und ohne Transkript", antwort: laufend({ metadata: undefined, transcript: undefined }) },
]) {
  test(`Nach 75 s endet der Anruf als no-answer, denn als Annahme zählt nicht: ${name}`, GRENZE, async (t) => {
    await pruefeNichtErreicht(t, await legeAnrufAn({ alterS: FRIST_S, antwort }));
  });
}

for (const { name, antwort, status, grund } of [
  { name: "Dauer 0", antwort: beendet(), status: "failed", grund: "no-answer" },
  { name: "486 Busy Here", antwort: beendet({ metadata: besetzt("SIP Status: 486 Busy Here") }), status: "failed", grund: "busy" },
  { name: "486 Busy Here mit D21", antwort: beendet({ metadata: besetzt("SIP Status: 486 Busy Here D21") }), status: "failed", grund: "busy" },
  { name: "gesprochene Zeilen bei Dauer 0", antwort: beendet({ transcript: GESPROCHEN }), status: "completed", grund: null },
  { name: "Dauer 12 s ohne Zeilen", antwort: beendet({ metadata: dauer(12) }), status: "completed", grund: null },
  { name: "keine metadata", antwort: beendet({ metadata: undefined }), status: "completed", grund: null },
]) {
  test(`Meldet der Anbieter das Gespräch als beendet, ist der Anruf sofort ${status}, Grund ${grund ?? "keiner"}: ${name}`, GRENZE, async (t) => {
    await pruefeEnde(t, await legeAnrufAn({ alterS: KURZ_NACH_DEM_START_S, antwort }), { status, grund });
  });
}
