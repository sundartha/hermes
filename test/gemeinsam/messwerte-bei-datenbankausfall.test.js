import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";
import pg from "pg";

import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { messwerte, startEmpfaenger } from "./otlp-empfaenger.js";

const ZEITGRENZE = { timeout: 120_000 };
const NUR_VON_HAND_MS = 3_600_000;
const EXPORT_FRIST_MS = 5_000;
const ANRUFE_HEUTE = "hermes.today.calls";
const LEITUNGEN = "hermes.lines.occupied";
const WARTESCHLANGE = "hermes.queue.length";
const VERBINDUNGEN = "hermes.db.pool.open";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "", ohneStartanruf: true });
const speicher = await import("../../src/store/eingang.js");
const { wackeligeWarteschlange } = await import("./pgboss-umgebung.js");

function stelleUhrAuf(zeitpunkt) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
}

function legeAngenommenenAnrufAn(id, minute) {
  return laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [BOOTSTRAP_TENANT_ID]);
    await transaktion.query(
      `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at)
       VALUES ($1, $2, $1, 'outbound', 'completed', $3, $3, $3)`,
      [id, BOOTSTRAP_TENANT_ID, `${minute}:00.000Z`],
    );
  });
}

function belegeTelnyxLeitung(callId) {
  return laufendesHermes().db.query(
    "INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung) VALUES ($1, 'telnyx', $2, 'infinity', 'ausgehend')",
    [callId, BOOTSTRAP_TENANT_ID],
  );
}

async function starteMessung(t, quellen) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    token: TOKEN,
    intervallMs: NUR_VON_HAND_MS,
    poolZustand: speicher.poolZustand,
    ...quellen,
  });
  t.after(async () => {
    await telemetrie.stoppe();
    await empfaenger.stop();
  });
  return async function naechsterExport() {
    const bisher = empfaenger.exporte.length;
    await telemetrie.spuele();
    assert.equal(empfaenger.exporte.length, bisher + 1, "Zahl der Exporte nach einem weiteren Senden");
    return messwerte(empfaenger.exporte.at(-1));
  };
}

function gemeldet(werte, name, ...merkmale) {
  const punkt = werte[name]?.punkte.find(({ attributes }) => attributes.map(({ value }) => value.stringValue).join() === merkmale.join());
  return punkt && Number(punkt.asDouble ?? punkt.asInt);
}

const angenommen = (werte) => gemeldet(werte, ANRUFE_HEUTE, "outbound", "angenommen");

function datenbankAusfall(t) {
  const { connect } = pg.Pool.prototype;
  const ausfall = t.mock.method(pg.Pool.prototype, "connect", connect);
  return {
    beginnt: () => ausfall.mock.mockImplementation(() => Promise.reject(new Error("Datenbank nicht erreichbar"))),
    endet: () => ausfall.mock.mockImplementation(connect),
  };
}

function haengendeDatenbankFuerMessung(t) {
  const { connect } = pg.Pool.prototype;
  const messung = new AsyncLocalStorage();
  let belegt = 0;
  t.mock.method(pg.Pool.prototype, "connect", async function verbinde() {
    const verbindung = await connect.call(this);
    const abfrageHaengt = messung.getStore();
    if (!abfrageHaengt) return verbindung;
    belegt += 1;
    return {
      query() {
        abfrageHaengt();
        return new Promise(() => {});
      },
      release(fehler) {
        belegt -= 1;
        verbindung.release(fehler);
      },
    };
  });
  return async function sendeBisZurFrist(naechsterExport) {
    const { promise: haengt, resolve } = Promise.withResolvers();
    const export_ = messung.run(resolve, naechsterExport);
    await haengt;
    steuereTestUhr({ art: "vorstellen", ms: EXPORT_FRIST_MS });
    const werte = await export_;
    assert.equal(belegt, 0, "Verbindungen, die die Messung nach dem Export noch belegt");
    return werte;
  };
}

test("Fällt die Datenbank aus, fehlen die Anrufe des Tages im Export, statt mit dem alten Wert weiterzulaufen, und nach dem Ausfall stimmen sie wieder", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-04-01T12:00:00.000Z");
  await legeAngenommenenAnrufAn("vor-dem-ausfall", "2027-04-01T09:00");
  const naechsterExport = await starteMessung(t, { tagessummen: speicher.tagessummen });
  const datenbank = datenbankAusfall(t);
  assert.equal(angenommen(await naechsterExport()), 1, "Anrufe vor dem Ausfall");

  datenbank.beginnt();
  const imAusfall = await naechsterExport();
  datenbank.endet();
  await legeAngenommenenAnrufAn("nach-dem-ausfall", "2027-04-01T10:00");
  const danach = await naechsterExport();

  assert.equal(angenommen(imAusfall), undefined, "Anrufe während des Ausfalls");
  assert.ok(imAusfall[VERBINDUNGEN], `${VERBINDUNGEN} fehlt während des Ausfalls`);
  assert.equal(angenommen(danach), 2, "Anrufe nach dem Ausfall");
});

test("Fällt die Datenbank vor Mitternacht (UTC) aus, meldet Hermes am neuen Tag nicht die Anrufe von gestern", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-04-02T23:59:00.000Z");
  await legeAngenommenenAnrufAn("von-gestern", "2027-04-02T09:00");
  const naechsterExport = await starteMessung(t, { tagessummen: speicher.tagessummen });
  const datenbank = datenbankAusfall(t);
  assert.equal(angenommen(await naechsterExport()), 1, "Anrufe um 23:59 Uhr");

  datenbank.beginnt();
  stelleUhrAuf("2027-04-03T00:01:00.000Z");

  assert.equal(angenommen(await naechsterExport()), undefined, "Anrufe um 00:01 Uhr, die Datenbank ist noch ausgefallen");
});

test("Fällt die Datenbank aus, fehlen die belegten Leitungen im Export, statt mit dem alten Wert weiterzulaufen, und nach dem Ausfall stimmen sie wieder", ZEITGRENZE, async (t) => {
  await belegeTelnyxLeitung("leitung-vor-dem-ausfall");
  const naechsterExport = await starteMessung(t, { leitungsplaetzeBelegung: speicher.leitungsplaetze.belegung });
  const datenbank = datenbankAusfall(t);
  assert.equal(gemeldet(await naechsterExport(), LEITUNGEN, "telnyx"), 1, "belegte Leitungen vor dem Ausfall");

  datenbank.beginnt();
  const imAusfall = await naechsterExport();
  datenbank.endet();
  await belegeTelnyxLeitung("leitung-nach-dem-ausfall");
  const danach = await naechsterExport();

  assert.equal(gemeldet(imAusfall, LEITUNGEN, "telnyx"), undefined, "belegte Leitungen während des Ausfalls");
  assert.ok(imAusfall[VERBINDUNGEN], `${VERBINDUNGEN} fehlt während des Ausfalls`);
  assert.equal(gemeldet(danach, LEITUNGEN, "telnyx"), 2, "belegte Leitungen nach dem Ausfall");
});

test("Fällt die Datenbank aus, fehlt die Länge der Warteschlange im Export, statt mit dem alten Wert weiterzulaufen, und nach dem Ausfall stimmt sie wieder", ZEITGRENZE, async (t) => {
  const { queue, zustand } = await wackeligeWarteschlange(t);
  const auftrag = (nummer) => ({ kind: "provision_number", payload: {}, idempotencyKey: `ausfall_${nummer}` });
  zustand.ausfall = false;
  await queue.enqueue(auftrag(1));
  const naechsterExport = await starteMessung(t, { warteschlangeZustand: queue.warteschlangeZustand });
  assert.equal(gemeldet(await naechsterExport(), WARTESCHLANGE, "provision_number"), 1, "Aufträge vor dem Ausfall");

  zustand.ausfall = true;
  const imAusfall = await naechsterExport();
  zustand.ausfall = false;
  await queue.enqueue(auftrag(2));
  const danach = await naechsterExport();

  assert.equal(gemeldet(imAusfall, WARTESCHLANGE, "provision_number"), undefined, "Aufträge während des Ausfalls");
  assert.ok(imAusfall[VERBINDUNGEN], `${VERBINDUNGEN} fehlt während des Ausfalls`);
  assert.equal(gemeldet(danach, WARTESCHLANGE, "provision_number"), 2, "Aufträge nach dem Ausfall");
});

test("Hängt die Datenbank beim Lesen der Tageszahlen, kommen die übrigen Messwerte trotzdem an, keine Verbindung bleibt belegt, und Hermes ist gesund", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-04-04T12:00:00.000Z");
  await legeAngenommenenAnrufAn("vor-dem-haengen", "2027-04-04T09:00");
  const naechsterExport = await starteMessung(t, { tagessummen: speicher.tagessummen });
  assert.equal(angenommen(await naechsterExport()), 1, "Anrufe, bevor die Datenbank hängt");
  const sendeBisZurFrist = haengendeDatenbankFuerMessung(t);

  const exporte = [await sendeBisZurFrist(naechsterExport), await sendeBisZurFrist(naechsterExport), await sendeBisZurFrist(naechsterExport)];

  assert.deepEqual(exporte.map((werte) => VERBINDUNGEN in werte), [true, true, true], `${VERBINDUNGEN} in den drei Exporten`);
  assert.deepEqual(exporte.map(angenommen), [undefined, undefined, undefined], "Anrufe in den drei Exporten");
  const { status } = await laufendesHermes().anfrage("/healthz");
  assert.equal(status, 200, "Antwort von /healthz");
});
