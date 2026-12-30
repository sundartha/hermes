import assert from "node:assert/strict";
import { test } from "node:test";

import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { exportNachJetzt, messwerteUmgebung } from "../gemeinsam/wartezeit-export.js";
import { prozessAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { bestandUeber, LAUF, leitzahl } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 180_000 };
const WOCHE = "2027-01-04";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";
const KENNUNG_SQL = "SELECT kennung FROM instanz_lebenszeichen WHERE kennung LIKE $1 || ':%'";
const ZURUECKGELASSENES_LEBENSZEICHEN_SQL = "INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now() - interval '31 seconds')";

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
    gesendet: async () => leitzahl(await exportNachJetzt(t, empfaenger), WOCHE),
    beenden: () => prozess.stop(),
  };
}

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

    const staende = [{ server: a, werte: await a.gesendet() }, { server: b, werte: await b.gesendet() }];
    const [sendender, stiller] = staende.toSorted((eins, zwei) => zwei.werte.zahlende.length - eins.werte.zahlende.length);
    assert.deepEqual([sendender.werte, stiller.werte], [{ mitErgebnis: [1], zahlende: [1] }, { mitErgebnis: [], zahlende: [] }], "Werte der beiden lebenden Server");

    const { rows } = await verbindung.query(KENNUNG_SQL, [sendender.server.name]);
    await sendender.server.beenden();
    await verbindung.query(ZURUECKGELASSENES_LEBENSZEICHEN_SQL, [rows[0].kennung]);

    assert.deepEqual(await stiller.server.gesendet(), { mitErgebnis: [1], zahlende: [1] }, "Werte des anderen Servers nach dem Ausfall");
  });
});
