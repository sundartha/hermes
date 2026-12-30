import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { seedState, withFetch } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { RENDER_ENV } from "../prod-env.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import * as speicher from "../../src/store/eingang.js";
import { beinLegtAuf, starteSchaltbarenAnbieter, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { calleeVon, elVon } from "./el-bein-attrappe.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAVAILABLE = 503;
const GRENZE = { timeout: 120_000 };
const WAHL_PFAD = "/v2/calls";
const AUFLEGEN_PFAD = /^\/v2\/calls\/([^/]+)\/actions\/hangup$/;
const TTS_PFAD = "/v1/text-to-speech/";
const AUFTRAG = "Tisch fuer zwei reservieren (Leitungsplatz)";
const AUDIO_BYTES = 200_000;
const KENNUNG = "lp";
const KUNDEN_ANZAHL = 33;

const kundeVon = (index) => `t_lp_${index}`;
const absenderVon = (index) => `+1202555${String(2000 + index).padStart(4, "0")}`;
const KUNDEN = Array.from({ length: KUNDEN_ANZAHL }, (_, index) => kundeVon(index));

let zielZaehler = 0;
const neuesZiel = () => `+1202555${String(5000 + (zielZaehler += 1)).padStart(4, "0")}`;

let kundenZaehler = 0;
function neueKunden(anzahl) {
  const kunden = KUNDEN.slice(kundenZaehler, kundenZaehler + anzahl);
  assert.equal(kunden.length, anzahl, "KUNDEN_ANZAHL erhoehen: jeder Fall braucht eigene Kunden");
  kundenZaehler += anzahl;
  return kunden;
}

const anbieter = { ereignisse: new EventEmitter(), gewaehlt: [], leitungen: [], auflegebefehle: new Set(), beendet: new Set(), abgelehnteZiele: new Set() };

const json = (antwort, status, rumpf) => {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
};

function beantworteWahl(antwort, rumpf) {
  const { command_id: befehl, to } = JSON.parse(rumpf);
  const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
  const vomElBein = befehl.endsWith("-el");
  if (!vomElBein) anbieter.gewaehlt.push({ callId, to });
  if (anbieter.abgelehnteZiele.has(to)) return json(antwort, HTTP_BAD_REQUEST, { errors: [{ code: "10000", title: "abgelehnt" }] });
  const leitung = vomElBein ? elVon(callId) : calleeVon(callId);
  anbieter.leitungen.push({ callId, vomElBein, leitung });
  return json(antwort, HTTP_OK, { data: { call_control_id: leitung, result: "ok" } });
}

async function beantworte(anfrage, antwort) {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  antwort.on("finish", () => anbieter.ereignisse.emit("aenderung", "anbieter"));
  if (anfrage.url.startsWith(TTS_PFAD)) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anfrage.url === WAHL_PFAD) return beantworteWahl(antwort, Buffer.concat(teile).toString());
  const auflegen = AUFLEGEN_PFAD.exec(anfrage.url);
  if (auflegen) anbieter.auflegebefehle.add(decodeURIComponent(auflegen[1]));
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

const seed = () =>
  seedState({
    tenants: KUNDEN.map((id) => ({ id, status: "active", kycLevel: "card", ownerName: "Eve Example", country: "US", ...kontingentSaat() })),
    numbers: KUNDEN.map((tenantId, index) => vorspannSeedNummer({ tenantId, nummer: absenderVon(index) })),
    profiles: Object.fromEntries(KUNDEN.map((id) => [id, { maxCallsPerHour: 100 }])),
  });

const umgebung = {};
const starteHermes = (env) => starteHermesAufTestdatenbank({ env: { ...umgebung.anbieter.env, ...env }, seed: seed() });

before(async () => {
  umgebung.anbieter = await starteSchaltbarenAnbieter(beantworte, KENNUNG, KUNDEN);
  [umgebung.srv, umgebung.produktion] = await Promise.all([starteHermes(), starteHermes({ ELEVENLABS_PLAETZE: RENDER_ENV.ELEVENLABS_PLAETZE })]);
}, GRENZE);

after(async () => {
  await Promise.all([umgebung.srv?.stop(), umgebung.produktion?.stop()]);
  await umgebung.anbieter?.close();
}, GRENZE);

async function rufeAn(srv, kunde, { to = neuesZiel(), ...zusatz } = {}) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kunde },
    body: JSON.stringify({ to, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, zusatz.language), ...zusatz }),
  });
  return { status: res.status, body: await res.json(), to };
}

const wurdeGewaehlt = (to) => anbieter.gewaehlt.some((wahl) => wahl.to === to);

async function anrufzeile(srv, callId) {
  const { rows } = await srv.sql("SELECT status, call_control_id, el_call_control_id FROM call WHERE id = $1", [callId]);
  return rows[0];
}

async function leitungEndet(t, srv, { callId, vomElBein, leitung }) {
  if ((await anrufzeile(srv, callId)).status !== "active")
    await srv.warteBis(t, () => anbieter.auflegebefehle.has(leitung), [anbieter.ereignisse]);
  await beinLegtAuf(srv, callId, { vomElBein });
  anbieter.beendet.add(leitung);
}

const LAUFENDE_SQL = `SELECT id, tenant_id FROM call WHERE tenant_id = ANY($1) AND status = 'active' ORDER BY call_control_id IS NOT NULL`;

async function gibAllePlaetzeFrei(t, srv, kunden) {
  const { rows: laufende } = await srv.sql(LAUFENDE_SQL, [kunden]);
  for (const { id, tenant_id: kunde } of laufende) {
    const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST", headers: { "X-Internal-Tenant": kunde } });
    assert.equal(abbruch.status, HTTP_OK, `Aufraeumen: Anruf ${id} laesst sich abbrechen`);
  }
  const { rows: anrufe } = await srv.sql("SELECT id FROM call WHERE tenant_id = ANY($1)", [kunden]);
  const eigene = new Set(anrufe.map(({ id }) => id));
  for (const leitung of anbieter.leitungen.filter((eintrag) => eigene.has(eintrag.callId) && !anbieter.beendet.has(eintrag.leitung)))
    await leitungEndet(t, srv, leitung);
  await srv.warteBis(t, async () => (await srv.sql("SELECT 1 FROM leitungsplatz WHERE tenant_id = ANY($1)", [kunden])).rows.length === 0);
}

async function mitLaufendenAnrufen(t, belegung, { srv = umgebung.srv, weitereKunden = 0 } = {}) {
  const kunden = neueKunden(belegung.length + weitereKunden);
  t.after((haken) => gibAllePlaetzeFrei(haken, srv, kunden), GRENZE);
  const laufende = [];
  for (const [index, anzahl] of belegung.entries())
    for (let k = 0; k < anzahl; k += 1) {
      const { status, body, to } = await rufeAn(srv, kunden[index]);
      assert.equal(status, HTTP_OK, `Vorbedingung: ein Anruf von ${kunden[index]} wird angenommen: ${JSON.stringify(body)}`);
      assert.ok(wurdeGewaehlt(to), `Anruf ${laufende.length + 1} wird sofort gewaehlt`);
      laufende.push({ kunde: kunden[index], callId: body.callId, to });
    }
  return { srv, laufende, weitere: kunden.slice(belegung.length) };
}

async function wartetUngewaehlt(srv, { status, body, to }) {
  assert.equal(status, HTTP_OK, JSON.stringify(body));
  assert.equal(body.status, "dialing");
  assert.equal(body.deduplicated, false);
  const zeile = await anrufzeile(srv, body.callId);
  assert.deepEqual([zeile.status, zeile.call_control_id], ["active", null], "der Anruf wartet, ohne gewaehlt zu sein");
  assert.ok(!wurdeGewaehlt(to), "beim Anbieter kommt keine weitere Wahl an");
}

const wirdGewaehlt = (t, srv, callId) => srv.warteBis(t, async () => (await anrufzeile(srv, callId)).call_control_id);

test("Anbieter voll: laufen vier ausgehende ElevenLabs-Anrufe, wird der fuenfte angenommen und wartet ungewaehlt", GRENZE, async (t) => {
  const { srv, weitere: [kunde] } = await mitLaufendenAnrufen(t, [2, 1, 1], { weitereKunden: 1 });
  await wartetUngewaehlt(srv, await rufeAn(srv, kunde));
});

test("Anbieter voll in Produktion: achtzehn ausgehende ElevenLabs-Anrufe laufen gleichzeitig, der neunzehnte wird angenommen und wartet ungewaehlt", GRENZE, async (t) => {
  const { srv, weitere: [kunde] } = await mitLaufendenAnrufen(t, [2, 2, 2, 2, 2, 2, 2, 2, 2], { srv: umgebung.produktion, weitereKunden: 1 });
  await wartetUngewaehlt(srv, await rufeAn(srv, kunde));
});

for (const sprache of ["de", "fr"])
  test(`Kunde voll: der dritte gleichzeitige Anruf eines Kunden wird bei Anrufsprache ${sprache} mit 429 gleichzeitig_limit abgelehnt und nicht gewaehlt`, GRENZE, async (t) => {
    const { srv, laufende: [{ kunde }] } = await mitLaufendenAnrufen(t, [2]);
    const { status, body, to } = await rufeAn(srv, kunde, { language: sprache });
    assert.equal(status, HTTP_TOO_MANY_REQUESTS);
    assert.equal(body.error, "gleichzeitig_limit", "error ist die Kennung, kein Satz");
    assert.ok(!wurdeGewaehlt(to), "der abgelehnte Anruf wird nicht gewaehlt");
  });

test("Anbieter voll: ein erneuter Start desselben Ziels meldet den laufenden Anruf", GRENZE, async (t) => {
  const { srv, laufende } = await mitLaufendenAnrufen(t, [2, 1, 1]);
  const { kunde, callId, to } = laufende[2];
  const wieder = await rufeAn(srv, kunde, { to });
  assert.equal(wieder.status, HTTP_OK);
  assert.equal(wieder.body.deduplicated, true);
  assert.equal(wieder.body.callId, callId);
  assert.equal(anbieter.gewaehlt.filter((wahl) => wahl.to === to).length, 1, "das Ziel wird kein zweites Mal gewaehlt");
});

async function gespraechMitSitzung(t, srv, callId) {
  await initInhaltAufTestdatenbank(srv, { callId, agentId: `agent_${KENNUNG}`, signal: t.signal });
  await srv.warteBis(t, async () => (await anrufzeile(srv, callId)).el_call_control_id);
  return {
    angerufener: { callId, vomElBein: false, leitung: calleeVon(callId) },
    elevenLabs: { callId, vomElBein: true, leitung: elVon(callId) },
  };
}

const istBeendet = (t, srv, callId) => srv.warteBis(t, async () => (await anrufzeile(srv, callId)).status !== "active");

test("Ende: sind beide Leitungen eines ElevenLabs-Anrufs weg, wird der naechste Anruf gewaehlt", GRENZE, async (t) => {
  const { srv, laufende: [{ callId }], weitere: [kunde] } = await mitLaufendenAnrufen(t, [2, 1, 1], { weitereKunden: 1 });
  const { angerufener, elevenLabs } = await gespraechMitSitzung(t, srv, callId);
  await leitungEndet(t, srv, angerufener);
  await istBeendet(t, srv, callId);
  await leitungEndet(t, srv, elevenLabs);
  const neu = await rufeAn(srv, kunde);
  assert.equal(neu.status, HTTP_OK);
  await wirdGewaehlt(t, srv, neu.body.callId);
});

test("Ende: ist erst die ElevenLabs-Leitung weg, wartet der naechste Anruf; ist auch der Angerufene weg, wird er gewaehlt", GRENZE, async (t) => {
  const { srv, laufende: [{ callId }], weitere: [kunde] } = await mitLaufendenAnrufen(t, [2, 1, 1], { weitereKunden: 1 });
  const { angerufener, elevenLabs } = await gespraechMitSitzung(t, srv, callId);
  await leitungEndet(t, srv, elevenLabs);
  await istBeendet(t, srv, callId);
  const wartend = await rufeAn(srv, kunde);
  await wartetUngewaehlt(srv, wartend);
  await leitungEndet(t, srv, angerufener);
  await wirdGewaehlt(t, srv, wartend.body.callId);
});

test("Ende: lehnt der Anbieter Anrufe beim Start ab, halten sie keinen Platz, und jeder weitere wird sofort gewaehlt", GRENZE, async (t) => {
  const { srv, weitere: kunden } = await mitLaufendenAnrufen(t, [], { weitereKunden: 6 });
  for (const kunde of kunden) {
    const to = neuesZiel();
    anbieter.abgelehnteZiele.add(to);
    const { body } = await rufeAn(srv, kunde, { to });
    assert.equal(body.error, "provider_rejected", JSON.stringify(body));
    assert.ok(wurdeGewaehlt(to), "der Versuch scheitert beim Anbieter, nicht an belegten Plaetzen");
  }
  const erlaubt = await rufeAn(srv, kunden[0]);
  assert.equal(erlaubt.status, HTTP_OK);
  assert.ok(wurdeGewaehlt(erlaubt.to), "nach den gescheiterten Starts ist ein Platz frei");
});

const TELNYX_KANAELE = 100;
const TELNYX_RESERVE = 10;
const EL_PLAETZE = 6;
const EL_RESERVE = 2;

const belege = (plaetze, nummern, { weg }) =>
  Promise.all(
    nummern.map((nummer) => plaetze.belegenAusgehend({ callId: `call_${weg}_${nummer}`, tenantId: "t", weg })),
  );

const spanne = (anzahl) => Array.from({ length: anzahl }, (_, index) => index);

test("Entscheidung: Telnyx-Ausgang bleibt um die Reserve unter den Kanaelen, beide Seiten der Grenze", async () => {
  const plaetze = speicher.makeLeitungsplaetze();
  const grenze = TELNYX_KANAELE - TELNYX_RESERVE;
  const bis = await belege(plaetze, spanne(grenze), { weg: "telnyx" });
  assert.deepEqual(new Set(bis.map((r) => r.entscheidung)), new Set(["frei"]));
  const darueber = await plaetze.belegenAusgehend({ callId: "call_zu_viel", tenantId: "t", weg: "telnyx" });
  assert.equal(darueber.entscheidung, "anbieter_voll");
});

test("Entscheidung: ElevenLabs-Ausgang bleibt um die Reserve unter den Plaetzen und braucht zusaetzlich einen Telnyx-Kanal", async () => {
  const plaetze = speicher.makeLeitungsplaetze();
  const grenze = EL_PLAETZE - EL_RESERVE;
  const bis = await belege(plaetze, spanne(grenze), { weg: "elevenlabs" });
  assert.deepEqual(new Set(bis.map((r) => r.entscheidung)), new Set(["frei"]));
  assert.equal((await belege(plaetze, [99], { weg: "elevenlabs" }))[0].entscheidung, "anbieter_voll");

  const telnyxVoll = speicher.makeLeitungsplaetze();
  await belege(telnyxVoll, spanne(TELNYX_KANAELE - TELNYX_RESERVE), { weg: "telnyx" });
  assert.equal((await belege(telnyxVoll, [1], { weg: "elevenlabs" }))[0].entscheidung, "anbieter_voll");
});

test("Entscheidung: ein abgelehnter Versuch belegt nichts, Freigeben macht den Platz wieder frei und ist idempotent", async () => {
  const plaetze = speicher.makeLeitungsplaetze();
  await belege(plaetze, spanne(EL_PLAETZE - EL_RESERVE), { weg: "elevenlabs" });
  await belege(plaetze, [99], { weg: "elevenlabs" });
  plaetze.freigeben("call_elevenlabs_0");
  plaetze.freigeben("call_elevenlabs_0");
  assert.equal((await belege(plaetze, [50], { weg: "elevenlabs" }))[0].entscheidung, "frei");
  assert.equal((await belege(plaetze, [51], { weg: "elevenlabs" }))[0].entscheidung, "anbieter_voll");
});

const GATEWAY_ABLEHNUNG = "Hermes is at capacity right now. No call was placed. Please try again in a few minutes.";

for (const sprache of ["de", "en", "fr"])
  test(`S6: place_call meldet ausgelastet bei Auftrag auf ${sprache} mit dem englischen Text`, async () => {
    const aufruf = captureToolHandlers({ scopedTenant: "t_lp", language: sprache, consultAllowed: true }).get("place_call");
    const stub = async () => new Response(JSON.stringify({ reason: "ausgelastet" }), { status: HTTP_UNAVAILABLE });
    const ergebnis = await withFetch(stub, () => aufruf({ to: neuesZiel(), objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, sprache), language: sprache }));
    assert.equal(ergebnis.isError, true);
    assert.equal(ergebnis.content.map((teil) => teil.text).join("\n"), GATEWAY_ABLEHNUNG, `${sprache}: der Sperrtext an die KI ist englisch`);
  });
