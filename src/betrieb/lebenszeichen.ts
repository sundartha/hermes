import { createHistogram } from "node:perf_hooks";
import { config } from "../config.ts";
import { fehlerart, verzugUeberGrenze } from "./lebenszeichen-regeln.ts";
import { ZaehlenderClient, anfrage, laufendeAdresse, monotonMs, stelleTakt } from "../utils/eingang.ts";

const MESSTAKT_MS = 10;
const NS_JE_MS = 1e6;
const KUERZESTE_FRIST_MS = 1;
const DB_LOG_VORSILBE = "[lebenszeichen] Datenbankprüfung gescheitert:";
const LOG_VORSILBE = "[lebenszeichen] Meldung gescheitert:";

interface Zeit {
  jetzt: () => number;
  planeTakt: (aufgabe: () => unknown, abstandMs: number) => unknown;
}

interface Einstellungen {
  herzschlagUrl: string;
  herzschlagTaktMs: number;
  herzschlagVerzugGrenzeMs: number;
  herzschlagFristMs: number;
}

async function meldeHerzschlag(adresse: string, fristMs: number): Promise<void> {
  const antwort = await anfrage(adresse, { fristMs });
  if (antwort instanceof Response) await antwort.body?.cancel();
  if (!antwort.ok) console.warn(`${LOG_VORSILBE} HTTP ${String(antwort.status)}`);
}

async function pruefeDatenbank(adresse: string, fristMs: number): Promise<void> {
  const beginn = monotonMs();
  const client = new ZaehlenderClient({ connectionString: adresse, connectionTimeoutMillis: fristMs });
  client.on("error", () => undefined);
  try {
    await client.connect();
    const restMs = Math.floor(fristMs - (monotonMs() - beginn));
    await client.query({ text: "SELECT 1", query_timeout: Math.max(KUERZESTE_FRIST_MS, restMs) });
  } finally {
    client.end().catch(() => undefined);
  }
}

const ECHTE_ZEIT: Zeit = {
  jetzt: monotonMs,
  planeTakt: (aufgabe, abstandMs) => stelleTakt(aufgabe, abstandMs).unref(),
};

export function starteLebenszeichen(
  { herzschlagUrl, herzschlagTaktMs, herzschlagVerzugGrenzeMs, herzschlagFristMs }: Einstellungen,
  speicher: Parameters<typeof laufendeAdresse>[0] = config.store,
  zeit: Zeit = ECHTE_ZEIT,
): void {
  const adresse = herzschlagUrl.trim();
  if (!adresse) return;
  const histogramm = createHistogram();
  let letzteMessung = zeit.jetzt();
  zeit.planeTakt(() => {
    const jetzt = zeit.jetzt();
    histogramm.record(Math.max(1, Math.round((jetzt - letzteMessung - MESSTAKT_MS) * NS_JE_MS)));
    letzteMessung = jetzt;
  }, MESSTAKT_MS);
  let letzterTakt = zeit.jetzt();
  let pruefungLaeuft = false;
  zeit.planeTakt(async () => {
    const jetzt = zeit.jetzt();
    const taktVerzugMs = jetzt - letzterTakt - herzschlagTaktMs;
    const histogrammMs = histogramm.max / NS_JE_MS;
    letzterTakt = jetzt;
    histogramm.reset();
    const verzug = {
      taktVerzugMs,
      hoechstVerzugMs: histogrammMs,
      grenzeMs: herzschlagVerzugGrenzeMs,
    };
    if (verzugUeberGrenze(verzug)) return;
    if (pruefungLaeuft) return;
    pruefungLaeuft = true;
    try {
      await pruefeDatenbank(laufendeAdresse(speicher), herzschlagFristMs);
    } catch (fehler) {
      console.warn(`${DB_LOG_VORSILBE} ${fehlerart(fehler)}`);
      return;
    } finally {
      pruefungLaeuft = false;
    }
    meldeHerzschlag(adresse, herzschlagFristMs).catch((fehler: unknown) => {
      console.warn(`${LOG_VORSILBE} ${fehlerart(fehler)}`);
    });
  }, herzschlagTaktMs);
}
