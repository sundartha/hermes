import { abfragefristAnRolleSetzen } from "../db/abfragefrist.ts";
import { fehlerText, laufendeAdresse } from "../utils/eingang.ts";
import { createPgPoolRunner, mitDirekterVerbindung } from "./pg-runner.ts";
import { macheLaufendeVerbindung } from "./verbindung.ts";
import { macheSchreibstand } from "./schreibstand.ts";
import { macheSpeicher } from "./speicher-aufbau.ts";
import { macheSpeicherSperre } from "./sperre.ts";
import { mitStartSperre as unterStartSperre } from "./start-sperre.ts";
import {
  besitzLage as besitzLageVon,
  makeInstanzTakt,
} from "./instanz-besitz.ts";
import { macheDatenbankzustand } from "./datenbankzustand-sql.ts";

const schreibstand = macheSchreibstand();
export const { schreibvorgaenge, schreibreihe, wache } = schreibstand;

export const withStoreLock = macheSpeicherSperre();

export const eigeneKennung = async () => (await import("./eigene-kennung.ts")).EIGENE_KENNUNG;

let geoeffnet = null;
let oeffnung = null;

async function oeffneDatenbank() {
  const [{ config }, kennung] = await Promise.all([import("../config.ts"), eigeneKennung()]);
  const { runner, poolZustand: zustandDesPools } = await createPgPoolRunner(laufendeAdresse(config.store));
  const direkt = (arbeit) => mitDirekterVerbindung(config.store.databaseUrl, arbeit);
  const speicher = macheSpeicher(runner, { schreibstand, config });
  await direkt(async (startRunner) => {
    await startRunner.withClient(abfragefristAnRolleSetzen);
    await speicher.init(startRunner);
  });
  return { runner, schreiber: schreibvorgaenge.laeufer(runner), direkt, kennung, zustandDesPools, speicher };
}

async function oeffneOderBeende() {
  try {
    geoeffnet = await oeffneDatenbank();
  } catch (err) {
    console.error(
      "[store] FATAL: pg-Backend nicht initialisierbar. " +
        "DB unerreichbar oder Init fehlgeschlagen. Ursache: " +
        (fehlerText(err) || String(err)),
    );
    process.exit(1);
  }
}

export function oeffneSpeicher() {
  oeffnung ??= oeffneOderBeende();
  return oeffnung;
}

function geoeffnete() {
  if (geoeffnet) return geoeffnet;
  throw new Error("[store] Speicher nicht geoeffnet: oeffneSpeicher() muss vor dem ersten Zugriff laufen.");
}

export const leseVerbindung = macheLaufendeVerbindung(() => geoeffnete().runner);
export const schreibVerbindung = macheLaufendeVerbindung(() => geoeffnete().schreiber);

export function poolZustand() {
  return geoeffnete().zustandDesPools();
}

export function pruefeVerbindung() {
  return geoeffnete().runner.withClient((client) => client.query("SELECT 1"));
}

export function datenbankzustand() {
  return macheDatenbankzustand(geoeffnete().runner)();
}

export function mitStartSperre(routine, arbeit) {
  return geoeffnete().direkt((startRunner) => unterStartSperre(startRunner, routine, arbeit));
}

export async function starteInstanzTakt(optionen) {
  const { runner, kennung } = geoeffnete();
  const { starten, stoppen, abmelden } = makeInstanzTakt(runner, { ...optionen, kennung });
  await starten();
  return { stoppen, abmelden };
}

export function besitzLage() {
  const { runner, kennung } = geoeffnete();
  return besitzLageVon(runner, kennung);
}

export function imArbeitsschritt(bezug, arbeit) {
  return geoeffnete().speicher.imArbeitsschritt(bezug, arbeit);
}

export function schreibvorgaengeAbwarten(bis) {
  return geoeffnete().speicher.schreibvorgaengeAbwarten(bis);
}

export function nachLaufendenSchreibern(tenantId, loeschen) {
  return geoeffnete().speicher.nachLaufendenSchreibern(tenantId, loeschen);
}

export { defaultSettings } from "../db/migrate.ts";
export { LEBENDE_SQL, arbeitGehoertLebenderFremder } from "./instanz-besitz.ts";
export { besitzLageVon };

export { bisZeitpunkt, geltendeFristMs, ohneZeitpunkt, pruefeZeitpunkt } from "../db/antwortfrist.ts";
export { mitSchritten } from "../db/arbeitsschritt.ts";
export { imMandantenArbeit, inEigenerTransaktion, inTransaktion, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";
export { innerhalbVerbindungsfrist } from "../db/verbindungsfrist.ts";
export { createPgPoolRunner };
export { macheDatenbankzustand, macheSchreibstand, macheSpeicher, macheSpeicherSperre };

export { imMandanten } from "./im-mandanten.ts";
export { beanspruecheJeKunde, faelligeInPortionen, jeKundeMitFaelligem, wirfGesammelt } from "./kunde-mit-faelligem.ts";
export { macheLesefrist } from "./lesefrist.ts";
export { mitZeitgrenze } from "./zeitgrenze.ts";
