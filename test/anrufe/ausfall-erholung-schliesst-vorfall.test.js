import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { PLATFORM_ALERT_SMS_TO_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const GRENZE = { timeout: 120_000 };
const LAUF = "outage-recovery";
const WEITERE_LAEUFE = 2;
const FENSTER_MS = 3_600_000;
const VORHIN_MS = 60_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const ZIEL = "+4915112345678";
const MARKER_EINFUEGEN_SQL = `INSERT INTO outage_alert
    (id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at)
  VALUES ($1, $2, $3, $3, $4, $5, $6, NULL)`;
const GESCHLOSSEN_SQL = "SELECT closed_at IS NOT NULL AS geschlossen FROM outage_alert WHERE code = $1";

const vorhin = new Date(Date.now() - VORHIN_MS).toISOString();

const eingang = { meldungen: [], ablehnen: new Set(), festhalten: new Set(), gehalten: new Map(), ereignisse: new EventEmitter() };

function beantworte(antwort, { incident, text }) {
  const { id, status } = incident;
  eingang.meldungen.push({ id, status, text });
  if (eingang.festhalten.delete(id)) eingang.gehalten.set(id, () => antwort.writeHead(HTTP_OK).end());
  else antwort.writeHead(eingang.ablehnen.delete(id) ? HTTP_FEHLER : HTTP_OK).end();
  eingang.ereignisse.emit("aenderung");
}

const gemeldet = (code) => eingang.meldungen.filter(({ id }) => id === code).map(({ status }) => status);

const seed = () =>
  seedState({
    calls: [
      seedCall({ id: "call_ok", status: "completed", direction: "outbound", to: ZIEL, startedAt: vorhin, endedAt: vorhin, answeredAt: vorhin, failureReason: null }),
      seedCall({ id: "call_angenommen", to: ZIEL, startedAt: vorhin, answeredAt: vorhin }),
    ],
  });

async function starteHermes(adresse) {
  const srv = await starteHermesAufTestdatenbank({
    env: {
      OUTAGE_ALERT_WINDOW_MS: String(FENSTER_MS),
      PLATFORM_ALERT_SMS_TO: PLATFORM_ALERT_SMS_TO_BEISPIEL,
      OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0",
      PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "0",
      INBOUND_OUTAGE_ALERT_WINDOW_MS: "0",
      BETTERSTACK_ALERT_URL: adresse,
    },
    seed: seed(),
  });
  await srv.hintergrund.anhalten();
  return srv;
}

let attrappe;
let srv;

before(async () => {
  attrappe = await starteAttrappe((anfrage, antwort) => {
    let roh = "";
    anfrage.on("data", (teil) => (roh += teil));
    anfrage.on("end", () => beantworte(antwort, JSON.parse(roh)));
  });
  srv = await starteHermes(`${attrappe.url}/geheimer-eingang-q7x9`);
}, GRENZE);

after(async () => {
  await srv?.stop();
  await attrappe?.close();
});

const VERSUCHT_UND_ANGENOMMEN = Object.freeze({ versuchtUm: vorhin, gemeldetUm: vorhin });
const VERSUCHT_OHNE_ANNAHME = Object.freeze({ versuchtUm: vorhin, gemeldetUm: null });
const NIE_VERSUCHT = Object.freeze({ versuchtUm: null, gemeldetUm: null });

const offenerVorfall = (hermes, code, { versuchtUm, gemeldetUm }) =>
  hermes.sql(MARKER_EINFUEGEN_SQL, [`otg_${code}`, code, vorhin, versuchtUm, gemeldetUm, gemeldetUm && "better-stack"]);

async function istGeschlossen(hermes, code) {
  const { rows: [{ geschlossen }] } = await hermes.sql(GESCHLOSSEN_SQL, [code]);
  return geschlossen;
}

async function weitereLaeufe(hermes) {
  for (let nummer = 0; nummer < WEITERE_LAEUFE; nummer += 1) await hermes.hintergrund.starte(LAUF);
}

for (const { fall, code, vorgeschichte, meldungen } of [
  { fall: "war der Ausfall gemeldet, bekommt der Betreiber genau eine Entwarnung zum selben Vorfall", code: "not-placed:invite-403", vorgeschichte: VERSUCHT_UND_ANGENOMMEN, meldungen: ["resolved"] },
  { fall: "wurde die Meldung versucht, aber nie bestätigt, bekommt der Betreiber genau eine Entwarnung", code: "not-placed:invite-404", vorgeschichte: VERSUCHT_OHNE_ANNAHME, meldungen: ["resolved"] },
  { fall: "wurde der Ausfall nie gemeldet, bekommt der Betreiber keine Entwarnung", code: "not-placed:invite-405", vorgeschichte: NIE_VERSUCHT, meldungen: [] },
])
  test(`Gelingen Anrufe wieder, ist der Vorfall geschlossen: ${fall}`, GRENZE, async () => {
    await offenerVorfall(srv, code, vorgeschichte);
    await srv.hintergrund.starte(LAUF);
    assert.equal(await istGeschlossen(srv, code), true, "der Vorfall ist beim Ende des Laufs geschlossen");
    await weitereLaeufe(srv);
    assert.deepEqual(gemeldet(code), meldungen);
  });

test("Nimmt der Alarmdienst die Entwarnung nicht an, bleibt der Vorfall offen, der nächste Lauf wiederholt sie, und nach der Annahme kommt keine weitere", GRENZE, async () => {
  const code = "not-placed:invite-406";
  eingang.ablehnen.add(code);
  await offenerVorfall(srv, code, VERSUCHT_UND_ANGENOMMEN);
  await srv.hintergrund.starte(LAUF);
  assert.equal(await istGeschlossen(srv, code), false, "nach der Ablehnung bleibt der Vorfall offen");
  await srv.hintergrund.starte(LAUF);
  assert.equal(await istGeschlossen(srv, code), true, "nach der Annahme ist der Vorfall geschlossen");
  await weitereLaeufe(srv);
  assert.deepEqual(gemeldet(code), ["resolved", "resolved"]);
});

test("Endet ein angenommener Anruf mit dem Grund des gemeldeten Ausfalls, kommt die Entwarnung sofort, ohne auf den stündlichen Lauf zu warten", GRENZE, async (t) => {
  const code = "not-placed:invite-407";
  await offenerVorfall(srv, code, VERSUCHT_UND_ANGENOMMEN);
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=call_angenommen`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "failed", SipHangupCause: "407" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  await srv.warteBis(t, () => istGeschlossen(srv, code));
  assert.deepEqual(gemeldet(code), ["resolved"]);
  assert.match(eingang.meldungen.find(({ id }) => id === code).text, /klasse=not-placed:invite-407 /, "der Text der Entwarnung nennt den Grund");
});

test("Schließt ein zweiter Lauf einen Vorfall, während der erste noch auf den Alarmdienst wartet, bekommt der Betreiber zu jedem Vorfall nur eine Entwarnung", GRENZE, async (t) => {
  const [erster, zweiter] = ["not-placed:invite-408", "not-placed:invite-409"];
  eingang.festhalten.add(erster);
  for (const code of [erster, zweiter]) await offenerVorfall(srv, code, VERSUCHT_UND_ANGENOMMEN);
  await srv.uhr.anhalten();
  const ersterLauf = srv.hintergrund.starte(LAUF);
  await Promise.race([srv.warteBis(t, () => eingang.gehalten.has(erster), [eingang.ereignisse]), ersterLauf]);

  await srv.hintergrund.starte(LAUF);
  assert.equal(await istGeschlossen(srv, zweiter), true, "der zweite Lauf schließt den zweiten Vorfall");
  assert.equal(await istGeschlossen(srv, erster), false, "ohne Antwort des Alarmdienstes bleibt der erste Vorfall offen");

  eingang.gehalten.get(erster)();
  await ersterLauf;
  assert.equal(await istGeschlossen(srv, erster), true, "nach der Antwort ist auch der erste Vorfall geschlossen");
  await weitereLaeufe(srv);
  assert.deepEqual([gemeldet(erster), gemeldet(zweiter)], [["resolved"], ["resolved"]]);
});

test("Ist keine Adresse des Alarmdienstes gesetzt, endet der Lauf ohne Fehler, und der Vorfall bleibt offen", GRENZE, async () => {
  const code = "not-placed:invite-403";
  const ohneAdresse = await starteHermes("");
  try {
    await offenerVorfall(ohneAdresse, code, VERSUCHT_UND_ANGENOMMEN);
    await weitereLaeufe(ohneAdresse);
    assert.equal(await istGeschlossen(ohneAdresse, code), false);
  } finally {
    await ohneAdresse.stop();
  }
});
