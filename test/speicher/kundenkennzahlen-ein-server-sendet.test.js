import assert from "node:assert/strict";
import { test } from "node:test";

import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { messwerteUmgebung } from "../gemeinsam/wartezeit-export.js";
import { prozessAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { warteBis } from "../pg-helpers.js";
import { ANMELDUNGEN, bestandUeber, enthaelt, LAUF, leitzahl, naechsterExportMit, ZAHLENDE } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 180_000 };
const WOCHE = "2027-01-04";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";
const KENNUNG_SQL = "SELECT kennung FROM instanz_lebenszeichen WHERE kennung LIKE $1 || ':%'";
const ZURUECKGELASSENES_LEBENSZEICHEN_SQL = "INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now() - interval '31 seconds')";
const ALTER_SQL = "SELECT extract(epoch FROM now() - gemeldet_um)::float8 AS sekunden FROM instanz_lebenszeichen WHERE kennung = $1";

async function serverMitExport(t, adresse, name) {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const prozess = await prozessAnAdresse(t, adresse, { ...messwerteUmgebung(empfaenger), RENDER_INSTANCE_ID: name });
  await prozess.hintergrund.abwarten();
  await prozess.hintergrund.anhalten();
  await prozess.uhr.stellen(MITTWOCH_DANACH);
  return {
    name,
    starteLauf: () => prozess.hintergrund.starte(LAUF),
    ereignisse: empfaenger.ereignisse,
    sendetWochenwerte: () => empfaenger.exporte.some((export_) => enthaelt(export_, ZAHLENDE)),
    naechsteWerte: async () => leitzahl(await naechsterExportMit(t, empfaenger, ZAHLENDE), WOCHE),
    async alleBisherigenWerte() {
      await naechsterExportMit(t, empfaenger, ANMELDUNGEN);
      const werte = empfaenger.exporte.map((export_) => leitzahl(export_, WOCHE));
      return { mitErgebnis: werte.flatMap(({ mitErgebnis }) => mitErgebnis), zahlende: werte.flatMap(({ zahlende }) => zahlende) };
    },
    beenden: () => prozess.stop(),
  };
}

const ersterSendender = (t, server) =>
  warteAuf(
    () => `eine Meldung mit ${ZAHLENDE} von einem der Server`,
    () => warteBis(t, { quellen: server.map(({ ereignisse }) => ereignisse) }, () => server.find(({ sendetWochenwerte }) => sendetWochenwerte())),
    t.signal,
  );

test("Leben zwei Server, sendet nur einer die Wochenwerte, und fällt er aus, sendet nach 30 Sekunden ohne Lebenszeichen der andere", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const a = await serverMitExport(t, db.adresse, "server-a");
  const b = await serverMitExport(t, db.adresse, "server-b");
  await mitVerbindung(db.adresse, async (verbindung) => {
    await verbindung.query("SELECT set_config('app.current_tenant', 'kunde-gemeinsam', false)");
    const bestand = bestandUeber((text, werte) => verbindung.query(text, werte));
    await bestand.legeZahlendenKundenAn("kunde-gemeinsam");
    await bestand.legeAnrufAn("anruf-gemeinsam", "kunde-gemeinsam");
    await a.starteLauf();

    const sendender = await ersterSendender(t, [a, b]);
    const [stiller] = [a, b].filter((server) => server !== sendender);
    const werte = [await sendender.naechsteWerte(), await stiller.alleBisherigenWerte()];
    assert.deepEqual(werte, [{ mitErgebnis: [1], zahlende: [1] }, { mitErgebnis: [], zahlende: [] }], "Werte der beiden lebenden Server");

    const { rows: [{ kennung }] } = await verbindung.query(KENNUNG_SQL, [sendender.name]);
    await sendender.beenden();
    await verbindung.query(ZURUECKGELASSENES_LEBENSZEICHEN_SQL, [kennung]);

    assert.deepEqual(await stiller.naechsteWerte(), { mitErgebnis: [1], zahlende: [1] }, "Werte des anderen Servers nach dem Ausfall");
    const { rows: [alter] } = await verbindung.query(ALTER_SQL, [kennung]);
    assert.ok(alter.sekunden < 45, `Der andere Server soll nach 30 Sekunden ohne Lebenszeichen senden, seine Werte kamen erst nach ${alter.sekunden} Sekunden`);
  });
});
