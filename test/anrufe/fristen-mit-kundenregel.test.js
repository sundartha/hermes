import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { makeTelnyxSigner, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { legeAnruf } from "./el-bein-attrappe.js";
import {
  BEENDET_OHNE_ZEIT, EINGEHEND_SQL, ENDE_SQL, LEBT, VERBUNDEN_SQL,
  beendetUm, calleeVon, gespraechVon, nachfrageUmgebung, sidVon, starteTelnyxUndElevenLabs, texmlStatus,
} from "./leitung-nachfrage-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const TAKT_MS = 15_000;
const STATUS_WIRD_NEU_GELESEN_NACH_MS = 60_000;
const KUNDEN = Array.from({ length: 30 }, (_, i) => `t_kunde_${i + 1}`);
const KUNDEN_MIT_EINER_MINUTE = Array.from({ length: 3 }, (_, i) => `t_kunde_eine_minute_${i + 1}`);
const ZUSAMMENFASSUNG = "Termin am Donnerstag vereinbart.";
const DEPLOY_TOKEN = "d".repeat(32);
const STATUS_TOKEN = "s".repeat(32);
const VOR_FUENF_TAGEN_S = 5 * 86_400;

const eineMinute = { stripePlanSlug: "starter", stripeCurrentPeriodStart: Math.floor(Date.parse(isoVor(VOR_FUENF_TAGEN_S)) / 1_000) };

const kunde = (id, tarif = kontingentSaat()) => ({ id, status: "active", idpSubject: `sub-${id}`, ownerName: "Jonas Beispiel", firstName: "Jonas", ...tarif });

async function starteHermes(t, env) {
  const telnyx = await starteTelnyxUndElevenLabs({ gespraech: () => CONVERSATION_DONE_WITH_ANALYSIS });
  t.after(() => telnyx.close());
  telnyx.antworteSonst(LEBT);
  const modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
  t.after(() => modell.close());
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ...nachfrageUmgebung({ attrappe: telnyx, signer: makeTelnyxSigner(), kennung: "fristen_kundenregel", taktMs: TAKT_MS }),
      ANTHROPIC_BASE_URL: modell.url,
      HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN,
      HERMES_STATUS_TOKEN: STATUS_TOKEN,
      ...env,
    },
    seed: seedState({ tenants: [...KUNDEN.map((id) => kunde(id)), ...KUNDEN_MIT_EINER_MINUTE.map((id) => kunde(id, eineMinute))] }),
  });
  t.after(() => srv.stop());
  await srv.hintergrund.anhalten();
  return { srv, telnyx };
}

const hermes = await starteHermes(dateiKontext(), { MINUTEN_STARTER: "1" });

let anrufe = 0;
const neuerAnruf = (vorrat = KUNDEN) => ({ id: `call_${(anrufe += 1)}`, tenantId: vorrat.shift() });

const ausgehend = ({ id, tenantId }, { begonnenVor, abgehobenVor = null, dauerS = 1_800 }) => ({
  id,
  tenant_id: tenantId,
  begonnen: isoVor(begonnenVor),
  abgehoben: abgehobenVor === null ? null : isoVor(abgehobenVor),
  verbunden: abgehobenVor === null ? null : isoVor(abgehobenVor),
  dauer: dauerS,
});

const legeAusgehende = (...zeilen) => hermes.srv.sql(VERBUNDEN_SQL, [JSON.stringify(zeilen)]);

async function legeEingehende({ id, tenantId }, gespraech = null) {
  hermes.telnyx.antworte(sidVon(id), texmlStatus("in-progress"));
  const zeile = { id, tenant_id: tenantId, gespraech, begonnen: isoVor(60), abgehoben: isoVor(60), dauer: 1_800 };
  await hermes.srv.sql(EINGEHEND_SQL, [JSON.stringify([zeile])]);
}

const KLINGELT_SQL = `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at, callee_id)
  VALUES ($1, $2, 'vorspann-' || $1, 'Guten Tag', now() + interval '1 hour', $3)`;

const seitEinerMinuteFaellig = (callId, art) => setzeFrist(hermes.srv.sql, { callId, art, inZeit: "-1 minute" });

async function fristenlauf() {
  await hermes.srv.hintergrund.starte("fristen");
  await hermes.srv.hintergrund.abwarten();
}

const ergebnisseNachholen = fristenlauf;

const SICHT_SQL = "SELECT status, failure_reason AS grund, summary AS ergebnis FROM call WHERE id = $1";

async function sicht({ srv, telnyx }, callId, leitung) {
  const {
    rows: [anruf],
  } = await srv.sql(SICHT_SQL, [callId]);
  return { ...anruf, aufgelegt: telnyx.aufgelegt(leitung) > 0, umgeleitet: telnyx.umgeleitet(leitung) > 0 };
}

const FAELLIGE = [
  {
    fall: "ist die Höchstdauer erreicht, beendet Hermes den Anruf und legt die Leitung auf",
    lege: (anruf) => legeAusgehende(ausgehend(anruf, { begonnenVor: 605, abgehobenVor: 601, dauerS: 600 })),
    leitung: calleeVon,
    danach: { status: "completed", grund: "max-duration-cap", ergebnis: null, aufgelegt: true, umgeleitet: false },
  },
  {
    fall: "ist das Gespräch bei ElevenLabs fertig, steht das Ergebnis nach der fälligen Abfrage am Anruf",
    lege: async (anruf) => {
      await legeEingehende(anruf, gespraechVon(anruf.id));
      await seitEinerMinuteFaellig(anruf.id, "abfrage");
    },
    leitung: sidVon,
    danach: { status: "completed", grund: null, ergebnis: ZUSAMMENFASSUNG, aufgelegt: false, umgeleitet: false },
  },
  {
    fall: "übernimmt der Sprachagent einen eingehenden Anruf nicht rechtzeitig, leitet Hermes ihn um",
    lege: async (anruf) => {
      await legeEingehende(anruf);
      await seitEinerMinuteFaellig(anruf.id, "uebergabe");
    },
    leitung: sidVon,
    danach: { status: "active", grund: null, ergebnis: null, aufgelegt: false, umgeleitet: true },
  },
  {
    fall: "ist die Klingelzeit vorbei, endet der Anruf als nicht erreicht, und Hermes legt auf",
    lege: async (anruf) => {
      await legeAusgehende(ausgehend(anruf, { begonnenVor: 80 }));
      await hermes.srv.sql(KLINGELT_SQL, [anruf.id, anruf.tenantId, calleeVon(anruf.id)]);
      await seitEinerMinuteFaellig(anruf.id, "klingel");
    },
    leitung: calleeVon,
    danach: { status: "failed", grund: "no-answer", ergebnis: null, aufgelegt: true, umgeleitet: false },
  },
  {
    fall: "hebt bei einem ausgehenden Anruf nie jemand ab und ist seine Klingelfrist verloren, endet er als nicht erreicht, und Hermes legt auf",
    lege: (anruf) => legeAusgehende(ausgehend(anruf, { begonnenVor: 400 })),
    leitung: calleeVon,
    danach: { status: "failed", grund: "no-answer", ergebnis: null, aufgelegt: true, umgeleitet: false },
  },
];

for (const { fall, lege, leitung, danach } of FAELLIGE)
  test(`Zwei Kunden zugleich: ${fall}`, GRENZE, async () => {
    const [a, b] = [neuerAnruf(), neuerAnruf()];
    await lege(a);
    await lege(b);

    await fristenlauf();
    await ergebnisseNachholen();

    assert.deepEqual(
      { a: await sicht(hermes, a.id, leitung(a.id)), b: await sicht(hermes, b.id, leitung(b.id)) },
      { a: danach, b: danach },
    );
  });

test("Zwei Kunden zugleich: sind ihre Minuten aufgebraucht, beendet Hermes beide Anrufe, der eines dritten Kunden mit Restminuten läuft weiter", GRENZE, async () => {
  const [a, b, rest] = [neuerAnruf(KUNDEN_MIT_EINER_MINUTE), neuerAnruf(KUNDEN_MIT_EINER_MINUTE), neuerAnruf()];
  const seit150Sekunden = { begonnenVor: 155, abgehobenVor: 150 };
  await legeAusgehende(ausgehend(a, seit150Sekunden), ausgehend(b, seit150Sekunden), ausgehend(rest, seit150Sekunden));

  await fristenlauf();

  const beendet = { status: "completed", grund: "budget-exhausted", ergebnis: null, aufgelegt: true, umgeleitet: false };
  const laeuft = { status: "active", grund: null, ergebnis: null, aufgelegt: false, umgeleitet: false };
  assert.deepEqual(
    {
      a: await sicht(hermes, a.id, calleeVon(a.id)),
      b: await sicht(hermes, b.id, calleeVon(b.id)),
      rest: await sicht(hermes, rest.id, calleeVon(rest.id)),
    },
    { a: beendet, b: beendet, rest: laeuft },
  );
});

async function gehoertAnderemLebendenServer(callId) {
  const andererServer = `anderer-server:${randomUUID()}`;
  await hermes.srv.sql("INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now() + interval '1 hour')", [andererServer]);
  await hermes.srv.sql("UPDATE call SET instanz = $1 WHERE id = $2", [andererServer, callId]);
}

const VOM_ANDEREN_SERVER_NICHT_BEENDET = [
  {
    fall: "einen Anruf über seiner Höchstdauer",
    vorrat: KUNDEN,
    zeiten: { begonnenVor: 605, abgehobenVor: 601, dauerS: 600 },
    grund: "max-duration-cap",
  },
  {
    fall: "einen Anruf, dessen Kunde keine Minuten mehr hat,",
    vorrat: KUNDEN_MIT_EINER_MINUTE,
    zeiten: { begonnenVor: 155, abgehobenVor: 150 },
    grund: "budget-exhausted",
  },
];

for (const { fall, vorrat, zeiten, grund } of VOM_ANDEREN_SERVER_NICHT_BEENDET)
  test(`Führt ein anderer, noch lebender Server ${fall} und beendet ihn nicht, legt dieser Server auf`, GRENZE, async () => {
    const anruf = neuerAnruf(vorrat);
    await legeAusgehende(ausgehend(anruf, zeiten));
    await gehoertAnderemLebendenServer(anruf.id);

    await fristenlauf();

    assert.deepEqual(await sicht(hermes, anruf.id, calleeVon(anruf.id)), {
      status: "completed", grund, ergebnis: null, aufgelegt: true, umgeleitet: false,
    });
  });

test("Scheitert die Datenbank bei der fälligen Höchstdauer eines Kunden, beendet Hermes im nächsten Takt die Anrufe beider Kunden, keiner wartet auf das Ende einer Lease", GRENZE, async (t) => {
  const [a, b] = [neuerAnruf(), neuerAnruf()];
  const ueberDerHoechstdauer = { begonnenVor: 605, abgehobenVor: 601, dauerS: 600 };
  await legeAusgehende(ausgehend(a, ueberDerHoechstdauer), ausgehend(b, ueberDerHoechstdauer));
  const stoerung = await stoereDatenbank(t, hermes.srv.sql, {
    tabelle: "anruf_frist",
    bei: "UPDATE",
    wenn: `NEW.tenant_id = '${b.tenantId}' AND NEW.lease_bis IS DISTINCT FROM OLD.lease_bis`,
  });
  await fristenlauf();

  await stoerung.beheben();
  await fristenlauf();

  const beendet = { status: "completed", grund: "max-duration-cap", ergebnis: null, aufgelegt: true, umgeleitet: false };
  assert.deepEqual(
    { a: await sicht(hermes, a.id, calleeVon(a.id)), b: await sicht(hermes, b.id, calleeVon(b.id)) },
    { a: beendet, b: beendet },
  );
});

async function anrufende(callId) {
  const {
    rows: [{ status, ended_at: ende }],
  } = await hermes.srv.sql(ENDE_SQL, [callId]);
  return { status, ende: ende && new Date(ende).toISOString() };
}

async function zweiVerbundeneSeit90Sekunden() {
  const [a, b] = [neuerAnruf(), neuerAnruf()];
  const seit90Sekunden = { begonnenVor: 95, abgehobenVor: 90 };
  await legeAusgehende(ausgehend(a, seit90Sekunden), ausgehend(b, seit90Sekunden));
  return { a: a.id, b: b.id };
}

test("Meldet Telnyx auf Nachfrage zwei Leitungen von zwei Kunden als beendet, enden beide Anrufe mit der Endezeit von Telnyx", GRENZE, async () => {
  const weggebrochenUm = isoVor(30);
  const { a, b } = await zweiVerbundeneSeit90Sekunden();
  for (const id of [a, b]) hermes.telnyx.antworte(calleeVon(id), beendetUm(weggebrochenUm));

  await fristenlauf();

  const beendet = { status: "completed", ende: weggebrochenUm };
  assert.deepEqual({ a: await anrufende(a), b: await anrufende(b) }, { a: beendet, b: beendet });
});

const LEITUNG_BELEGT_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ('call_belegt', 'telnyx', 't_belegt', now() + interval '1 hour')`;
const LEITUNG_FREI_SQL = "DELETE FROM leitungsplatz WHERE call_id = 'call_belegt'";

test("Ist eine Leitung frei, wählt Hermes sofort", GRENZE, async () => {
  const callId = await legeAnruf(hermes.srv, "+4915112997491");

  assert.equal(hermes.telnyx.gewaehlt(calleeVon(callId)), true, "Telnyx bekommt den Wählbefehl");
});

test("Wartet ein Anruf auf eine Leitung, wählt Hermes ihn, sobald eine frei wird, statt ihn am Ende der Wartezeit abzubrechen", GRENZE, async (t) => {
  const { srv, telnyx } = await starteHermes(t, { TELNYX_PLAETZE: "1", TELNYX_PLAETZE_RESERVE: "0", ANRUFSTART_WARTEFRIST_MS: "10000" });
  await srv.sql(LEITUNG_BELEGT_SQL);
  const callId = await legeAnruf(srv, "+4915112997492");
  const leitung = calleeVon(callId);
  assert.equal(telnyx.gewaehlt(leitung), false, "Vorbedingung: die einzige Leitung ist belegt");

  await srv.sql(LEITUNG_FREI_SQL);
  await srv.warteBis(t, async () => telnyx.gewaehlt(leitung) || (await sicht({ srv, telnyx }, callId, leitung)).status !== "active", [telnyx.ereignisse]);

  const { status, grund } = await sicht({ srv, telnyx }, callId, leitung);
  assert.deepEqual({ gewaehlt: telnyx.gewaehlt(leitung), status, grund }, { gewaehlt: true, status: "active", grund: null });
});

async function betriebsauskunft(pfad, token) {
  const antwort = await abrufMitFrist(`${hermes.srv.localUrl}${pfad}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

test("Vor einem Deploy nennt /intern/anrufe-laufend die laufenden Anrufe aller Kunden", GRENZE, async () => {
  const vorher = await betriebsauskunft("/intern/anrufe-laufend", DEPLOY_TOKEN);
  await zweiVerbundeneSeit90Sekunden();

  assert.deepEqual(await betriebsauskunft("/intern/anrufe-laufend", DEPLOY_TOKEN), { laufend: vorher.laufend + 2 });
});

test("Laufen Anrufe zweier Kunden länger als 20 Minuten, zählt /intern/status beide in der Frühwarnung", GRENZE, async () => {
  await uhrAnhalten(hermes.srv);
  const vorher = await betriebsauskunft("/intern/status", STATUS_TOKEN);
  const seit21Minuten = { begonnenVor: 1_265, abgehobenVor: 1_260 };
  await legeAusgehende(ausgehend(neuerAnruf(), seit21Minuten), ausgehend(neuerAnruf(), seit21Minuten));

  await uhrVorstellen(hermes.srv, STATUS_WIRD_NEU_GELESEN_NACH_MS);
  const nachher = await betriebsauskunft("/intern/status", STATUS_TOKEN);

  assert.equal(nachher.anrufeUeberHoechstdauer, vorher.anrufeUeberHoechstdauer + 2);
});

test("Lebten die Leitungen zweier Kunden bei der ersten Nachfrage und sind sie eine Minute später weg, liefen beide Anrufe weiter und enden mit dem letzten Lebenszeichen", GRENZE, async () => {
  const { a, b } = await zweiVerbundeneSeit90Sekunden();
  const lebteZuletzt = isoVor(0);
  await hermes.srv.uhr.stellen(lebteZuletzt);
  await fristenlauf();
  const laeuft = { status: "active", ende: null };
  assert.deepEqual({ a: await anrufende(a), b: await anrufende(b) }, { a: laeuft, b: laeuft }, "die Leitungen leben");

  for (const id of [a, b]) hermes.telnyx.antworte(calleeVon(id), BEENDET_OHNE_ZEIT);
  await uhrVorstellen(hermes.srv, 61_000);
  await fristenlauf();

  const beendet = { status: "completed", ende: lebteZuletzt };
  assert.deepEqual({ a: await anrufende(a), b: await anrufende(b) }, { a: beendet, b: beendet });
});
