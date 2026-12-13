import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock, test } from "node:test";

import { makeGracefulShutdown } from "../../src/abschalten.js";
import { LEBENSZEICHEN_TAKT_MS } from "../../src/begriffe/speicher.ts";
import {
  auftrag,
  db,
  gehalteneAnweisungen,
  gehalteneFortsetzen,
  geschriebeneNummern,
  halteNaechste,
  nummer,
  speicher,
  sperren,
  statusIn,
} from "./nummern-speicher-hilfen.js";
import { pgliteAenderungen } from "../gemeinsam/pglite-instanz.js";

const { warteBis } = await import("../pg-helpers.js");

const ZEITGRENZE_MS = 120_000;
const RUNDEN_HOECHSTENS = 10_000;
const RUNDEN_BEOBACHTET = 100;
const GESAMTFRIST_MS = 10_000;
const TAKT_LOG = "[instanz] Nachschreiben offener Nummern fehlgeschlagen:";
const MANDANT_LOG = "[pg] Nummern nachschreiben fehlgeschlagen tenant=";
const NOCH_OFFEN = "[pg] gezieltes Schreiben der Nummern: noch ungeschrieben bei tenant=";
const FLUSH_FEHLER = "[shutdown] Finaler Store-Flush FEHLGESCHLAGEN - Datenverlust moeglich: ";

const runde = () => new Promise((fertig) => setImmediate(fertig));
const aenderungen = new EventEmitter();

async function bis(bedingung, beschreibung) {
  for (let versuch = 0; versuch < RUNDEN_HOECHSTENS; versuch += 1) {
    if (await bedingung()) return;
    await runde();
  }
  assert.fail(beschreibung);
}

const warte = (t, bedingung) => warteBis(t, { quellen: [aenderungen, pgliteAenderungen] }, bedingung);

const mandantZeilen = async (tenantId) =>
  (await db.query("SELECT id FROM tenant WHERE id = $1", [tenantId])).rows.length;

async function gescheiterteAenderung(tenantId, zeile) {
  const aufheben = await sperren(`gesperrt_${zeile.id}`, `NEW.id = '${zeile.id}'`);
  Object.assign(zeile, { status: "provisioning" });
  await assert.rejects(speicher.nummernSichern(tenantId), { message: `gesperrt_${zeile.id}` });
  return aufheben;
}

function protokoll(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    aenderungen.emit("aenderung");
  });
  return () => [...zeilen];
}

async function laufenderTakt(t, optionen) {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
  const takt = await speicher.starteInstanzTakt(optionen);
  t.after(async () => {
    await takt.stoppen();
    await takt.abmelden();
  });
  return takt;
}

const mitStatus = (tenantId, erwartet) => async () =>
  JSON.stringify(await statusIn(tenantId)) === JSON.stringify(erwartet);

test("K5: eine gescheiterte Aenderung wird binnen eines Lebenszeichen-Takts nachgeschrieben, auch waehrend eine Uebernahme laeuft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_takt_uebernahme";
  const [zeile] = await geschriebeneNummern(tenantId, "num_takt_a");
  let uebernahmen = 0;
  let uebernahmeBeenden = () => {};
  t.after(() => uebernahmeBeenden());
  await laufenderTakt(t, {
    nachMeldung: () => {
      uebernahmen += 1;
      aenderungen.emit("aenderung");
      return new Promise((fertig) => {
        uebernahmeBeenden = fertig;
      });
    },
  });
  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  await warte(t, () => uebernahmen === 1);

  const aufheben = await gescheiterteAenderung(tenantId, zeile);
  await aufheben();
  mock.timers.tick(LEBENSZEICHEN_TAKT_MS - 1);
  await speicher.drainFlushes();
  assert.deepEqual(await statusIn(tenantId), [["num_takt_a", "requested"]]);

  mock.timers.tick(1);
  await warte(t, mitStatus(tenantId, [["num_takt_a", "provisioning"]]));
  assert.equal(uebernahmen, 1);
  uebernahmeBeenden();
});

test("K5: nachgeschrieben werden nur Aenderungen bestehender Zeilen, weder eine neue Nummer noch ein gescheitert angelegter Mandant", async (t) => {
  const tenantId = "t_takt_nur_bestehende";
  const neuerMandant = "t_takt_neuer_mandant";
  const [zeile] = await geschriebeneNummern(tenantId, "num_takt_b");
  const zustand = speicher.load();
  zustand.tenants.push({ id: neuerMandant, status: "active" });
  zustand.numbers.push(nummer(neuerMandant, "num_takt_neu_mandant"));
  const anlageFrei = await sperren("anlage_gesperrt", `NEW.tenant_id = '${neuerMandant}'`, { ereignis: "INSERT" });
  await assert.rejects(speicher.nummernSichern(neuerMandant), { message: "anlage_gesperrt" });
  await anlageFrei();
  const aufheben = await gescheiterteAenderung(tenantId, zeile);
  await aufheben();
  zustand.numbers.push(nummer(tenantId, "num_takt_ungeschrieben"));

  const takt = await laufenderTakt(t, {});
  await takt.nachschreiben();

  assert.deepEqual(await statusIn(tenantId), [["num_takt_b", "provisioning"]]);
  assert.deepEqual(await statusIn(neuerMandant), []);
  assert.equal(await mandantZeilen(neuerMandant), 0);
  zustand.numbers = zustand.numbers.filter(({ id }) => id !== "num_takt_ungeschrieben");
});

test("K5: nach gelungenem Nachschreiben ist der Mandant erledigt, offene Aenderungen anderer Mandanten zaehlen nicht", async (t) => {
  const tenantId = "t_takt_erledigt";
  const unbeteiligt = "t_takt_unbeteiligt";
  const [zeile] = await geschriebeneNummern(tenantId, "num_takt_c");
  const [andere] = await geschriebeneNummern(unbeteiligt, "num_takt_d");
  const andererAuftrag = auftrag(unbeteiligt, "job_takt_d", "num_takt_d");
  speicher.load().provisioningJobs.push(andererAuftrag);
  await speicher.nummernSichern(unbeteiligt);
  Object.assign(andere, { status: "provisioning" });
  Object.assign(andererAuftrag, { status: "done" });
  const aufheben = await gescheiterteAenderung(tenantId, zeile);
  await aufheben();

  const takt = await laufenderTakt(t, {});
  await takt.nachschreiben();

  assert.deepEqual(await statusIn(tenantId), [["num_takt_c", "provisioning"]]);
  assert.deepEqual(await statusIn(unbeteiligt), [["num_takt_d", "requested"]]);
  assert.deepEqual(await statusIn(unbeteiligt, "provisioning_job"), [["job_takt_d", "queued"]]);

  Object.assign(zeile, { status: "active" });
  await takt.nachschreiben();
  assert.deepEqual(await statusIn(tenantId), [["num_takt_c", "provisioning"]]);
});

test("K5: Nummer und Auftrag bleiben offen, bis beide nachgeschrieben sind, jeder offene Mandant wird genannt", async (t) => {
  const tenantId = "t_takt_auftrag";
  const zweiter = "t_takt_auftrag_zwei";
  const [zeile] = await geschriebeneNummern(tenantId, "num_takt_e");
  const [andere] = await geschriebeneNummern(zweiter, "num_takt_h");
  const stand = auftrag(tenantId, "job_takt_e", "num_takt_e");
  speicher.load().provisioningJobs.push(stand);
  await speicher.nummernSichern(tenantId);
  const auftragFrei = await sperren("auftrag_gesperrt", "NEW.id = 'job_takt_e'", { tabelle: "provisioning_job" });
  Object.assign(stand, { status: "done" });
  const nummerFrei = await gescheiterteAenderung(tenantId, zeile);
  const andereFrei = await gescheiterteAenderung(zweiter, andere);
  const takt = await laufenderTakt(t, {});
  const meldungen = protokoll(t);

  await assert.rejects(takt.nachschreiben(), { message: `${NOCH_OFFEN}${tenantId},${zweiter}` });
  await andereFrei();
  await nummerFrei();
  await assert.rejects(takt.nachschreiben(), { message: `${NOCH_OFFEN}${tenantId}` });
  assert.deepEqual(await statusIn(tenantId), [["num_takt_e", "provisioning"]]);
  await auftragFrei();
  await takt.nachschreiben();

  assert.deepEqual(meldungen(), [
    `${MANDANT_LOG}${tenantId}: gesperrt_num_takt_e`,
    `${MANDANT_LOG}${zweiter}: gesperrt_num_takt_h`,
    `${MANDANT_LOG}${tenantId}: auftrag_gesperrt`,
  ]);
  assert.deepEqual(await statusIn(tenantId, "provisioning_job"), [["job_takt_e", "done"]]);
  assert.deepEqual(await statusIn(zweiter), [["num_takt_h", "provisioning"]]);
});

test("K5: ein weiter scheiterndes Nachschreiben steht im Log und der naechste Takt versucht es erneut", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_takt_bleibt";
  const [zeile] = await geschriebeneNummern(tenantId, "num_takt_f");
  const aufheben = await gescheiterteAenderung(tenantId, zeile);
  const meldungen = protokoll(t);
  await laufenderTakt(t, {});

  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  await warte(t, () => meldungen().some((text) => text.startsWith(TAKT_LOG)));
  assert.deepEqual(meldungen(), [
    `${MANDANT_LOG}${tenantId}: gesperrt_num_takt_f`,
    `${TAKT_LOG} ${NOCH_OFFEN}${tenantId}`,
  ]);

  await aufheben();
  await warte(t, async () => {
    mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
    return mitStatus(tenantId, [["num_takt_f", "provisioning"]])();
  });
});

test("K5: ein haengendes Nachschreiben wird nicht ein zweites Mal gestartet, und das Stoppen wartet darauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_takt_haengt";
  const [zeile] = await geschriebeneNummern(tenantId, "num_takt_g");
  const aufheben = await gescheiterteAenderung(tenantId, zeile);
  const meldungen = protokoll(t);
  t.after(gehalteneFortsetzen);
  const takt = await laufenderTakt(t, {});
  halteNaechste(/^UPDATE number/);

  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  await bis(() => gehalteneAnweisungen() === 1, "das Nachschreiben haengt");
  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  let gestoppt = false;
  const stopp = takt.stoppen().then(() => {
    gestoppt = true;
  });
  for (let versuch = 0; versuch < RUNDEN_BEOBACHTET; versuch += 1) await runde();
  assert.equal(gestoppt, false);

  gehalteneFortsetzen();
  await stopp;
  await speicher.drainFlushes().catch(() => {});

  assert.deepEqual(
    meldungen().filter((text) => text.startsWith(TAKT_LOG)),
    [`${TAKT_LOG} ${NOCH_OFFEN}${tenantId}`],
  );
  await aufheben();
  await takt.nachschreiben();
});

async function abschalten(speicherStand, takt) {
  const beendet = [];
  const fehler = [];
  const stoppen = makeGracefulShutdown({
    httpServer: { close: (fertig) => fertig(), closeIdleConnections: () => {} },
    store: speicherStand,
    config: { server: { shutdownDrainTimeoutMs: GESAMTFRIST_MS } },
    instanzTakt: takt,
    exit: (code) => beendet.push(code),
    log: () => {},
    logError: (zeile) => fehler.push(zeile),
  });
  await stoppen("SIGTERM");
  return { beendet, fehler };
}

const lebenszeichen = async () => (await db.query("SELECT kennung FROM instanz_lebenszeichen")).rows.length;

const geflusht = { save: async () => {}, drainFlushes: async () => {} };

test("K6: beim Abschalten wird die offene Aenderung vor dem Ende nachgeschrieben, auch wenn der finale Flush scheitert, der Prozess endet mit Exit 1", async (t) => {
  const tenantId = "t_ende_flush";
  const [zeile] = await geschriebeneNummern(tenantId, "num_ende_a");
  const aufheben = await gescheiterteAenderung(tenantId, zeile);
  await aufheben();
  const takt = await speicher.starteInstanzTakt();
  t.after(() => takt.abmelden());
  const fremd = auftrag(tenantId, "job_ende_fremd", "num_gibt_es_nicht");
  speicher.load().provisioningJobs.push(fremd);
  protokoll(t);

  const { beendet, fehler } = await abschalten(speicher, takt);
  speicher.load().provisioningJobs.splice(speicher.load().provisioningJobs.indexOf(fremd), 1);

  assert.deepEqual(await statusIn(tenantId), [["num_ende_a", "provisioning"]]);
  assert.deepEqual(beendet, [1]);
  assert.equal(fehler.length, 1);
  assert.ok(fehler[0].startsWith(FLUSH_FEHLER), fehler[0]);
  assert.match(fehler[0], /provisioning_job/);
});

test("K6: bleibt nach dem Nachschreiben etwas offen, endet der Prozess mit Exit 1 und meldet sich nicht ab", async (t) => {
  const tenantId = "t_ende_offen";
  const [zeile] = await geschriebeneNummern(tenantId, "num_ende_b");
  const aufheben = await gescheiterteAenderung(tenantId, zeile);
  const takt = await speicher.starteInstanzTakt();
  t.after(() => takt.abmelden());
  protokoll(t);

  const offen = await abschalten(geflusht, takt);

  assert.deepEqual(offen.beendet, [1]);
  assert.deepEqual(offen.fehler, [`${FLUSH_FEHLER}${NOCH_OFFEN}${tenantId}`]);
  assert.equal(await lebenszeichen(), 1);

  const beideScheitern = await abschalten(
    {
      ...geflusht,
      drainFlushes: async () => {
        throw new Error("Flush weg");
      },
    },
    takt,
  );
  assert.deepEqual(beideScheitern.fehler, [`${FLUSH_FEHLER}Flush weg`]);

  await aufheben();
  const erledigt = await abschalten(geflusht, takt);
  assert.deepEqual(erledigt.beendet, [0]);
  assert.deepEqual(await statusIn(tenantId), [["num_ende_b", "provisioning"]]);
  assert.equal(await lebenszeichen(), 0);
});

test("K6: ein Takt ohne Nachschreiben-Funktion verhindert das saubere Ende nicht", async () => {
  const takt = { stoppen: async () => {}, abmelden: async () => {} };

  const ergebnis = await abschalten(geflusht, takt);

  assert.deepEqual(ergebnis.beendet, [0]);
  assert.deepEqual(ergebnis.fehler, []);
});
