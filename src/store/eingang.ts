import { abfragefristAnRolleSetzen } from "../db/abfragefrist.ts";
import { fehlerText, laufendeAdresse } from "../utils/eingang.ts";
import type { Arbeitsschritt } from "./arbeitsschritt-zum-kunden.ts";
import { createPgPoolRunner, mitDirekterVerbindung, type PgPoolRunner, type Skriptlaeufer } from "./pg-runner.ts";
import { macheLaufendeVerbindung, type Laeufer } from "./verbindung.ts";
import { macheSchreibstand } from "./schreibstand.ts";
import { macheSpeicher, type Speicher } from "./speicher-aufbau.ts";
import { macheSpeicherSperre } from "./sperre.ts";
import { mitStartSperre as unterStartSperre, type Startarbeit } from "./start-sperre.ts";
import {
  besitzLage as besitzLageVon,
  makeInstanzTakt,
  type Besitzlage,
  type InstanzTakt,
  type Taktvorgaben,
} from "./instanz-besitz.ts";
import { macheDatenbankzustand, type Datenbankzustand } from "./datenbankzustand-sql.ts";

interface Geoeffnet {
  runner: Skriptlaeufer;
  schreiber: Skriptlaeufer;
  direkt: <Ergebnis>(arbeit: (startRunner: Skriptlaeufer) => Promise<Ergebnis>) => Promise<Ergebnis>;
  kennung: string;
  zustandDesPools: PgPoolRunner["poolZustand"];
  speicher: Speicher;
}

const schreibstand = macheSchreibstand();
export const { schreibvorgaenge, schreibreihe, wache } = schreibstand;

export const withStoreLock = macheSpeicherSperre();

export const eigeneKennung = async (): Promise<string> => (await import("./eigene-kennung.ts")).EIGENE_KENNUNG;

let geoeffnet: Geoeffnet | null = null;
let oeffnung: Promise<void> | null = null;

async function oeffneDatenbank(): Promise<Geoeffnet> {
  const [{ config }, kennung] = await Promise.all([import("../config.ts"), eigeneKennung()]);
  const { runner, poolZustand: zustandDesPools } = await createPgPoolRunner(laufendeAdresse(config.store));
  const direkt: Geoeffnet["direkt"] = (arbeit) => mitDirekterVerbindung(config.store.databaseUrl, arbeit);
  const speicher = macheSpeicher(runner, { schreibstand, config });
  await direkt(async (startRunner) => {
    await startRunner.withClient(abfragefristAnRolleSetzen);
    await speicher.init(startRunner);
  });
  return { runner, schreiber: schreibvorgaenge.laeufer(runner), direkt, kennung, zustandDesPools, speicher };
}

async function oeffneOderBeende(): Promise<void> {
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

export function oeffneSpeicher(): Promise<void> {
  oeffnung ??= oeffneOderBeende();
  return oeffnung;
}

function geoeffnete(): Geoeffnet {
  if (geoeffnet) return geoeffnet;
  throw new Error("[store] Speicher nicht geoeffnet: oeffneSpeicher() muss vor dem ersten Zugriff laufen.");
}

export const leseVerbindung = macheLaufendeVerbindung(() => geoeffnete().runner);
export const schreibVerbindung = macheLaufendeVerbindung(() => geoeffnete().schreiber);

export function poolZustand(): ReturnType<PgPoolRunner["poolZustand"]> {
  return geoeffnete().zustandDesPools();
}

export function pruefeVerbindung(): Promise<unknown> {
  return geoeffnete().runner.withClient((client) => client.query("SELECT 1"));
}

export function datenbankzustand(): Promise<Datenbankzustand> {
  return macheDatenbankzustand(geoeffnete().runner)();
}

export function mitStartSperre<Ergebnis>(routine: number, arbeit: () => Promise<Ergebnis>): Promise<Startarbeit<Ergebnis>> {
  return geoeffnete().direkt((startRunner) => unterStartSperre(startRunner, routine, arbeit));
}

export async function starteInstanzTakt(
  optionen?: Omit<Taktvorgaben, "kennung">,
): Promise<Pick<InstanzTakt, "stoppen" | "abmelden">> {
  const { runner, kennung } = geoeffnete();
  const { starten, stoppen, abmelden } = makeInstanzTakt(runner, { ...optionen, kennung });
  await starten();
  return { stoppen, abmelden };
}

export function besitzLage(): Promise<Besitzlage> {
  const { runner, kennung } = geoeffnete();
  return besitzLageVon(runner, kennung);
}

export function imArbeitsschritt<Ergebnis>(
  bezug: Parameters<Arbeitsschritt>[0],
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  return geoeffnete().speicher.imArbeitsschritt(bezug, arbeit);
}

export function schreibvorgaengeAbwarten(bis?: Promise<unknown>): Promise<void> {
  return geoeffnete().speicher.schreibvorgaengeAbwarten(bis);
}

export function nachLaufendenSchreibern<Ergebnis>(tenantId: string, loeschen: () => Promise<Ergebnis>): Promise<Ergebnis> {
  return geoeffnete().speicher.nachLaufendenSchreibern(tenantId, loeschen);
}

export { defaultSettings } from "../db/migrate.ts";
export { LEBENDE_SQL, arbeitGehoertLebenderFremder } from "./instanz-besitz.ts";
export { besitzLageVon };
export type { Besitzlage, Laeufer };
export type { Verbindung } from "../db/arbeitsschritt.ts";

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
