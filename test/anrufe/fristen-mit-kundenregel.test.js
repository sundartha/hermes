import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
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
const KUNDE_A = "t_kunde_a";
const KUNDE_B = "t_kunde_b";
const KUNDE_MIT_RESTMINUTEN = "t_kunde_mit_restminuten";
const ZUSAMMENFASSUNG = "Termin am Donnerstag vereinbart.";
const DEPLOY_TOKEN = "d".repeat(32);
const STATUS_TOKEN = "s".repeat(32);
const VOR_FUENF_TAGEN_S = 5 * 86_400;

const kunde = (id, tarif = kontingentSaat()) => ({ id, status: "active", idpSubject: `sub-${id}`, ownerName: "Jonas Beispiel", firstName: "Jonas", ...tarif });

async function starteHermes(t, { tenants = [kunde(KUNDE_A), kunde(KUNDE_B)], env = {} } = {}) {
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
    seed: seedState({ tenants }),
  });
  t.after(() => srv.stop());
  await srv.hintergrund.anhalten();
  return { srv, telnyx };
}

const ausgehend = (id, tenantId, { begonnenVor, abgehobenVor = null, dauerS = 1_800 }) => ({
  id,
  tenant_id: tenantId,
  begonnen: isoVor(begonnenVor),
  abgehoben: abgehobenVor === null ? null : isoVor(abgehobenVor),
  verbunden: abgehobenVor === null ? null : isoVor(abgehobenVor),
  dauer: dauerS,
});

const legeAusgehende = (srv, zeilen) => srv.sql(VERBUNDEN_SQL, [JSON.stringify(zeilen)]);

async function legeEingehende({ srv, telnyx }, { id, tenantId, gespraech = null }) {
  telnyx.antworte(sidVon(id), texmlStatus("in-progress"));
  const zeile = { id, tenant_id: tenantId, gespraech, begonnen: isoVor(60), abgehoben: isoVor(60), dauer: 1_800 };
  await srv.sql(EINGEHEND_SQL, [JSON.stringify([zeile])]);
}

const KLINGELT_SQL = `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at, callee_id)
  VALUES ($1, $2, 'vorspann-' || $1, 'Guten Tag', now() + interval '1 hour', $3)`;

const seitEinerMinuteFaellig = (srv, callId, art) => setzeFrist(srv.sql, { callId, art, inZeit: "-1 minute" });

async function fristenlauf(srv) {
  await srv.hintergrund.starte("fristen");
  await srv.hintergrund.abwarten();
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
    lege: ({ srv }, id, tenantId) => legeAusgehende(srv, [ausgehend(id, tenantId, { begonnenVor: 605, abgehobenVor: 601, dauerS: 600 })]),
    leitung: calleeVon,
    danach: { status: "completed", grund: "max-duration-cap", ergebnis: null, aufgelegt: true, umgeleitet: false },
  },
  {
    fall: "ist das Gespräch bei ElevenLabs fertig, steht das Ergebnis nach der fälligen Abfrage am Anruf",
    lege: async (hermes, id, tenantId) => {
      await legeEingehende(hermes, { id, tenantId, gespraech: gespraechVon(id) });
      await seitEinerMinuteFaellig(hermes.srv, id, "abfrage");
    },
    leitung: sidVon,
    danach: { status: "completed", grund: null, ergebnis: ZUSAMMENFASSUNG, aufgelegt: false, umgeleitet: false },
  },
  {
    fall: "übernimmt der Sprachagent einen eingehenden Anruf nicht rechtzeitig, leitet Hermes ihn um",
    lege: async (hermes, id, tenantId) => {
      await legeEingehende(hermes, { id, tenantId });
      await seitEinerMinuteFaellig(hermes.srv, id, "uebergabe");
    },
    leitung: sidVon,
    danach: { status: "active", grund: null, ergebnis: null, aufgelegt: false, umgeleitet: true },
  },
  {
    fall: "ist die Klingelzeit vorbei, endet der Anruf als nicht erreicht, und Hermes legt auf",
    lege: async ({ srv }, id, tenantId) => {
      await legeAusgehende(srv, [ausgehend(id, tenantId, { begonnenVor: 80 })]);
      await srv.sql(KLINGELT_SQL, [id, tenantId, calleeVon(id)]);
      await seitEinerMinuteFaellig(srv, id, "klingel");
    },
    leitung: calleeVon,
    danach: { status: "failed", grund: "no-answer", ergebnis: null, aufgelegt: true, umgeleitet: false },
  },
  {
    fall: "hebt bei einem ausgehenden Anruf nie jemand ab und ist seine Klingelfrist verloren, endet er als nicht erreicht, und Hermes legt auf",
    lege: ({ srv }, id, tenantId) => legeAusgehende(srv, [ausgehend(id, tenantId, { begonnenVor: 400 })]),
    leitung: calleeVon,
    danach: { status: "failed", grund: "no-answer", ergebnis: null, aufgelegt: true, umgeleitet: false },
  },
];

for (const { fall, lege, leitung, danach } of FAELLIGE)
  test(`Zwei Kunden zugleich: ${fall}`, GRENZE, async (t) => {
    const hermes = await starteHermes(t);
    await lege(hermes, "call_a", KUNDE_A);
    await lege(hermes, "call_b", KUNDE_B);

    await fristenlauf(hermes.srv);
    await ergebnisseNachholen(hermes.srv);

    assert.deepEqual(
      { a: await sicht(hermes, "call_a", leitung("call_a")), b: await sicht(hermes, "call_b", leitung("call_b")) },
      { a: danach, b: danach },
    );
  });

const eineMinute = { stripePlanSlug: "starter", stripeCurrentPeriodStart: Math.floor(Date.parse(isoVor(VOR_FUENF_TAGEN_S)) / 1_000) };

test("Zwei Kunden zugleich: sind ihre Minuten aufgebraucht, beendet Hermes beide Anrufe, der eines dritten Kunden mit Restminuten läuft weiter", GRENZE, async (t) => {
  const hermes = await starteHermes(t, {
    tenants: [kunde(KUNDE_A, eineMinute), kunde(KUNDE_B, eineMinute), kunde(KUNDE_MIT_RESTMINUTEN)],
    env: { MINUTEN_STARTER: "1" },
  });
  const seit150Sekunden = { begonnenVor: 155, abgehobenVor: 150 };
  await legeAusgehende(hermes.srv, [
    ausgehend("call_a", KUNDE_A, seit150Sekunden),
    ausgehend("call_b", KUNDE_B, seit150Sekunden),
    ausgehend("call_rest", KUNDE_MIT_RESTMINUTEN, seit150Sekunden),
  ]);

  await fristenlauf(hermes.srv);

  const beendet = { status: "completed", grund: "budget-exhausted", ergebnis: null, aufgelegt: true, umgeleitet: false };
  const laeuft = { status: "active", grund: null, ergebnis: null, aufgelegt: false, umgeleitet: false };
  assert.deepEqual(
    {
      a: await sicht(hermes, "call_a", calleeVon("call_a")),
      b: await sicht(hermes, "call_b", calleeVon("call_b")),
      rest: await sicht(hermes, "call_rest", calleeVon("call_rest")),
    },
    { a: beendet, b: beendet, rest: laeuft },
  );
});

const ANDERER_SERVER = "anderer-server:7d0c1c9e-3f52-4b0e-9a53-2f6f0f6f1a11";

async function gehoertAnderemLebendenServer(srv, callId) {
  await srv.sql("INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now() + interval '1 hour')", [ANDERER_SERVER]);
  await srv.sql("UPDATE call SET instanz = $1 WHERE id = $2", [ANDERER_SERVER, callId]);
}

const VOM_ANDEREN_SERVER_NICHT_BEENDET = [
  {
    fall: "einen Anruf über seiner Höchstdauer",
    tarif: kontingentSaat(),
    zeiten: { begonnenVor: 605, abgehobenVor: 601, dauerS: 600 },
    grund: "max-duration-cap",
  },
  {
    fall: "einen Anruf, dessen Kunde keine Minuten mehr hat,",
    tarif: eineMinute,
    zeiten: { begonnenVor: 155, abgehobenVor: 150 },
    grund: "budget-exhausted",
  },
];

for (const { fall, tarif, zeiten, grund } of VOM_ANDEREN_SERVER_NICHT_BEENDET)
  test(`Führt ein anderer, noch lebender Server ${fall} und beendet ihn nicht, legt dieser Server auf`, GRENZE, async (t) => {
    const hermes = await starteHermes(t, { tenants: [kunde(KUNDE_A, tarif)], env: { MINUTEN_STARTER: "1" } });
    await legeAusgehende(hermes.srv, [ausgehend("call_a", KUNDE_A, zeiten)]);
    await gehoertAnderemLebendenServer(hermes.srv, "call_a");

    await fristenlauf(hermes.srv);

    assert.deepEqual(await sicht(hermes, "call_a", calleeVon("call_a")), {
      status: "completed", grund, ergebnis: null, aufgelegt: true, umgeleitet: false,
    });
  });

const BEANSPRUCHEN_FUER_KUNDE_B_SCHEITERT_SQL = [
  `CREATE FUNCTION beanspruchen_scheitert() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'Testaufbau: Beanspruchen gestört'; END $f$`,
  `CREATE TRIGGER beanspruchen_scheitert BEFORE UPDATE OF lease_bis ON anruf_frist FOR EACH ROW
    WHEN (NEW.tenant_id = '${KUNDE_B}') EXECUTE FUNCTION beanspruchen_scheitert()`,
];
const STOERUNG_WEG_SQL = "DROP TRIGGER beanspruchen_scheitert ON anruf_frist";

test("Scheitert die Datenbank bei der fälligen Höchstdauer eines Kunden, beendet Hermes im nächsten Takt die Anrufe beider Kunden, keiner wartet auf das Ende einer Lease", GRENZE, async (t) => {
  const { srv } = await starteHermes(t);
  const ueberDerHoechstdauer = { begonnenVor: 605, abgehobenVor: 601, dauerS: 600 };
  await legeAusgehende(srv, [ausgehend("call_a", KUNDE_A, ueberDerHoechstdauer), ausgehend("call_b", KUNDE_B, ueberDerHoechstdauer)]);
  for (const anweisung of BEANSPRUCHEN_FUER_KUNDE_B_SCHEITERT_SQL) await srv.sql(anweisung);
  await fristenlauf(srv);

  await srv.sql(STOERUNG_WEG_SQL);
  await fristenlauf(srv);

  const { rows } = await srv.sql("SELECT id, status, failure_reason AS grund FROM call ORDER BY id");
  assert.deepEqual(rows, [
    { id: "call_a", status: "completed", grund: "max-duration-cap" },
    { id: "call_b", status: "completed", grund: "max-duration-cap" },
  ]);
});

async function anrufende(srv, callId) {
  const {
    rows: [{ status, ended_at: ende }],
  } = await srv.sql(ENDE_SQL, [callId]);
  return { status, ende: ende && new Date(ende).toISOString() };
}

const verbundenSeit90Sekunden = [
  ausgehend("call_a", KUNDE_A, { begonnenVor: 95, abgehobenVor: 90 }),
  ausgehend("call_b", KUNDE_B, { begonnenVor: 95, abgehobenVor: 90 }),
];

test("Meldet Telnyx auf Nachfrage zwei Leitungen von zwei Kunden als beendet, enden beide Anrufe mit der Endezeit von Telnyx", GRENZE, async (t) => {
  const { srv, telnyx } = await starteHermes(t);
  const weggebrochenUm = isoVor(30);
  telnyx.antworteSonst(beendetUm(weggebrochenUm));
  await legeAusgehende(srv, verbundenSeit90Sekunden);

  await fristenlauf(srv);

  const beendet = { status: "completed", ende: weggebrochenUm };
  assert.deepEqual({ a: await anrufende(srv, "call_a"), b: await anrufende(srv, "call_b") }, { a: beendet, b: beendet });
});

test("Lebten die Leitungen zweier Kunden bei der ersten Nachfrage und sind sie eine Minute später weg, liefen beide Anrufe weiter und enden mit dem letzten Lebenszeichen", GRENZE, async (t) => {
  const { srv, telnyx } = await starteHermes(t);
  await legeAusgehende(srv, verbundenSeit90Sekunden);
  const lebteZuletzt = isoVor(0);
  await srv.uhr.stellen(lebteZuletzt);
  await fristenlauf(srv);
  const laeuft = { status: "active", ende: null };
  assert.deepEqual({ a: await anrufende(srv, "call_a"), b: await anrufende(srv, "call_b") }, { a: laeuft, b: laeuft }, "die Leitungen leben");

  telnyx.antworteSonst(BEENDET_OHNE_ZEIT);
  await uhrVorstellen(srv, 61_000);
  await fristenlauf(srv);

  const beendet = { status: "completed", ende: lebteZuletzt };
  assert.deepEqual({ a: await anrufende(srv, "call_a"), b: await anrufende(srv, "call_b") }, { a: beendet, b: beendet });
});

const LEITUNG_BELEGT_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ('call_belegt', 'telnyx', 't_belegt', now() + interval '1 hour')`;
const LEITUNG_FREI_SQL = "DELETE FROM leitungsplatz WHERE call_id = 'call_belegt'";

test("Ist eine Leitung frei, wählt Hermes sofort", GRENZE, async (t) => {
  const { srv, telnyx } = await starteHermes(t);

  const callId = await legeAnruf(srv, "+4915112997491");

  assert.equal(telnyx.gewaehlt(calleeVon(callId)), true, "Telnyx bekommt den Wählbefehl");
});

test("Wartet ein Anruf auf eine Leitung, wählt Hermes ihn, sobald eine frei wird, statt ihn am Ende der Wartezeit abzubrechen", GRENZE, async (t) => {
  const { srv, telnyx } = await starteHermes(t, { env: { TELNYX_PLAETZE: "1", TELNYX_PLAETZE_RESERVE: "0", ANRUFSTART_WARTEFRIST_MS: "10000" } });
  await srv.sql(LEITUNG_BELEGT_SQL);
  const callId = await legeAnruf(srv, "+4915112997492");
  const leitung = calleeVon(callId);
  assert.equal(telnyx.gewaehlt(leitung), false, "Vorbedingung: die einzige Leitung ist belegt");

  await srv.sql(LEITUNG_FREI_SQL);
  await srv.warteBis(t, async () => telnyx.gewaehlt(leitung) || (await sicht({ srv, telnyx }, callId, leitung)).status !== "active", [telnyx.ereignisse]);

  const { status, grund } = await sicht({ srv, telnyx }, callId, leitung);
  assert.deepEqual({ gewaehlt: telnyx.gewaehlt(leitung), status, grund }, { gewaehlt: true, status: "active", grund: null });
});

async function betriebsauskunft(srv, pfad, token) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

test("Vor einem Deploy nennt /intern/anrufe-laufend die laufenden Anrufe aller Kunden", GRENZE, async (t) => {
  const { srv } = await starteHermes(t);
  await legeAusgehende(srv, verbundenSeit90Sekunden);

  assert.deepEqual(await betriebsauskunft(srv, "/intern/anrufe-laufend", DEPLOY_TOKEN), { laufend: 2 });
});

test("Laufen Anrufe zweier Kunden länger als 20 Minuten, zählt /intern/status beide in der Frühwarnung", GRENZE, async (t) => {
  const { srv } = await starteHermes(t);
  const seit21Minuten = { begonnenVor: 1_265, abgehobenVor: 1_260 };
  await legeAusgehende(srv, [ausgehend("call_a", KUNDE_A, seit21Minuten), ausgehend("call_b", KUNDE_B, seit21Minuten)]);

  const { anrufeUeberHoechstdauer } = await betriebsauskunft(srv, "/intern/status", STATUS_TOKEN);

  assert.equal(anrufeUeberHoechstdauer, 2);
});
