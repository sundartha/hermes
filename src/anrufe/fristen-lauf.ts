import { uebernehmeOhneArmierung } from "./reattach.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { MINUTEN_WACHE_TAKT_MS } from "../begriffe/anrufe.ts";
import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { messeFristenRunde } from "../utils/betriebsmessung.ts";

const HOECHSTDAUER = "hoechstdauer";
const GELD = "geld";
const ABFRAGE = "abfrage";
const UEBERGABE = "uebergabe";
const VORSPANN = "vorspann";
const BEGINN = "beginn";
const OBERGRENZE = "obergrenze";
const MAX_VERSUCHE = 3;
const LESEFEHLER_BIS_ENDE = 2;
const TAKT_SPIEL_MS = 1000;

interface Anruf {
  id: string;
  twilioSid: string;
  status?: string;
  direction?: string;
  answeredAt?: string | null;
}

interface Treffer {
  callId: string;
  tenantId: string;
  versuche: number;
  frist?: string;
}

interface MinutenAbhaengigkeiten {
  erschoepft: (mandant: { tenantId: string }) => Promise<boolean>;
  beende: (call: Anruf) => Promise<unknown>;
}

interface AbfrageAbhaengigkeiten {
  pollen: (callId: string) => Promise<unknown>;
}

interface UebergabeAbhaengigkeiten {
  umleiten: (callId: string) => Promise<unknown>;
}

interface BeginnAbhaengigkeiten {
  beende: (call: Anruf) => Promise<unknown>;
}

interface ObergrenzeAbhaengigkeiten {
  beende: (call: Anruf) => Promise<unknown>;
}

interface VorspannAbhaengigkeiten {
  bei: (treffer: Treffer) => Promise<unknown>;
}

function leseAnruf(store: FristenLaufAbhaengigkeiten["store"], callId: string) {
  return store.leseCallUngebunden ? store.leseCallUngebunden(callId) : store.getCall?.(callId);
}

async function nochBewacht(store: FristenLaufAbhaengigkeiten["store"], callId: string): Promise<boolean> {
  return store.anrufHierBewacht ? store.anrufHierBewacht(callId) : (await leseAnruf(store, callId))?.status === ANRUF_AKTIV;
}

interface FristenLaufAbhaengigkeiten {
  store: {
    faelligeFristen: (anfrage: { art: string; limitJeMandant: number; leaseMs: number }) => Promise<Treffer[]>;
    getCall?: (callId: string) => (Anruf & { tenantId: string }) | null | undefined;
    anrufHierBewacht?: (callId: string) => boolean;
    leseCallUngebunden?: (callId: string) => Promise<(Anruf & { tenantId: string }) | null | undefined>;
    attachActiveCall: (callId: string) => Promise<Anruf | null | undefined>;
    setzeGeldFrist: (frist: { callId: string; tenantId: string; faelligAt: string }) => Promise<unknown>;
    setzeUebergabeFrist: (frist: { callId: string; tenantId: string; faelligAt: string | null }) => Promise<unknown>;
    leereVorspannFrist: (frist: { callId: string; tenantId: string; frist: string | undefined }) => Promise<unknown>;
  };
  beende: (call: Anruf) => Promise<unknown>;
  minuten?: MinutenAbhaengigkeiten;
  abfrage?: AbfrageAbhaengigkeiten;
  uebergabe?: UebergabeAbhaengigkeiten;
  vorspann?: VorspannAbhaengigkeiten;
  beginn?: BeginnAbhaengigkeiten;
  obergrenze?: ObergrenzeAbhaengigkeiten;
  auflegen?: () => Promise<unknown>;
  nachholen?: () => Promise<unknown>;
  abgelaufeneHier?: () => Anruf[];
  limitJeMandant: number;
  leaseMs: number;
}

interface TaktErgebnis {
  beendet: number;
  offen: number;
  gelesen: boolean;
}

async function beendeAlle(
  anrufe: Anruf[],
  beende: (call: Anruf) => Promise<unknown>,
): Promise<{ beendet: number; offen: number }> {
  const ergebnisse = await Promise.all(
    anrufe.map(async (call) => {
      try {
        await beende(call);
        return "beendet";
      } catch (fehler) {
        console.error(`[fristen] Beenden fehlgeschlagen: ${call.id}`, String(fehler));
        return "offen";
      }
    }),
  );
  return {
    beendet: ergebnisse.filter((ergebnis) => ergebnis === "beendet").length,
    offen: ergebnisse.filter((ergebnis) => ergebnis === "offen").length,
  };
}

function offen(callId: string, versuche: number): "offen" {
  if (versuche >= MAX_VERSUCHE) console.error(`[fristen] Beenden nach ${String(versuche)} Versuchen nicht gelungen: ${callId}`);
  return "offen";
}

async function behandleVorspannFrist(
  store: FristenLaufAbhaengigkeiten["store"],
  wache: VorspannAbhaengigkeiten,
  treffer: Treffer,
): Promise<"weg" | "offen"> {
  const { callId, tenantId, frist, versuche } = treffer;
  try {
    await wache.bei(treffer);
    await store.leereVorspannFrist({ callId, tenantId, frist });
  } catch (fehler) {
    console.error(`[fristen] Vorspann-Frist behandeln fehlgeschlagen: ${callId} ${String(fehler)}`);
    return offen(callId, versuche);
  }
  return "weg";
}

export function makeFristenLauf({
  store, beende, limitJeMandant, leaseMs, minuten, abfrage, uebergabe, vorspann, beginn, obergrenze, abgelaufeneHier,
}: FristenLaufAbhaengigkeiten): {
  takt: () => Promise<TaktErgebnis>;
  minutenTakt: () => Promise<TaktErgebnis>;
  abfrageTakt: () => Promise<TaktErgebnis>;
  uebergabeTakt: () => Promise<TaktErgebnis>;
  vorspannTakt: () => Promise<TaktErgebnis>;
  beginnTakt: () => Promise<TaktErgebnis>;
  obergrenzeTakt: () => Promise<TaktErgebnis>;
} {
  const hoechstdauerFaellig = (): Promise<boolean> => Promise.resolve(true);

  const minutenAufgebraucht = (wache: MinutenAbhaengigkeiten) => async ({ callId, tenantId }: Treffer): Promise<boolean> => {
    if (tenantId === BOOTSTRAP_TENANT_ID) return false;
    if (await wache.erschoepft({ tenantId })) return true;
    const faelligAt = new Date(jetztMs() + MINUTEN_WACHE_TAKT_MS - TAKT_SPIEL_MS).toISOString();
    await store.setzeGeldFrist({ callId, tenantId, faelligAt });
    return false;
  };

  async function bearbeite(
    treffer: Treffer,
    faellig: (treffer: Treffer) => Promise<boolean>,
    beendeAnruf: (call: Anruf) => Promise<unknown>,
  ): Promise<"beendet" | "offen" | "weg"> {
    const { callId, versuche } = treffer;
    try {
      if (!(await faellig(treffer))) return "weg";
      const call = await uebernehmeOhneArmierung(callId, store.attachActiveCall);
      if (!call) return "weg";
      await beendeAnruf(call);
      if (await nochBewacht(store, callId)) return offen(callId, versuche);
    } catch (fehler) {
      console.error(`[fristen] Beenden fehlgeschlagen: ${callId}`, String(fehler));
      return offen(callId, versuche);
    }
    return "beendet";
  }

  const nichtAbgehobenAusgehend = async ({ callId }: Treffer): Promise<boolean> => {
    const call = await leseAnruf(store, callId);
    return call?.direction === "outbound" && !call.answeredAt;
  };

  async function starteAbfrage(wache: AbfrageAbhaengigkeiten, { callId, versuche }: Treffer): Promise<"weg" | "offen"> {
    try {
      await wache.pollen(callId);
    } catch (fehler) {
      console.error(`[fristen] Abfrage starten fehlgeschlagen: ${callId}`, String(fehler));
      return offen(callId, versuche);
    }
    return "weg";
  }

  async function leiteUm(wache: UebergabeAbhaengigkeiten, { callId, tenantId, versuche }: Treffer): Promise<"weg" | "offen"> {
    try {
      await wache.umleiten(callId);
      await store.setzeUebergabeFrist({ callId, tenantId, faelligAt: null });
    } catch (fehler) {
      console.error(`[fristen] Uebergabe umleiten fehlgeschlagen: ${callId}`, String(fehler));
      return offen(callId, versuche);
    }
    return "weg";
  }

  async function lies(art: string): Promise<Treffer[] | null> {
    try {
      return await store.faelligeFristen({ art, limitJeMandant, leaseMs });
    } catch (fehler) {
      console.error(`[fristen] Takt: faellige Fristen lesen fehlgeschlagen: ${String(Reflect.get(Object(fehler), "message"))}`);
      return null;
    }
  }

  async function runde(art: string, bearbeiter: (treffer: Treffer) => Promise<"beendet" | "offen" | "weg">): Promise<TaktErgebnis> {
    const treffer = await lies(art);
    if (!treffer) return { beendet: 0, offen: 0, gelesen: false };
    const ergebnisse = await Promise.all(treffer.map(bearbeiter));
    return {
      beendet: ergebnisse.filter((ergebnis) => ergebnis === "beendet").length,
      offen: ergebnisse.filter((ergebnis) => ergebnis === "offen").length,
      gelesen: true,
    };
  }

  const nichts = { beendet: 0, offen: 0, gelesen: true };

  let lesefehlerInFolge = 0;

  async function hoechstdauerTakt(): Promise<TaktErgebnis> {
    const ergebnis = await runde(HOECHSTDAUER, async (treffer) => bearbeite(treffer, hoechstdauerFaellig, beende));
    lesefehlerInFolge = ergebnis.gelesen ? 0 : lesefehlerInFolge + 1;
    if (lesefehlerInFolge < LESEFEHLER_BIS_ENDE) return ergebnis;
    return { ...ergebnis, ...(await beendeAlle(abgelaufeneHier?.() ?? [], beende)) };
  }

  return {
    takt: hoechstdauerTakt,
    minutenTakt: async () => (minuten ? runde(GELD, async (treffer) => bearbeite(treffer, minutenAufgebraucht(minuten), minuten.beende)) : nichts),
    abfrageTakt: async () => (abfrage ? runde(ABFRAGE, async (treffer) => starteAbfrage(abfrage, treffer)) : nichts),
    uebergabeTakt: async () => (uebergabe ? runde(UEBERGABE, async (treffer) => leiteUm(uebergabe, treffer)) : nichts),
    beginnTakt: async () => (beginn ? runde(BEGINN, async (treffer) => bearbeite(treffer, nichtAbgehobenAusgehend, beginn.beende)) : nichts),
    obergrenzeTakt: async () => (obergrenze ? runde(OBERGRENZE, async (treffer) => bearbeite(treffer, hoechstdauerFaellig, obergrenze.beende)) : nichts),
    vorspannTakt: async () => (vorspann ? runde(VORSPANN, async (treffer) => behandleVorspannFrist(store, vorspann, treffer)) : nichts),
  };
}

interface Uhr<Takt extends { unref: () => unknown }> {
  setzeTakt: (aufgabe: () => void, ms: number) => Takt;
  loescheTakt: (takt: Takt) => void;
}

interface FristenTaktAbhaengigkeiten<Takt extends { unref: () => unknown }> extends FristenLaufAbhaengigkeiten {
  taktMs: number;
  uhr: Uhr<Takt>;
}

function starteAbfrageRunde(abfrageTakt: () => Promise<unknown>): void {
  abfrageTakt().catch((fehler: unknown) => {
    console.error(`[fristen] Abfrage-Runde abgebrochen: ${String(fehler)}`);
  });
}

async function alleRunden(lauf: {
  takt: () => Promise<unknown>;
  minutenTakt: () => Promise<unknown>;
  abfrageTakt: () => Promise<unknown>;
  uebergabeTakt: () => Promise<unknown>;
  vorspannTakt: () => Promise<unknown>;
  beginnTakt: () => Promise<unknown>;
  obergrenzeTakt: () => Promise<unknown>;
  auflegenTakt: () => Promise<unknown>;
  nachholenTakt: () => Promise<unknown>;
}): Promise<void> {
  const abfrage = (): Promise<void> => {
    starteAbfrageRunde(lauf.abfrageTakt);
    return Promise.resolve();
  };
  const runden = [lauf.takt, lauf.minutenTakt, abfrage, lauf.uebergabeTakt, lauf.vorspannTakt, lauf.beginnTakt, lauf.obergrenzeTakt, lauf.auflegenTakt, lauf.nachholenTakt];
  const fehler: unknown[] = [];
  for (const runde of runden) {
    try {
      await runde();
    } catch (grund) {
      fehler.push(grund);
    }
  }
  if (fehler.length > 0) throw fehler[fehler.length - 1];
}

export function starteFristenTakt<Takt extends { unref: () => unknown }>({
  taktMs,
  uhr,
  ...abhaengigkeiten
}: FristenTaktAbhaengigkeiten<Takt>): { stoppen: () => void } {
  const lauf = makeFristenLauf(abhaengigkeiten);
  let laeuft = false;
  const takt = uhr.setzeTakt(() => {
    if (laeuft) return;
    laeuft = true;
    messeFristenRunde(() => alleRunden({ ...lauf, auflegenTakt: async () => abhaengigkeiten.auflegen?.(), nachholenTakt: async () => abhaengigkeiten.nachholen?.() }))
      .catch((fehler: unknown) => {
        console.error(`[fristen] Takt abgebrochen: ${String(fehler)}`);
      })
      .finally(() => {
        laeuft = false;
      });
  }, taktMs);
  takt.unref();
  return {
    stoppen: () => {
      uhr.loescheTakt(takt);
    },
  };
}
