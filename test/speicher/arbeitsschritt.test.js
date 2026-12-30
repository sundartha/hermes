import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { createPortalRunner } from "../../src/kundenkonto/eingang.ts";
import { imMandantenArbeit, inEigenerTransaktion, makePortalStore, makePostgresAnrufstartMarker } from "../../src/store/eingang.js";
import { portalPoolOptionen } from "../../src/utils/eingang.ts";
import { abfragenWaehrend, zaehlend } from "../gemeinsam/abfragen-zaehlen.js";
import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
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
    const datenbank = new URL(db.adresse).pathname.slice(1);
    const verwaltung = adresseFuer(process.env[POSTGRES_VARIABLE], datenbank);
    try {
      await mitVerbindung(verwaltung, async (verbindung) => {
        await verbindung.query(`ALTER ROLE ${db.rolle} IN DATABASE ${datenbank} SET statement_timeout = '30s'`);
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
  mitZweiKunden(`${aufruf} fuer Kunde B als erste Speicherfunktion im Arbeitsschritt von Kunde A ist ein Fehler, und bei beiden ist nichts gespeichert, auch wenn der Code ihn abfaengt`, async ({ store, imSchrittVonA, sql }) => {
    const schritt = imSchrittVonA(async (client) => {
      await client.query("UPDATE tenant SET country = 'FR' WHERE id = $1", [A]);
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
  {
    aufruf: "eine direkte Abfrage auf einer Verbindung, deren Aufruf der gemeinsamen Hilfe schon zu Ende ist,",
    ausfuehren: (runner) =>
      runner.withClient(async (client) => {
        await imMandantenArbeit(client, { tenantId: A }, () => client.query("SELECT 1"));
        await client.query("UPDATE tenant SET country = 'IT' WHERE id = $1", [A]);
      }),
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
    return (await store.leseCall(ANRUF_VON_A, { mandant: A })).goal;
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

mitZweiKunden("speichert Code ueber eine Verbindung, die er aus einem beendeten Arbeitsschritt behalten hat, erfaehrt er, dass der Schritt beendet ist, und gespeichert ist nichts", async ({ runner, imSchrittVonA, sql }) => {
  let behalten;
  await imSchrittVonA(() =>
    runner.withClient(async (client) => {
      behalten = client;
    }),
  );

  const spaeter = async () => imMandantenArbeit(behalten, { tenantId: A }, () => behalten.query("UPDATE tenant SET country = 'IT' WHERE id = $1", [A]));

  await assert.rejects(spaeter, { message: "Der Arbeitsschritt dieser Verbindung ist schon beendet" });
  assert.deepEqual(await sql(STAND_SQL), UNVERAENDERT);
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

const ZEHN_ANRUFE_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, max_duration_s, provider)
  SELECT 'gleichzeitig-' || nummer, tenant_id, 'gleichzeitig-' || nummer, direction, status, from_e164, to_e164, 'Bestand', started_at, max_duration_s, provider
  FROM call, generate_series(1, 10) AS nummer WHERE id = '${ANRUF_VON_A}'`;
const GESPEICHERTES_SQL = `SELECT count(*) FILTER (WHERE art = 'ziel')::int AS ziele, count(*) FILTER (WHERE art = 'land')::int AS laender,
  count(DISTINCT transaktion)::int AS transaktionen FROM (
    SELECT 'ziel' AS art, xmin::text AS transaktion FROM call WHERE goal = 'Tisch fuer vier'
    UNION ALL SELECT 'land', xmin::text FROM tenant WHERE id = '${A}' AND country = 'FR') AS gespeichert`;
const landAufFrankreich = (client) => client.query("UPDATE tenant SET country = 'FR' WHERE id = $1", [A]);
const zielSpeichern = (client, anruf) => client.query("UPDATE call SET goal = 'Tisch fuer vier' WHERE id = $1", [anruf]);

mitZweiKunden("laufen in einem Arbeitsschritt zehn Speicherfunktionen gleichzeitig und ruft eine davon selbst eine weitere auf, werden alle fertig und speichern in einer einzigen Transaktion", async ({ store, imSchrittVonA, sql }) => {
  await sql(ZEHN_ANRUFE_SQL);
  const speichern = (nummer) => imSchrittVonA((client) => zielSpeichern(client, `gleichzeitig-${nummer}`));
  const speichernMitWeiterer = () =>
    imSchrittVonA(async (client) => {
      await zielSpeichern(client, "gleichzeitig-1");
      await speichern(2);
    });

  const landSpeichern = () => store.setTenantGeo(A, FRANKREICH);
  await imSchrittVonA(() => Promise.all([speichernMitWeiterer(), landSpeichern(), ...[3, 4, 5, 6, 7, 8, 9, 10].map(speichern)]));

  const [ergebnis] = await sql(GESPEICHERTES_SQL);
  assert.deepEqual(ergebnis, { ziele: 10, laender: 1, transaktionen: 1 });
});

const ZWEITE_HAELFTEN = [
  { weg: "einer eigenen Abfrage", speichern: ({ client }) => landAufFrankreich(client) },
  { weg: "einer weiteren Speicherfunktion", speichern: ({ store }) => store.setTenantGeo(A, FRANKREICH) },
];

function zweiteiligeFunktion({ store, imSchrittVonA }, zweiteHaelfte) {
  const ersteHaelfte = Promise.withResolvers();
  const weiter = Promise.withResolvers();
  const fertig = imSchrittVonA(async (client) => {
    await zielSpeichern(client, ANRUF_VON_A);
    ersteHaelfte.resolve();
    await weiter.promise;
    await zweiteHaelfte({ client, store });
  });
  const ausgang = fertig.then(
    () => "gespeichert",
    (fehler) => fehler.message,
  );
  return { ausgang, ersteHaelfte: ersteHaelfte.promise, weiterNachEndeDesRueckrufs: () => setImmediate(weiter.resolve) };
}

const ZIEL_UND_LAND_SQL = `SELECT c.goal AS ziel, t.country AS land, c.xmin = t.xmin AS "eineTransaktion"
  FROM call c JOIN tenant t ON t.id = c.tenant_id WHERE c.id = '${ANRUF_VON_A}'`;

for (const { weg, speichern } of ZWEITE_HAELFTEN) {
  mitZweiKunden(`wartet der Code im Arbeitsschritt nicht auf eine Speicherfunktion, die ihre zweite Haelfte mit ${weg} speichert, wird sie trotzdem ganz und in derselben Transaktion gespeichert`, async (welt) => {
    let funktion;
    await welt.imSchrittVonA(async () => {
      funktion = zweiteiligeFunktion(welt, speichern);
      await funktion.ersteHaelfte;
      funktion.weiterNachEndeDesRueckrufs();
    });

    assert.equal(await funktion.ausgang, "gespeichert");
    assert.deepEqual(await welt.sql(ZIEL_UND_LAND_SQL), [{ ziel: "Tisch fuer vier", land: "FR", eineTransaktion: true }]);
  });
}

mitZweiKunden("speichern zwei Funktionen gleichzeitig ueber dieselbe Datenbankverbindung, ist danach beides gespeichert und stammt aus einer einzigen Transaktion", async ({ runner, sql }) => {
  const ersteLaeuft = Promise.withResolvers();
  const weiter = Promise.withResolvers();

  await runner.withClient(async (client) => {
    const erste = imMandantenArbeit(client, { tenantId: A }, async () => {
      ersteLaeuft.resolve();
      await weiter.promise;
      await zielSpeichern(client, ANRUF_VON_A);
    });
    await ersteLaeuft.promise;
    const zweite = imMandantenArbeit(client, { tenantId: A }, () => landAufFrankreich(client));
    setImmediate(weiter.resolve);
    await Promise.all([erste, zweite]);
  });

  assert.deepEqual(await sql(ZIEL_UND_LAND_SQL), [{ ziel: "Tisch fuer vier", land: "FR", eineTransaktion: true }]);
});

mitZweiKunden("scheitert eine Speicherfunktion, auf die der Code im Arbeitsschritt nicht wartet, meldet der Schritt ihren Fehler und speichert nichts", async (welt) => {
  const schritt = welt.imSchrittVonA(async () => {
    const funktion = zweiteiligeFunktion(welt, () => Promise.reject(new Error("Betrag nicht lesbar")));
    await funktion.ersteHaelfte;
    funktion.weiterNachEndeDesRueckrufs();
  });

  await assert.rejects(schritt, { message: "Betrag nicht lesbar" });
  assert.equal((await welt.sql(ZIEL_UND_LAND_SQL))[0].ziel, "Bestand");
});

mitZweiKunden("scheitert ein Arbeitsschritt, waehrend eine Speicherfunktion darin noch laeuft, ist auch von ihr nichts gespeichert", async (welt) => {
  let funktion;
  const schritt = welt.imSchrittVonA(async () => {
    funktion = zweiteiligeFunktion(welt, ({ store }) => store.setTenantGeo(A, FRANKREICH));
    await funktion.ersteHaelfte;
    funktion.weiterNachEndeDesRueckrufs();
    throw new Error("Schritt gescheitert");
  });

  await assert.rejects(schritt, { message: "Schritt gescheitert" });
  await funktion.ausgang;
  const [{ ziel, land }] = await welt.sql(ZIEL_UND_LAND_SQL);
  assert.deepEqual({ ziel, land }, { ziel: "Bestand", land: "DE" });
});

mitZweiKunden("scheitert im Arbeitsschritt eine von zwei gleichzeitigen Speicherfunktionen, bekommt auch der Aufrufer der anderen einen Fehler, und gespeichert ist nichts", async ({ store, imSchrittVonA, sql }) => {
  const ersteLaeuft = Promise.withResolvers();
  const scheitern = Promise.withResolvers();
  let ausgaenge;
  const schritt = imSchrittVonA(async () => {
    const erste = imSchrittVonA(async () => {
      ersteLaeuft.resolve();
      await scheitern.promise;
      throw new Error("Betrag nicht lesbar");
    });
    await ersteLaeuft.promise;
    const zweite = store.updateSettings(A, { agentName: "Klara" });
    setImmediate(scheitern.resolve);
    ausgaenge = await Promise.allSettled([erste, zweite]);
  });

  await assert.rejects(schritt, { message: "Betrag nicht lesbar" });
  assert.deepEqual(
    ausgaenge.map(({ status }) => status),
    ["rejected", "rejected"],
  );
  assert.deepEqual(await sql(STAND_SQL), UNVERAENDERT);
});

const fristenSetzen = (client, { anweisung, sperre }) =>
  client.query("SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)", [anweisung, sperre]);
const fristenLesen = async (client) =>
  (await client.query("SELECT current_setting('statement_timeout') AS anweisung, current_setting('lock_timeout') AS sperre")).rows[0];
const FRISTEN_BEIM_SCHREIBEN_SQL = `CREATE TABLE schreibprobe (tabelle text, anweisung text, sperre text);
  CREATE FUNCTION schreiben_beobachten() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
  INSERT INTO schreibprobe VALUES (TG_TABLE_NAME, current_setting('statement_timeout'), current_setting('lock_timeout'));
  RETURN NEW; END $$;
  CREATE TRIGGER schreiben_beobachten BEFORE INSERT ON usage FOR EACH ROW EXECUTE FUNCTION schreiben_beobachten();
  CREATE TRIGGER schreiben_beobachten BEFORE UPDATE ON tenant FOR EACH ROW EXECUTE FUNCTION schreiben_beobachten()`;
const BEOBACHTET_SQL = "SELECT tabelle, anweisung, sperre FROM schreibprobe ORDER BY tabelle DESC";
const gebuehrMitFuenfSekunden = (store) => store.addResearchFeeCostCents(A, 7);

const FUNKTIONEN_MIT_ENGERER_FRIST = [
  { funktion: "dem Lesen des Verbrauchs", ausfuehren: (store) => store.usageOf(A) },
  { funktion: "dem Lesen eines Anrufs", ausfuehren: (store) => store.leseCall(ANRUF_VON_A, { mandant: A }) },
];

for (const { funktion, ausfuehren } of FUNKTIONEN_MIT_ENGERER_FRIST) {
  mitZweiKunden(`nach ${funktion} mit engerer Zeitgrenze gelten im Arbeitsschritt wieder die Zeitgrenzen von vorher`, async ({ store, imSchrittVonA }) => {
    const danach = await imSchrittVonA(async (client) => {
      await fristenSetzen(client, { anweisung: "2min", sperre: "7s" });
      await ausfuehren(store);
      return fristenLesen(client);
    });

    assert.deepEqual(danach, { anweisung: "2min", sperre: "7s" });
  });
}

const FRIST_BEIM_LESEN_MELDEN_SQL = `CREATE FUNCTION frist_melden() RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Frist % %', current_setting('statement_timeout'), current_setting('lock_timeout'); END $$;
  CREATE POLICY frist_melden ON call AS RESTRICTIVE FOR SELECT USING (frist_melden())`;

mitZweiKunden("liest ein Arbeitsschritt einen Anruf, hat die Datenbank dafuer 800 ms je Anweisung und je Sperre, vier Fuenftel der Zugriffsfrist von 1000 ms", async ({ store, imSchrittVonA, sql }) => {
  await sql(FRIST_BEIM_LESEN_MELDEN_SQL);

  const schritt = imSchrittVonA(() => store.leseCall(ANRUF_VON_A, { mandant: A }));

  await assert.rejects(schritt, { message: "Frist 800ms 800ms" });
});

const GRENZEN_BEIM_BUCHEN = [
  {
    wirkung: "verkuerzt im Arbeitsschritt eine laengere Grenze je Anweisung und laesst eine kuerzere fuer Sperren stehen",
    vorher: { anweisung: "2min", sperre: "2s" },
    beimBuchen: { anweisung: "5s", sperre: "2s" },
  },
  {
    wirkung: "verkuerzt im Arbeitsschritt eine laengere Grenze fuer Sperren und laesst eine kuerzere je Anweisung stehen",
    vorher: { anweisung: "2s", sperre: "2min" },
    beimBuchen: { anweisung: "2s", sperre: "5s" },
  },
];

for (const { wirkung, vorher, beimBuchen } of GRENZEN_BEIM_BUCHEN) {
  mitZweiKunden(`das Buchen einer Gebuehr mit 5 Sekunden Zeitgrenze ${wirkung}`, async ({ store, imSchrittVonA, sql }) => {
    await sql(FRISTEN_BEIM_SCHREIBEN_SQL);

    await imSchrittVonA(async (client) => {
      await fristenSetzen(client, vorher);
      await gebuehrMitFuenfSekunden(store);
    });

    assert.deepEqual(await sql(BEOBACHTET_SQL), [{ tabelle: "usage", ...beimBuchen }]);
  });
}

mitZweiKunden("laeuft im Arbeitsschritt das Buchen einer Gebuehr mit 5 Sekunden Zeitgrenze gleichzeitig mit dem Speichern des Landes, gilt die Grenze nur fuer die Gebuehr", async ({ store, imSchrittVonA, sql }) => {
  await sql(FRISTEN_BEIM_SCHREIBEN_SQL);

  await imSchrittVonA(async (client) => {
    await fristenSetzen(client, { anweisung: "20s", sperre: "7s" });
    await Promise.all([gebuehrMitFuenfSekunden(store), store.setTenantGeo(A, FRANKREICH)]);
  });

  assert.deepEqual(await sql(BEOBACHTET_SQL), [
    { tabelle: "usage", anweisung: "5s", sperre: "5s" },
    { tabelle: "tenant", anweisung: "20s", sperre: "7s" },
  ]);
});

async function landSpeichernNebenFunktionMitFuenfSekunden(runner, client) {
  const engereLaeuft = Promise.withResolvers();
  const weiter = Promise.withResolvers();
  const engere = runner.withClient((eigener) =>
    imMandantenArbeit(eigener, { tenantId: A, fristMs: 5000 }, () => {
      engereLaeuft.resolve();
      return weiter.promise;
    }),
  );
  await engereLaeuft.promise;
  const land = landAufFrankreich(client);
  setImmediate(weiter.resolve);
  await Promise.all([engere, land]);
}

const DIREKTE_ABFRAGEN = [
  { absender: "der Code des Arbeitsschritts selbst", ausfuehren: ({ runner }, client) => landSpeichernNebenFunktionMitFuenfSekunden(runner, client) },
  {
    absender: "eine Speicherfunktion im Arbeitsschritt",
    ausfuehren: ({ runner, imSchrittVonA }) => imSchrittVonA((client) => landSpeichernNebenFunktionMitFuenfSekunden(runner, client)),
  },
];

for (const { absender, ausfuehren } of DIREKTE_ABFRAGEN) {
  mitZweiKunden(`speichert ${absender} das Land mit einer direkten Abfrage, waehrend eine Funktion mit 5 Sekunden Zeitgrenze laeuft, gelten dafuer weiter die Zeitgrenzen des Schritts`, async (welt) => {
    await welt.sql(FRISTEN_BEIM_SCHREIBEN_SQL);

    await welt.imSchrittVonA(async (client) => {
      await fristenSetzen(client, { anweisung: "20s", sperre: "7s" });
      await ausfuehren(welt, client);
    });

    assert.deepEqual(await welt.sql(BEOBACHTET_SQL), [{ tabelle: "tenant", anweisung: "20s", sperre: "7s" }]);
  });
}

mitZweiKunden("scheitert im Arbeitsschritt eine Speicherfunktion mit engerer Zeitgrenze an der Datenbank, meldet der Schritt deren Grund", async ({ store, imSchrittVonA, sql }) => {
  await sql("ALTER TABLE usage ADD CONSTRAINT keine_gebuehr CHECK (cost_eur = 0)");

  const schritt = imSchrittVonA(() => gebuehrMitFuenfSekunden(store));

  await assert.rejects(schritt, { constraint: "keine_gebuehr" });
});

mitZweiKunden("nach einem Arbeitsschritt mit 5 Sekunden Zeitgrenze, der einen Anruf liest, hat dieselbe Datenbankverbindung wieder 30 Sekunden fuer eine Anweisung und keine Grenze fuer Sperren", async ({ runner, store, imSchrittVonA }) => {
  const verbindung = () =>
    runner.withClient(async (client) => {
      const { rows } = await client.query("SELECT pg_backend_pid() AS nummer");
      return { ...(await fristenLesen(client)), nummer: rows[0].nummer };
    });
  const { nummer } = await verbindung();

  await imSchrittVonA(async (client) => {
    await fristenSetzen(client, { anweisung: "5s", sperre: "5s" });
    await store.leseCall(ANRUF_VON_A, { mandant: A });
  });

  assert.deepEqual(await verbindung(), { anweisung: "30s", sperre: "0", nummer });
});

const mitGrenze = (runner, fristMs, arbeit) => runner.withClient((client) => imMandantenArbeit(client, { tenantId: A, fristMs }, arbeit));
const FUENF_SEKUNDEN = { anweisung: "5s", sperre: "5s" };
const DREI_SEKUNDEN = { anweisung: "3s", sperre: "3s" };
const ZWEI_SEKUNDEN = { anweisung: "2s", sperre: "2s" };

for (const { grenze, fristMs } of [
  { grenze: "derselben Zeitgrenze", fristMs: 5000 },
  { grenze: "einer weiteren Zeitgrenze von 7 Sekunden", fristMs: 7000 },
]) {
  mitZweiKunden(`in einem mit 5 Sekunden Zeitgrenze geoeffneten Arbeitsschritt schickt eine Funktion mit ${grenze} nur ihre eigene Abfrage an die Datenbank`, async ({ runner }) => {
    const { runner: gezaehlt, zaehler } = zaehlend(runner);

    const { abfragen, ergebnis } = await mitGrenze(gezaehlt, 5000, () =>
      abfragenWaehrend(zaehler, () => mitGrenze(gezaehlt, fristMs, fristenLesen)),
    );

    assert.deepEqual({ abfragen, grenzen: ergebnis }, { abfragen: 1, grenzen: FUENF_SEKUNDEN });
  });
}

mitZweiKunden("in einem mit 5 Sekunden Zeitgrenze geoeffneten Arbeitsschritt gelten fuer eine Funktion mit 2 Sekunden 2 Sekunden und danach wieder 5", async ({ runner }) => {
  const grenzen = await mitGrenze(runner, 5000, async (client) => {
    const waehrend = await mitGrenze(runner, 2000, fristenLesen);
    return { waehrend, danach: await fristenLesen(client) };
  });

  assert.deepEqual(grenzen, { waehrend: ZWEI_SEKUNDEN, danach: FUENF_SEKUNDEN });
});

mitZweiKunden("ruft im Arbeitsschritt eine Funktion mit 3 Sekunden Zeitgrenze eine mit 2 Sekunden auf, gelten fuer den Rest der ersten wieder 3 Sekunden", async ({ runner }) => {
  const grenzen = await mitGrenze(runner, 5000, () =>
    mitGrenze(runner, 3000, async (client) => {
      const innen = await mitGrenze(runner, 2000, fristenLesen);
      return { innen, rest: await fristenLesen(client) };
    }),
  );

  assert.deepEqual(grenzen, { innen: ZWEI_SEKUNDEN, rest: DREI_SEKUNDEN });
});

mitZweiKunden("laufen im Arbeitsschritt zwei Funktionen mit 2 und 3 Sekunden Zeitgrenze gleichzeitig, gilt fuer jede ihre eigene", async ({ runner }) => {
  const grenzen = await mitGrenze(runner, 5000, () =>
    Promise.all([mitGrenze(runner, 2000, fristenLesen), mitGrenze(runner, 3000, fristenLesen)]),
  );

  assert.deepEqual(grenzen, [ZWEI_SEKUNDEN, DREI_SEKUNDEN]);
});

mitZweiKunden("nach einem mit 5 Sekunden Zeitgrenze geoeffneten Arbeitsschritt hat dieselbe Datenbankverbindung wieder 30 Sekunden fuer eine Anweisung und keine Grenze fuer Sperren", async ({ runner }) => {
  const nummerLesen = async (client) => {
    const { rows } = await client.query("SELECT pg_backend_pid() AS nummer");
    return rows[0].nummer;
  };

  const nummerImSchritt = await mitGrenze(runner, 5000, async (client) => {
    await mitGrenze(runner, 2000, fristenLesen);
    return nummerLesen(client);
  });

  const danach = await runner.withClient(async (client) => ({ ...(await fristenLesen(client)), nummer: await nummerLesen(client) }));
  assert.deepEqual(danach, { anweisung: "30s", sperre: "0", nummer: nummerImSchritt });
});
