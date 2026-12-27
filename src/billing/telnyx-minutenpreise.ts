import { MS_PER_MINUTE } from "../utils/eingang.ts";

interface Minutenpreis {
  richtung: "outbound" | "inbound";
  praefix: string;
  mikroUsdJeMinute: number;
  quelle: string;
}

const MINUTENPREISE: readonly Minutenpreis[] = Object.freeze([
  { richtung: "outbound", praefix: "+4915", mikroUsdJeMinute: 40_100, quelle: "src/billing/kostenarten.ts telnyx_sip" },
  { richtung: "outbound", praefix: "+4916", mikroUsdJeMinute: 40_100, quelle: "src/billing/kostenarten.ts telnyx_sip" },
  { richtung: "outbound", praefix: "+4917", mikroUsdJeMinute: 40_100, quelle: "src/billing/kostenarten.ts telnyx_sip" },
  { richtung: "outbound", praefix: "+49", mikroUsdJeMinute: 23_100, quelle: "src/billing/kostenarten.ts telnyx_sip" },
  { richtung: "inbound", praefix: "+49", mikroUsdJeMinute: 18_700, quelle: "src/billing/cost-ledger-map.ts voice_minute_inbound" },
]);

function zeitpunkt(wert: string): number {
  return new Date(wert).getTime();
}

export function telnyxMinuten(answeredAt: string | null, endedAt: string | null): number | null {
  if (answeredAt === null) return 0;
  const dauerMs = zeitpunkt(endedAt ?? "") - zeitpunkt(answeredAt);
  if (!Number.isFinite(dauerMs) || dauerMs < 0) return null;
  return Math.max(1, Math.ceil(dauerMs / MS_PER_MINUTE));
}

export function bepreisteZiele(): Pick<Minutenpreis, "richtung" | "praefix">[] {
  return MINUTENPREISE.map(({ richtung, praefix }) => ({ richtung, praefix }));
}

export function minutenpreis(richtung: string, nummer: string | null): number | null {
  let treffer: Minutenpreis | null = null;
  for (const eintrag of MINUTENPREISE) {
    const passt = eintrag.richtung === richtung && nummer?.startsWith(eintrag.praefix);
    if (passt && (treffer === null || eintrag.praefix.length > treffer.praefix.length)) treffer = eintrag;
  }
  return treffer?.mikroUsdJeMinute ?? null;
}
