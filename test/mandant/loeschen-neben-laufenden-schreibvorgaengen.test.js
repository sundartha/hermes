import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import {
  bisAngehalten,
  datenbankAntwortetWeiter,
  halteAn,
  oeffneSpeicherMitHaltestellen,
  ohneZuWarten,
  vergissHaltestellen,
} from "../gemeinsam/speicher-mit-haltestellen.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { anruferImFenster } from "../helpers/eigene-nummer-verbinden.js";
import { makePgStore, warteBis } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 180_000 };
const FALL_GRENZE = { timeout: 40_000 };
const FRIST_FAELLIG = "2099-01-01T00:00:00.000Z";
const GESPERRT_SEIT = "2026-12-01T08:00:00.000Z";
const TABELLEN = ["call", "transcript_segment", "anruf_frist", "action_item", "notification"];

let kundenZaehler = 0;

async function neuerKunde({ sql }) {
  kundenZaehler += 1;
  const tenantId = `t_loeschen_neben_schreiben_${kundenZaehler}`;
  await sql("INSERT INTO tenant (id, status, abo_zustand, suspended_at) VALUES ($1, 'active', 'beendet', $2)", [tenantId, GESPERRT_SEIT]);
  return tenantId;
}

const anrufFelder = (tenantId) => ({ direction: "outbound", from: "+4930555000431", to: "+4915112340031", goal: "Termin", tenantId, provider: "telnyx" });

const legeAn = ({ store }, tenantId) => store.createCall(anrufFelder(tenantId)).id;

const nochKeinAnruf = async () => null;

const nurBegonnenerAnruf = async (lage, tenantId) => legeAn(lage, tenantId);

async function gespeicherterAnruf(lage, tenantId) {
  const callId = legeAn(lage, tenantId);
  await lage.store.persistCall(callId);
  return callId;
}

async function beendeterAnruf(lage, tenantId) {
  const callId = await gespeicherterAnruf(lage, tenantId);
  await lage.store.endCallRecord(callId, "completed");
  return callId;
}

async function zeilenVon({ sql }, tenantId) {
  const zeilen = {};
  for (const tabelle of TABELLEN) {
    const { rows } = await sql(`SELECT count(*)::int AS anzahl FROM ${tabelle} WHERE tenant_id = $1`, [tenantId]);
    if (rows[0].anzahl > 0) zeilen[tabelle] = rows[0].anzahl;
  }
  return zeilen;
}

const TRANSKRIPTZEILE = {
  name: "eine Transkriptzeile",
  schreibt: /INSERT INTO transcript_segment/,
  vorher: gespeicherterAnruf,
  starte: ({ store }, { callId }) => store.addTranscript(callId, "caller", "Donnerstag um zehn"),
};

const LAUFENDE = [
  TRANSKRIPTZEILE,
  {
    name: "das Anlegen eines Anrufs",
    schreibt: /^\s*INSERT INTO call\b/,
    haeltNachKunde: true,
    vorher: nurBegonnenerAnruf,
    starte: ({ store }, { callId }) => store.persistCall(callId),
  },
  {
    name: "der Start eines ausgehenden Anrufs",
    schreibt: /^\s*INSERT INTO call\b/,
    haeltNachKunde: true,
    vorher: nochKeinAnruf,
    starte: ({ store }, { tenantId }) =>
      store.beanspruecheAnruf({
        felder: anrufFelder(tenantId),
        tenantId,
        platz: { tenantId, weg: "telnyx", hoechstzahlKunde: 5 },
        wartet: false,
        pruefe: async () => null,
        messung: { stoppeSperre: () => {}, teil: (_name, lauf) => lauf() },
      }),
  },
  {
    name: "das Ende eines Anrufs",
    schreibt: /UPDATE call SET/,
    vorher: gespeicherterAnruf,
    starte: ({ store }, { callId }) => store.endCallRecord(callId, "completed"),
  },
  {
    name: "die Höchstdauer eines Anrufs",
    schreibt: /UPDATE call SET max_duration_s/,
    vorher: gespeicherterAnruf,
    starte: ({ store }, { callId, tenantId }) => store.setzeHoechstdauerFrist({ callId, tenantId, faelligAt: FRIST_FAELLIG, maxDurationS: 600 }),
  },
  { ...TRANSKRIPTZEILE, name: "eine späte Transkriptzeile eines beendeten Anrufs", vorher: beendeterAnruf },
];

const IM_POSTEINGANG = [
  { name: "einen Aktionspunkt", starte: ({ store }, callId) => store.addActionItem(callId, "Rueckruf bei Meier", "todo") },
  { name: "eine Benachrichtigung", starte: ({ store }, callId) => store.addNotification("Anruf beendet", "Text", { callId }) },
];

const LOESCHWEGE = [
  { name: "seiner Daten", loesche: ({ store }, tenantId) => store.anrufeDesKundenLoeschen(tenantId) },
  { name: "seines Kontos", loesche: ({ store }, tenantId) => store.kontoLoeschen(tenantId, GESPERRT_SEIT, store.plaetzeUndFristenLoeschen) },
];

async function haltenderSchreibvorgang(lage, { schreibt, haeltNachKunde = false, vorher, starte }) {
  const tenantId = await neuerKunde(lage);
  const haltNachKunde = haeltNachKunde ? halteAn(schreibt, { betrifft: tenantId }) : null;
  const callId = await vorher(lage, tenantId);
  const halt = haltNachKunde ?? halteAn(schreibt, { betrifft: callId });
  const vorgang = starte(lage, { callId, tenantId });
  await bisAngehalten(halt, vorgang);
  return { tenantId, halt, vorgang };
}

async function andereInstanz({ db }) {
  const verbindung = await db.verbinden();
  const client = { query: (text, werte) => verbindung.query(text, werte), exec: (text) => verbindung.query(text) };
  const store = makePgStore({ withClient: (arbeit) => arbeit(client) }, { prepareSchema: async () => {} });
  await store.init();
  return { store };
}

async function geschriebenUndNichtAbgeschlossen(lage, tenantId, starte) {
  const callId = await gespeicherterAnruf(lage, tenantId);
  const halt = halteAn(/^COMMIT$/);
  const vorgang = starte(lage, callId);
  await bisAngehalten(halt, vorgang);
  return { halt, vorgang };
}

async function fertigOderAnSperre(t, sperren, vorgang) {
  const ende = new EventEmitter();
  let fertig = false;
  const beendet = () => {
    fertig = true;
    ende.emit("aenderung");
  };
  vorgang.then(beendet, beendet);
  await warteBis(t, { quellen: [sperren, ende] }, async () => fertig || (await sperren.lesen()).sitzungen.some(({ wartet }) => wartet));
}

test("Löschen eines Kunden neben laufenden Schreibvorgängen", ZEITGRENZE, async (t) => {
  const lage = await oeffneSpeicherMitHaltestellen(t);
  if (!lage) return;
  t.beforeEach(vergissHaltestellen);
  const loeschende = await andereInstanz(lage);
  const sperren = await sperrAenderungen(t, lage.db.adresse);

  await t.test("Speichert ein Kunde gerade seine private Nummer, während sie auf einer anderen Instanz gelöscht wird, ist die Nummer danach gelöscht", FALL_GRENZE, async (unterfall) => {
    const tenantId = await neuerKunde(lage);
    await anruferImFenster(lage.store, tenantId, "+4915112349999");
    const halt = halteAn(/^COMMIT$/);
    const speichern = lage.store.handyBestaetigen(tenantId, "+4915112349999");
    await bisAngehalten(halt, speichern);
    const geloescht = loeschende.store.privateNummerLoeschen(tenantId);
    try {
      await fertigOderAnSperre(unterfall, sperren, geloescht);
    } finally {
      halt.weiter();
    }
    assert.equal(await speichern, true, "Voraussetzung: die private Nummer wurde neben dem Löschen gespeichert");
    await geloescht;
    const { rows } = await lage.sql("SELECT private_number FROM tenant WHERE id = $1", [tenantId]);
    assert.deepEqual(rows, [{ private_number: null }]);
  });

  for (const weg of LOESCHWEGE) {
    for (const fall of LAUFENDE) {
      await t.test(`Läuft beim Löschen ${weg.name} noch ${fall.name}, bleibt danach keine Zeile des Kunden zurück`, FALL_GRENZE, async () => {
        const { tenantId, halt, vorgang } = await haltenderSchreibvorgang(lage, fall);
        const geloescht = weg.loesche(lage, tenantId);
        await datenbankAntwortetWeiter(lage);
        halt.weiter();
        await Promise.allSettled([vorgang]);
        await geloescht;
        assert.deepEqual(await zeilenVon(lage, tenantId), {});
      });
    }

    await t.test(`Hängt beim Löschen ${weg.name} das Schreiben zum Anruf eines anderen Kunden, wird trotzdem gelöscht`, FALL_GRENZE, async () => {
      const tenantId = await neuerKunde(lage);
      await gespeicherterAnruf(lage, tenantId);
      const fremder = await haltenderSchreibvorgang(lage, TRANSKRIPTZEILE);
      const geloescht = weg.loesche(lage, tenantId);
      try {
        await ohneZuWarten(geloescht, "Das Löschen wartet auf den hängenden Anruf eines anderen Kunden");
        assert.deepEqual(await zeilenVon(lage, tenantId), {});
      } finally {
        fremder.halt.weiter();
        await Promise.all([fremder.vorgang, geloescht]);
      }
      assert.equal((await zeilenVon(lage, fremder.tenantId)).transcript_segment, 1, "der andere Kunde behält seinen Anruf samt der verspäteten Zeile");
    });

    for (const { name, starte } of IM_POSTEINGANG) {
      await t.test(`Schreibt eine Instanz gerade ${name} und läuft auf einer anderen das Löschen ${weg.name}, bleibt danach keine Zeile des Kunden zurück`, FALL_GRENZE, async (unterfall) => {
        const tenantId = await neuerKunde(lage);
        const { halt, vorgang } = await geschriebenUndNichtAbgeschlossen(lage, tenantId, starte);
        const geloescht = weg.loesche(loeschende, tenantId);
        try {
          await fertigOderAnSperre(unterfall, sperren, geloescht);
        } finally {
          halt.weiter();
        }
        await Promise.all([vorgang, geloescht]);
        assert.deepEqual(await zeilenVon(lage, tenantId), {});
      });
    }
  }
});
