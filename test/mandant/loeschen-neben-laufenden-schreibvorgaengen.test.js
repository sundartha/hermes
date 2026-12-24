import assert from "node:assert/strict";
import { test } from "node:test";

import {
  bisAngehalten,
  datenbankAntwortetWeiter,
  halteAn,
  oeffneSpeicherMitHaltestellen,
  ohneZuWarten,
  vergissHaltestellen,
} from "../gemeinsam/speicher-mit-haltestellen.js";

const ZEITGRENZE = { timeout: 180_000 };
const FALL_GRENZE = { timeout: 40_000 };
const FRIST_FAELLIG = "2099-01-01T00:00:00.000Z";
const GESPERRT_SEIT = "2026-12-01T08:00:00.000Z";
const TABELLEN = ["call", "transcript_segment", "anruf_frist", "action_item", "notification"];

const PRIVATE_NUMMER_SPEICHERN = /SELECT country FROM tenant WHERE id = \$1 FOR UPDATE/;

let kundenZaehler = 0;

async function neuerKunde({ sql }) {
  kundenZaehler += 1;
  const tenantId = `t_loeschen_neben_schreiben_${kundenZaehler}`;
  await sql("INSERT INTO tenant (id, status, abo_zustand, suspended_at) VALUES ($1, 'active', 'beendet', $2)", [tenantId, GESPERRT_SEIT]);
  return tenantId;
}

const legeAn = ({ store }, tenantId) =>
  store.createCall({ direction: "outbound", from: "+4930555000431", to: "+4915112340031", goal: "Termin", tenantId, provider: "telnyx" }).id;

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
    vorher: nurBegonnenerAnruf,
    starte: ({ store }, { callId }) => store.persistCall(callId),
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

const LOESCHWEGE = [
  { name: "seiner Daten", loesche: ({ store }, tenantId) => store.eraseTenantData(tenantId) },
  { name: "seines Kontos", loesche: ({ store }, tenantId) => store.kontoLoeschen(tenantId, GESPERRT_SEIT) },
];

async function haltenderSchreibvorgang(lage, { schreibt, vorher, starte }) {
  const tenantId = await neuerKunde(lage);
  const haltBeimAnlegen = vorher === nurBegonnenerAnruf ? halteAn(schreibt, { betrifft: tenantId }) : null;
  const callId = await vorher(lage, tenantId);
  const halt = haltBeimAnlegen ?? halteAn(schreibt, { betrifft: callId });
  const vorgang = starte(lage, { callId, tenantId });
  await bisAngehalten(halt, vorgang);
  return { tenantId, halt, vorgang };
}

test("Löschen eines Kunden neben laufenden Schreibvorgängen", ZEITGRENZE, async (t) => {
  const lage = await oeffneSpeicherMitHaltestellen(t);
  if (!lage) return;
  t.beforeEach(vergissHaltestellen);

  await t.test("Speichert ein Kunde gerade seine private Nummer, während er seine Daten löschen lässt, ist die Nummer danach gelöscht", FALL_GRENZE, async () => {
    const tenantId = await neuerKunde(lage);
    const halt = halteAn(PRIVATE_NUMMER_SPEICHERN, { betrifft: tenantId });
    const speichern = lage.store.setPrivateNumber(tenantId, "+4915112349999");
    await bisAngehalten(halt, speichern);
    const geloescht = lage.store.eraseTenantData(tenantId);
    await datenbankAntwortetWeiter(lage);
    halt.weiter();
    await Promise.allSettled([speichern]);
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
  }
});
