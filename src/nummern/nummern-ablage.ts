import {
  BOOTSTRAP_TENANT_ID,
  NUMBER_STATUS,
  hatKaufbareVorwahl,
  type Freigabebild,
  type Freigabespeicher,
  type GespeicherteNummer,
  type Mandant,
} from "../begriffe/eingang.ts";
import type { Ergebnis } from "../utils/eingang.ts";
import type { PlattformNutzung } from "./plattform-nutzung.ts";
import {
  activeNumberFor,
  findActiveNumber,
  numberStatusFor,
  nummerntauschKandidaten,
  platformHoldEscalationCandidates,
  type Kaufbild,
  type Nummernbild,
} from "./nummern-regeln.ts";

interface Ziel {
  tenantId: string;
  numberId: string;
}

interface Ersatzeingabe {
  tenantId: string;
  oldNumberId: string;
  lauf: string;
}

type Ersatz = Ergebnis<{ number: GespeicherteNummer; purchase: boolean }>;

interface Nummernabfragen {
  nummerZurRufnummer: (e164: string, nurUnter?: { mandant: string }) => Promise<GespeicherteNummer | null>;
  nummernbildVon: (tenantId: string) => Promise<Nummernbild>;
  alleNummern: (auswahl?: { status?: string }) => Promise<GespeicherteNummer[]>;
  registrierungEintragen: (eingabe: Ziel & { phoneNumberId: string }) => Promise<GespeicherteNummer>;
  nummerFreigeben: (eingabe: Ziel) => Promise<GespeicherteNummer | null>;
  trunkBelegSetzen: (eingabe: Ziel & { nowIso: string; zugangFp: string | null }) => Promise<GespeicherteNummer | null>;
  trunkBelegLoeschen: (eingabe: Ziel) => Promise<GespeicherteNummer | null>;
}

interface Kundenabfragen {
  mandantSperreGelesen: (tenantId: string) => Promise<{ felder: Omit<Mandant, "id"> | null }>;
  mandantenSperren: () => Promise<Mandant[]>;
}

export interface Speicherzugang {
  kundendaten: Kundenabfragen;
  nummernSql: () => Nummernabfragen;
  nummernkaufSql: () => { ersatzAnfordern: (eingabe: Ersatzeingabe) => Promise<{ ergebnis: Ersatz }> };
  bewachteAnrufe: () => Freigabebild["calls"];
  numberHasActiveCall: (e164: string | null) => Promise<boolean>;
  withStoreLock: <T>(arbeit: () => Promise<T>) => Promise<T>;
}

export interface NummernAblage extends Freigabespeicher, Pick<Nummernabfragen, "registrierungEintragen" | "trunkBelegSetzen" | "trunkBelegLoeschen"> {
  numberRecordByE164: (e164: string | null, nurUnter?: { mandant: string }) => Promise<GespeicherteNummer | null>;
  aktiveNummerVon: (tenantId: string) => Promise<GespeicherteNummer | null>;
  aktiveNummern: () => Promise<GespeicherteNummer[]>;
  nummernsicht: (tenantId: string) => Promise<{ number: string | null; numberStatus: string; numberCountry: string | null }>;
  kaufbild: (tenantId: string) => Promise<Kaufbild>;
  nummerntauschKandidaten: () => Promise<GespeicherteNummer[]>;
  ersatzAnfordern: (eingabe: Ersatzeingabe) => Promise<Ersatz>;
  holdKandidaten: (grenze: { nowMs: number; maxAgeMs: number }) => Promise<GespeicherteNummer[]>;
}

export function macheNummernAblage({
  kundendaten,
  nummernSql,
  nummernkaufSql,
  bewachteAnrufe,
  numberHasActiveCall,
  withStoreLock,
  plattformBindungenLesen,
  eigenePlattformBindungenSchliessen,
}: Speicherzugang & Pick<PlattformNutzung, "plattformBindungenLesen" | "eigenePlattformBindungenSchliessen">): NummernAblage {
  const aktiveNummern = async () => nummernSql().alleNummern({ status: NUMBER_STATUS.ACTIVE });

  async function kaufbild(tenantId: string): Promise<Kaufbild> {
    const { felder } = await kundendaten.mandantSperreGelesen(tenantId);
    if (!felder) throw new Error(`Kaufstand nicht lesbar: tenant=${tenantId}`);
    return { ...(await nummernSql().nummernbildVon(tenantId)), tenants: [{ id: tenantId, ...felder }] };
  }

  return {
    numberRecordByE164: async (e164, nurUnter) => (e164 ? nummernSql().nummerZurRufnummer(e164, nurUnter) : null),
    aktiveNummerVon: async (tenantId) => findActiveNumber(await nummernSql().nummernbildVon(tenantId), tenantId),
    aktiveNummern,
    nummernsicht: async (tenantId) => {
      const bild = await nummernSql().nummernbildVon(tenantId);
      return {
        number: activeNumberFor(bild, tenantId),
        numberStatus: numberStatusFor(bild, tenantId),
        numberCountry: findActiveNumber(bild, tenantId)?.country ?? null,
      };
    },
    kaufbild,
    nummerntauschKandidaten: async () => {
      const aktive = (await aktiveNummern()).filter(({ e164, tenantId }) => !hatKaufbareVorwahl(e164) && tenantId !== BOOTSTRAP_TENANT_ID);
      const bilder: Kaufbild[] = [];
      for (const tenantId of new Set(aktive.map((nummer) => nummer.tenantId))) bilder.push(await kaufbild(tenantId));
      return nummerntauschKandidaten({
        numbers: bilder.flatMap((bild) => bild.numbers),
        provisioningJobs: bilder.flatMap((bild) => bild.provisioningJobs),
        tenants: bilder.flatMap((bild) => bild.tenants),
        platformNumberUse: await plattformBindungenLesen(),
      });
    },
    ersatzAnfordern: async (eingabe) => (await nummernkaufSql().ersatzAnfordern(eingabe)).ergebnis,
    registrierungEintragen: async (eingabe) => nummernSql().registrierungEintragen(eingabe),
    freigabeBild: async (tenantId) => {
      const platformNumberUse = await plattformBindungenLesen();
      return { ...(await nummernSql().nummernbildVon(tenantId)), platformNumberUse, calls: bewachteAnrufe() };
    },
    nummerBelegt: (e164) =>
      numberHasActiveCall(e164).then(
        (belegt) => belegt,
        () => true,
      ),
    nummerFreigeben: async ({ id: numberId, tenantId, e164 }) =>
      withStoreLock(async () => {
        await eigenePlattformBindungenSchliessen({ e164, tenantId });
        return nummernSql().nummerFreigeben({ tenantId, numberId });
      }),
    trunkBelegSetzen: async (eingabe) => nummernSql().trunkBelegSetzen(eingabe),
    trunkBelegLoeschen: async (eingabe) => nummernSql().trunkBelegLoeschen(eingabe),
    holdKandidaten: async (grenze) =>
      platformHoldEscalationCandidates(
        {
          calls: bewachteAnrufe(),
          platformNumberUse: await plattformBindungenLesen(),
          tenants: await kundendaten.mandantenSperren(),
          numbers: await aktiveNummern(),
        },
        grenze,
      ),
  };
}
