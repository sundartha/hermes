import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { starteEingangOhneAnnahme } from "../gemeinsam/better-stack-attrappe.mjs";
import { PLATFORM_ALERT_SMS_TO_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const LAUF = "outage-recovery";
const WEITERE_LAEUFE = 2;
const FENSTER_MS = 3_600_000;
const VORHIN_MS = 60_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const GEHEIMER_PFAD = "geheimer-eingang-q7x9";
const GRUND = "not-placed:invite-403";
const ZIEL = "+4915112345678";
const MARKER_EINFUEGEN_SQL = `INSERT INTO outage_alert
    (id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING code`;

const geoeffnet = [];
after(async () => {
  await Promise.all(geoeffnet.map((schliessen) => schliessen()));
});

async function starteEingang(antworten) {
  const meldungen = [];
  const ereignisse = new EventEmitter();
  const attrappe = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const { incident, text } = JSON.parse(roh);
      if (incident.id !== GRUND) return res.writeHead(HTTP_OK).end();
      meldungen.push({ id: incident.id, status: incident.status, text });
      ereignisse.emit("aenderung");
      res.writeHead(antworten[meldungen.length - 1] ?? HTTP_OK).end();
    });
  });
  geoeffnet.push(attrappe.close);
  return { url: `${attrappe.url}/${GEHEIMER_PFAD}`, host: new URL(attrappe.url).host, meldungen, ereignisse };
}

function erholterStand({ gemeldet, versucht = true }) {
  const stand = seedState();
  const vorhin = new Date(Date.now() - VORHIN_MS).toISOString();
  stand.outageAlerts = [
    {
      code: GRUND,
      firstSeenAt: vorhin,
      lastSeenAt: vorhin,
      lastAttemptAt: versucht ? vorhin : null,
      reportedAt: gemeldet ? vorhin : null,
      deliveredChannels: gemeldet ? "better-stack" : null,
      closedAt: null,
    },
  ];
  stand.calls = [
    seedCall({ id: "call_ok", status: "completed", direction: "outbound", to: ZIEL, startedAt: vorhin, endedAt: vorhin, answeredAt: vorhin, failureReason: null }),
  ];
  return stand;
}

function umgebung(adresse) {
  return {
    OUTAGE_ALERT_WINDOW_MS: String(FENSTER_MS),
    PLATFORM_ALERT_SMS_TO: PLATFORM_ALERT_SMS_TO_BEISPIEL,
    OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0",
    PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "0",
    INBOUND_OUTAGE_ALERT_WINDOW_MS: "0",
    BETTERSTACK_ALERT_URL: adresse,
  };
}

async function markerEintragen(srv, { code, firstSeenAt, lastSeenAt, lastAttemptAt, reportedAt, deliveredChannels, closedAt }) {
  const werte = [`otg_${code}`, code, firstSeenAt, lastSeenAt, lastAttemptAt, reportedAt, deliveredChannels, closedAt];
  const eingetragen = await srv.sql(MARKER_EINFUEGEN_SQL, werte);
  assert.deepEqual(eingetragen.rows, [{ code }], `der offene Marker ${code} steht vor dem ersten Lauf in der Datenbank`);
}

async function starteMitMarkern(env, { outageAlerts, ...seed }) {
  const srv = await starteHermesAufTestdatenbank({ env, seed });
  try {
    await srv.hintergrund.anhalten();
    for (const vorfall of outageAlerts) await markerEintragen(srv, vorfall);
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
  return srv;
}

async function mitServer({ adresse, gemeldet, versucht }, ablauf) {
  const srv = await starteMitMarkern(umgebung(adresse), erholterStand({ gemeldet, versucht }));
  try {
    return await ablauf(srv);
  } catch (fehler) {
    throw new Error(`${fehler.message}\n${srv.stdout}`, { cause: fehler });
  } finally {
    await srv.stop();
  }
}

const markerIn = (stand, code) => stand.outageAlerts.find((alert) => alert.code === code);
async function laufeWeitere(srv) {
  for (let nummer = 0; nummer < WEITERE_LAEUFE; nummer++) await srv.hintergrund.starte(LAUF);
}
const geschlossenIn = (stand, code = GRUND) => Boolean(markerIn(stand, code).closedAt);
const geschlossen = async (srv, code) => geschlossenIn(await srv.leseSpeicher(), code);

test("Erholung nach angenommener Meldung: genau ein resolved mit demselben incident.id, Marker geschlossen", { timeout: ZEITGRENZE_MS }, async () => {
  const eingang = await starteEingang([]);
  await mitServer({ adresse: eingang.url, gemeldet: true }, async (srv) => {
    await srv.hintergrund.starte(LAUF);
    assert.equal(await geschlossen(srv), true, "der Vorfall ist beim Ende des Laufs geschlossen");
    await laufeWeitere(srv);
    assert.equal(eingang.meldungen.length, 1);
    const [meldung] = eingang.meldungen;
    assert.equal(meldung.id, GRUND);
    assert.equal(meldung.status, "resolved");
    assert.ok(meldung.text.includes(`klasse=${GRUND}`), meldung.text);
  });
});

test("Erholung am Anrufende: ein angenommener Anruf mit demselben Grund beendet den eben gemeldeten Ausfall sofort, ohne auf den stündlichen Lauf zu warten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const eingang = await starteEingang([]);
  const stand = erholterStand({ gemeldet: true });
  const angenommen = new Date(Date.now() - VORHIN_MS).toISOString();
  stand.calls = [seedCall({ id: "call_angenommen", to: ZIEL, startedAt: angenommen, answeredAt: angenommen })];
  const srv = await starteMitMarkern(umgebung(eingang.url), stand);
  try {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=call_angenommen`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "failed", SipHangupCause: "403" }),
    });
    assert.equal(antwort.status, HTTP_OK, srv.stdout);
    await srv.warteBis(t, () => geschlossen(srv));
    assert.deepEqual(eingang.meldungen.map(({ id, status }) => [id, status]), [[GRUND, "resolved"]]);
  } finally {
    await srv.stop();
  }
});

test("Erholung ohne je versuchte Meldung: kein resolved, Marker wird sofort geschlossen", { timeout: ZEITGRENZE_MS }, async () => {
  const eingang = await starteEingang([]);
  await mitServer({ adresse: eingang.url, gemeldet: false, versucht: false }, async (srv) => {
    await srv.hintergrund.starte(LAUF);
    assert.equal(await geschlossen(srv), true, "der Vorfall ist beim Ende des Laufs geschlossen");
    await laufeWeitere(srv);
    assert.deepEqual(eingang.meldungen, []);
  });
});

test("Versuch ohne Annahme (alert in die Frist gelaufen): genau ein resolved, Marker geschlossen", { timeout: ZEITGRENZE_MS }, async () => {
  const eingang = await starteEingang([]);
  await mitServer({ adresse: eingang.url, gemeldet: false }, async (srv) => {
    await srv.hintergrund.starte(LAUF);
    assert.equal(await geschlossen(srv), true, "der Vorfall ist beim Ende des Laufs geschlossen");
    await laufeWeitere(srv);
    assert.deepEqual(eingang.meldungen.map(({ id, status }) => [id, status]), [[GRUND, "resolved"]]);
  });
});

test("abgelehntes resolved: Marker bleibt offen, der naechste Lauf wiederholt, nach 2xx kein weiteres", { timeout: ZEITGRENZE_MS }, async () => {
  const eingang = await starteEingang([HTTP_FEHLER]);
  await mitServer({ adresse: eingang.url, gemeldet: true }, async (srv) => {
    await srv.hintergrund.starte(LAUF);
    assert.equal(await geschlossen(srv), false, "nach der Ablehnung bleibt der Vorfall offen");
    await srv.hintergrund.starte(LAUF);
    assert.equal(await geschlossen(srv), true, "der Vorfall ist beim Ende des Laufs geschlossen");
    await laufeWeitere(srv);
    assert.deepEqual(eingang.meldungen.map(({ id, status }) => [id, status]), [
      [GRUND, "resolved"],
      [GRUND, "resolved"],
    ]);
  });
});

test("ohne Eingang bleibt der Marker offen, Ausgabe nennt weder Adresse noch Pfad", { timeout: ZEITGRENZE_MS }, async (t) => {
  const stillgelegt = await starteEingangOhneAnnahme();
  geoeffnet.push(stillgelegt.close);
  await mitServer({ adresse: stillgelegt.url, gemeldet: true }, async (srv) => {
    await srv.hintergrund.starte(LAUF);
    await srv.warteBis(t, () => srv.stdout.includes(`[outage] Better-Stack-Meldung ${GRUND} nicht zugestellt: `));
    assert.ok(!srv.stdout.includes(GEHEIMER_PFAD), srv.stdout);
    assert.ok(!srv.stdout.includes(stillgelegt.host), srv.stdout);
    assert.equal(await geschlossen(srv), false);
  });
});

test("ohne gesetzte Adresse endet der Lauf ohne Fehler und der Marker bleibt offen", { timeout: ZEITGRENZE_MS }, async () => {
  await mitServer({ adresse: "", gemeldet: true }, async (srv) => {
    await laufeWeitere(srv);
    assert.equal(await geschlossen(srv), false);
  });
});

const ZWEITER_GRUND = "not-placed:invite-404";

async function starteHaltendenEingang() {
  const meldungen = [];
  const ereignisse = new EventEmitter();
  let festgehalten = null;
  const attrappe = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const { incident } = JSON.parse(roh);
      meldungen.push({ id: incident.id, status: incident.status });
      if (incident.id === GRUND && festgehalten === null) {
        festgehalten = res;
        ereignisse.emit("aenderung");
        return;
      }
      ereignisse.emit("aenderung");
      res.writeHead(HTTP_OK).end();
    });
  });
  geoeffnet.push(attrappe.close);
  return {
    url: `${attrappe.url}/${GEHEIMER_PFAD}`,
    meldungen,
    ereignisse,
    festgehalten: () => festgehalten !== null,
    freigeben: () => festgehalten.writeHead(HTTP_OK).end(),
  };
}

async function starteLaufBisZurHaltung(t, srv, eingang) {
  await srv.uhr.anhalten();
  const ende = srv.hintergrund.starte(LAUF);
  await Promise.race([srv.warteBis(t, () => eingang.festgehalten(), [eingang.ereignisse]), ende]);
  return { ende };
}

test("Marker wird waehrend des Laufs von einem zweiten Lauf geschlossen: beide Laeufe enden ohne Fehler, kein weiteres resolved fuer den zweiten Marker aus dem alten Lauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const eingang = await starteHaltendenEingang();
  const stand = erholterStand({ gemeldet: true });
  stand.outageAlerts.push({ ...stand.outageAlerts[0], code: ZWEITER_GRUND });
  const srv = await starteMitMarkern(umgebung(eingang.url), stand);
  try {
    const { ende } = await starteLaufBisZurHaltung(t, srv, eingang);
    await srv.hintergrund.starte(LAUF);
    assert.equal(await geschlossen(srv, ZWEITER_GRUND), true, "der zweite Lauf schliesst den zweiten Vorfall");
    assert.equal(await geschlossen(srv), false, "der festgehaltene Vorfall ist noch offen");
    eingang.freigeben();
    await ende;
    assert.equal(await geschlossen(srv), true, "nach der Antwort ist auch der erste Vorfall geschlossen");
    await laufeWeitere(srv);
    assert.deepEqual(eingang.meldungen, [
      { id: GRUND, status: "resolved" },
      { id: ZWEITER_GRUND, status: "resolved" },
    ]);
  } finally {
    await srv.stop();
  }
});

test("langsamer Eingang haelt die Antwort fest, waehrend weitere Laeufe durchlaufen: genau ein resolved, Marker geschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const eingang = await starteHaltendenEingang();
  await mitServer({ adresse: eingang.url, gemeldet: true }, async (srv) => {
    const { ende } = await starteLaufBisZurHaltung(t, srv, eingang);
    await laufeWeitere(srv);
    assert.deepEqual(eingang.meldungen, [{ id: GRUND, status: "resolved" }], "waehrend der Zustellung geht kein zweites resolved hinaus");
    assert.equal(await geschlossen(srv), false, "ohne Antwort bleibt der Vorfall offen");
    eingang.freigeben();
    await ende;
    assert.equal(await geschlossen(srv), true, "nach der Antwort ist der Vorfall geschlossen");
    await laufeWeitere(srv);
    assert.deepEqual(eingang.meldungen, [{ id: GRUND, status: "resolved" }]);
  });
});
