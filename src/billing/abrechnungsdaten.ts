import type { GespeicherterAnruf, MinutenpaketSpeicher } from "../begriffe/eingang.ts";
import type { Laeufer } from "../kundendaten/eingang.ts";
import { leseVerbindung, schreibVerbindung } from "../store/eingang.ts";
import { jetztDatum } from "../utils/eingang.ts";
import type { StripeAbgleichSpeicher } from "./abgleich-ergebnis.ts";
import { type Anrufkosten, macheAnrufkostenAblage } from "./anrufkosten-ablage.ts";
import { type KundenmailAblage, makeKundenmailAblage } from "./kundenmail-ablage.ts";
import { macheMinutenpaketAblage } from "./minutenpaket-ablage.ts";
import type { GebuchterMonat } from "./nummernmonat.ts";
import { gebuehrBuchen, nutzungGelesen, turnBuchen } from "./nutzung-ablage.ts";
import { baueUsageEvent, type NeuesEreignis, type Nutzung, type Preise, type Tokens } from "./nutzung-regeln.ts";
import { macheNutzungsereignisAblage } from "./nutzungsereignis-ablage.ts";
import { machePreislisteAblage, type Preisliste } from "./preisliste-ablage.ts";
import type { OffenerAnruf } from "./sprachminute-nachbuchen.ts";
import { makeStripeAbgleich } from "./stripe-abgleich-ablage.ts";
import { makeStripeEreignisRegister, type StripeEreignisRegister } from "./stripe-ereignis-register.ts";
import { offeneSprachminuten } from "./ueber-alle-kunden.ts";

interface Abrechnungsdaten extends MinutenpaketSpeicher {
  offeneSprachminuten: (seitIso: string) => Promise<OffenerAnruf<GespeicherterAnruf>[]>;
  trackUsage: (tenantId: string, tokens: Tokens, cfg: Preise) => Promise<void>;
  usageOf: (tenantId: string) => Promise<Nutzung>;
  addResearchFeeCostCents: (tenantId: string, costCents: number) => Promise<void>;
  recordUsageEventBestaetigt: (eingabe: NeuesEreignis) => Promise<void>;
  recordUsageEventOhneVormerkung: (eingabe: NeuesEreignis) => Promise<void>;
  gebuchteSprachminuten: (tenantId: string, abIso: string) => Promise<number>;
  gebuchteNummernmonate: (tenantId: string, monatsKey: string) => Promise<GebuchterMonat[]>;
  stripeAbgleich: StripeAbgleichSpeicher;
  stripeEreignisRegister: StripeEreignisRegister;
  preisliste: Preisliste;
  anrufkosten: Anrufkosten;
  kundenmailVormerken: KundenmailAblage["vormerken"];
  kundenmailFreigeben: KundenmailAblage["freigeben"];
  kundenmailVerwerfen: KundenmailAblage["verwerfen"];
}

export function macheAbrechnungsdaten({ runner, schreiber }: { runner: Laeufer; schreiber: Laeufer }): Abrechnungsdaten {
  const nutzungsereignisse = macheNutzungsereignisAblage({ runner, schreiber });
  const pakete = macheMinutenpaketAblage({ runner, schreiber });
  const kundenmails = makeKundenmailAblage(schreiber);
  return {
    offeneSprachminuten: (seitIso) => offeneSprachminuten(runner, seitIso),
    trackUsage: (tenantId, tokens, cfg) =>
      turnBuchen(schreiber, { tenantId, tokens, cfg, nowIso: jetztDatum().toISOString() }),
    usageOf: (tenantId) => nutzungGelesen(runner, tenantId),
    addResearchFeeCostCents: (tenantId, costCents) =>
      gebuehrBuchen(schreiber, { tenantId, costCents, nowIso: jetztDatum().toISOString(), quelle: "addResearchFeeCostCents" }),
    recordUsageEventBestaetigt: (eingabe) => nutzungsereignisse.schreibenPflicht(baueUsageEvent(eingabe)),
    recordUsageEventOhneVormerkung: async (eingabe) => nutzungsereignisse.schreibenEinmal(baueUsageEvent(eingabe)),
    gebuchteSprachminuten: (tenantId, abIso) => nutzungsereignisse.gebuchteMinuten(tenantId, abIso),
    gebuchteNummernmonate: (tenantId, monatsKey) => nutzungsereignisse.gebuchteNummernmonate(tenantId, monatsKey),
    minutenpaketAnlegen: pakete.minutenpaketAnlegen,
    minutenpaketZumAuftrag: pakete.minutenpaketZumAuftrag,
    offeneMinutenpakete: pakete.offeneMinutenpakete,
    kundenMitOffenemMinutenpaket: pakete.kundenMitOffenemMinutenpaket,
    minutenpaketGutschreiben: pakete.minutenpaketGutschreiben,
    minutenpaketStornieren: pakete.minutenpaketStornieren,
    zusatzminuten: pakete.zusatzminuten,
    paketrestMitnehmen: pakete.paketrestMitnehmen,
    stripeAbgleich: makeStripeAbgleich({ runner, schreiber }),
    stripeEreignisRegister: makeStripeEreignisRegister(schreiber),
    preisliste: machePreislisteAblage(runner),
    anrufkosten: macheAnrufkostenAblage({ runner, schreiber }),
    kundenmailVormerken: kundenmails.vormerken,
    kundenmailFreigeben: kundenmails.freigeben,
    kundenmailVerwerfen: kundenmails.verwerfen,
  };
}

export const abrechnungsdaten = macheAbrechnungsdaten({ runner: leseVerbindung, schreiber: schreibVerbindung });
