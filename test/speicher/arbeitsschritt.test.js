import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { createPortalRunner } from "../../src/kundenkonto/eingang.ts";
import { inEigenerTransaktion, makePortalStore, makePostgresAnrufstartMarker } from "../../src/store/eingang.js";
import { portalPoolOptionen } from "../../src/utils/eingang.ts";
import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { merkeTrennungen } from "../helpers/pool-getrennt.js";
import { befuellteDatenbank } from "../last/bestand-welt.js";
import { liesUeberAlleKunden, makePgStore } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const A = "kunde-a";
const B = "kunde-b";
const ANRUF_VON_A = "kunde-a-anruf-0";
const ANRUF_VON_B = "kunde-b-anruf-0";
const PRIVATE_NUMMER_VON_B = "+4915112340009";
const FRANKREICH = Object.freeze({ country: "FR", timezone: "Europe/Paris" });
const EIGENER_GRUND = "Der Testvermerk muss sofort sichtbar sein";
const SPEICHERN_SCHEITERT_SQL = `CREATE FUNCTION einstellungen_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Einstellungen nicht gespeichert'; END $$;
  CREATE TRIGGER einstellungen_gesperrt BEFORE INSERT OR UPDATE ON settings FOR EACH ROW EXECUTE FUNCTION einstellungen_gesperrt()`;
const STAND_SQL = `SELECT t.id, t.country AS land, t.private_number AS "privateNummer", s.agent_name AS agent
  FROM tenant t LEFT JOIN settings s ON s.tenant_id = t.id WHERE t.id IN ('${A}', '${B}') ORDER BY t.id`;
const SCHREIBENDE_TRANSAKTIONEN_SQL = `SELECT xmin::text AS transaktion FROM tenant WHERE id = '${A}'
  UNION SELECT xmin::text FROM settings WHERE tenant_id = '${A}'`;

const UNVERAENDERT = [
  { id: A, land: "DE", privateNummer: null, agent: null },
  { id: B, land: "DE", privateNummer: PRIVATE_NUMMER_VON_B, agent: null },
];

const mitZweiKunden = (name, pruefe) =>
  test(name, ZEITGRENZE, async (t) => {
    const db = await befuellteDatenbank(t, [
      { mandant: A, konten: [], anrufe: 1 },
      { mandant: B, konten: [], anrufe: 1 },
    ]);
    if (!db) return;
    const pool = new pg.Pool(portalPoolOptionen(db.adresse));
    const allesGetrennt = merkeTrennungen(pool);
    const verwaltung = adresseFuer(process.env[POSTGRES_VARIABLE], new URL(db.adresse).pathname.slice(1));
    try {
      await mitVerbindung(verwaltung, async (verbindung) => {
        await verbindung.query("UPDATE tenant SET private_number = $2 WHERE id = $1", [B, PRIVATE_NUMMER_VON_B]);
        const runner = await createPortalRunner({ pool });
        await pruefe({
          runner,
          store: makePgStore(runner),
          imSchrittVonA: (arbeit) => makePortalStore(runner).withTenant(A, arbeit),
          sql: async (text) => (await verbindung.query(text)).rows,
        });
      });
    } finally {
      await pool.end();
      await allesGetrennt();
    }
  });

mitZweiKunden("speichert ein Arbeitsschritt Land und Einstellungen eines Kunden, stehen beide danach in der Datenbank und stammen aus einer einzigen Transaktion", async ({ store, imSchrittVonA, sql }) => {
  await imSchrittVonA(async () => {
    await store.setTenantGeo(A, FRANKREICH);
    await store.updateSettings(A, { agentName: "Klara" });
  });

  const [kundeA] = await sql(STAND_SQL);
  assert.deepEqual(kundeA, { id: A, land: "FR", privateNummer: null, agent: "Klara" });
  assert.equal((await sql(SCHREIBENDE_TRANSAKTIONEN_SQL)).length, 1, "Zahl der Transaktionen, die geschrieben haben");
});

mitZweiKunden("scheitert im Arbeitsschritt das Speichern der Einstellungen, ist auch das vorher gespeicherte Land wieder das alte, und der Aufrufer erfaehrt den Grund", async ({ store, imSchrittVonA, sql }) => {
  await sql(SPEICHERN_SCHEITERT_SQL);

  const schritt = imSchrittVonA(async () => {
    await store.setTenantGeo(A, FRANKREICH);
    await store.updateSettings(A, { agentName: "Klara" });
  });

  await assert.rejects(schritt, { message: "Einstellungen nicht gespeichert" });
  assert.deepEqual(await sql(STAND_SQL), UNVERAENDERT);
});

const ABGEFANGENE_FEHLER = [
  {
    fehler: "einen Fehler der Datenbank",
    scheitern: ({ store }) => store.updateSettings(A, { agentName: "Klara" }),
    grund: "Einstellungen nicht gespeichert",
  },
  {
    fehler: "einen der Datenbank unbekannten Fehler",
    scheitern: ({ imSchrittVonA }) => imSchrittVonA(() => Promise.reject(new Error("Betrag nicht lesbar"))),
    grund: "Betrag nicht lesbar",
  },
];

for (const { fehler, scheitern, grund } of ABGEFANGENE_FEHLER) {
  mitZweiKunden(`faengt der Code im Arbeitsschritt ${fehler} ab und macht weiter, meldet der Schritt trotzdem genau diesen Fehler und speichert nichts`, async (welt) => {
    await welt.sql(SPEICHERN_SCHEITERT_SQL);

    const schritt = welt.imSchrittVonA(async () => {
      await welt.store.setTenantGeo(A, FRANKREICH);
      await scheitern(welt).catch(() => "abgefangen");
    });

    await assert.rejects(schritt, { message: grund });
    assert.deepEqual(await welt.sql(STAND_SQL), UNVERAENDERT);
  });
}

const FREMDE_AUFRUFE = [
  { aufruf: "Einstellungen speichern", ausfuehren: (store) => store.updateSettings(B, { agentName: "Klara" }) },
  { aufruf: "private Nummer loeschen", ausfuehren: (store) => store.privateNummerLoeschen(B) },
];

for (const { aufruf, ausfuehren } of FREMDE_AUFRUFE) {
  mitZweiKunden(`${aufruf} fuer Kunde B im Arbeitsschritt von Kunde A ist ein Fehler, und bei beiden ist nichts gespeichert, auch wenn der Code ihn abfaengt`, async ({ store, imSchrittVonA, sql }) => {
    const schritt = imSchrittVonA(async () => {
      await store.setTenantGeo(A, FRANKREICH);
      await ausfuehren(store).catch(() => "abgefangen");
    });

    await assert.rejects(schritt, { message: /anderen Kunden/ });
    assert.deepEqual(await sql(STAND_SQL), UNVERAENDERT);
  });
}

const OHNE_ANSCHLUSS = [
  {
    aufruf: "eine Funktion, die immer eine eigene Transaktion braucht,",
    ausfuehren: (runner) =>
      runner.withClient((client) =>
        inEigenerTransaktion(client, { grund: EIGENER_GRUND }, () => client.query("UPDATE tenant SET country = 'IT' WHERE id = $1", [B])),
      ),
    meldung: new RegExp(EIGENER_GRUND),
  },
  {
    aufruf: "das Lesen ueber alle Kunden",
    ausfuehren: (runner) => liesUeberAlleKunden(runner, "SELECT id FROM call"),
    meldung: /Wechselt die Datenbankrolle/,
  },
  {
    aufruf: "eine Abfrage ohne die gemeinsame Hilfe",
    ausfuehren: (runner) => makePostgresAnrufstartMarker(runner).setze({ callId: ANRUF_VON_B, tenantId: B, jetztIso: "2026-12-28T12:00:00.000Z" }),
    meldung: /imMandantenArbeit/,
  },
];

for (const { aufruf, ausfuehren, meldung } of OHNE_ANSCHLUSS) {
  mitZweiKunden(`${aufruf} ist im offenen Arbeitsschritt ein Fehler, der den Grund nennt, und gespeichert ist nichts, auch wenn der Code ihn abfaengt`, async ({ runner, store, imSchrittVonA, sql }) => {
    const schritt = imSchrittVonA(async () => {
      await store.setTenantGeo(A, FRANKREICH);
      await ausfuehren(runner).catch(() => "abgefangen");
    });

    await assert.rejects(schritt, { message: meldung });
    assert.deepEqual(await sql(STAND_SQL), UNVERAENDERT);
    assert.deepEqual(await sql("SELECT call_id FROM anrufstart_marker"), []);
  });
}

mitZweiKunden("liest ein Arbeitsschritt einen Anruf, sieht er die Aenderung, die er selbst gerade daran gemacht hat", async ({ store, imSchrittVonA }) => {
  const ziel = await imSchrittVonA(async (client) => {
    await client.query("UPDATE call SET goal = 'Tisch fuer vier' WHERE id = $1", [ANRUF_VON_A]);
    return (await store.leseCall(ANRUF_VON_A)).goal;
  });

  assert.equal(ziel, "Tisch fuer vier");
});

mitZweiKunden("speichert im Arbeitsschritt angestossene Arbeit erst nach dessen Ende, bleibt sie gespeichert, obwohl der Schritt gescheitert ist", async ({ store, imSchrittVonA, sql }) => {
  const schrittIstZuEnde = Promise.withResolvers();
  let nachzuegler;
  const schritt = imSchrittVonA(async () => {
    nachzuegler = schrittIstZuEnde.promise.then(() => store.updateSettings(A, { agentName: "Klara" }));
    throw new Error("Schritt gescheitert");
  });
  await assert.rejects(schritt, { message: "Schritt gescheitert" });

  schrittIstZuEnde.resolve();
  await nachzuegler;

  const [kundeA] = await sql(STAND_SQL);
  assert.equal(kundeA.agent, "Klara");
});

mitZweiKunden("ruft eine eigene Transaktion eine Speicherfunktion auf, bleibt deren Aenderung gespeichert, obwohl die eigene Transaktion danach scheitert", async ({ runner, store, sql }) => {
  const eigene = runner.withClient((client) =>
    inEigenerTransaktion(client, { grund: EIGENER_GRUND }, async () => {
      await store.updateSettings(A, { agentName: "Klara" });
      throw new Error("Eigene Transaktion gescheitert");
    }),
  );

  await assert.rejects(eigene, { message: "Eigene Transaktion gescheitert" });
  const [kundeA] = await sql(STAND_SQL);
  assert.equal(kundeA.agent, "Klara");
});
