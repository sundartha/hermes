import {
  BOOTSTRAP_TENANT_ID,
  NUMBER_STATUS,
  TENANT_STATUS,
  hatKaufbareVorwahl,
  type Freigabebild,
  type Freigabespeicher,
  type GespeicherteNummer,
  type Mandant,
} from "../begriffe/eingang.ts";
import type { ErsatzAnfordern } from "./ersatz-anfordern.ts";
import type { NummernLesen } from "./nummern-lesen.ts";
import type { NummernSchreiben } from "./nummern-schreiben.ts";
import type { PlattformNutzung } from "./plattform-nutzung.ts";
import {
  activeNumberFor,
  findActiveNumber,
  numberStatusFor,
  nummerntauschKandidaten,
  platformHoldEscalationCandidates,
  type Kaufbild,
} from "./nummern-regeln.ts";
import { startnummer } from "./nummernkauf-regeln.ts";

interface Kundenabfragen {
  mandantSperreGelesen: (tenantId: string) => Promise<{ felder: Omit<Mandant, "id"> | null }>;
  mandantenSperren: () => Promise<Mandant[]>;
}

export interface Speicherzugang {
  kundendaten: Kundenabfragen;
  bewachteAnrufe: () => Freigabebild["calls"];
  numberHasActiveCall: (e164: string | null) => Promise<boolean>;
  withStoreLock: <T>(arbeit: () => Promise<T>) => Promise<T>;
}

type Abfragen = Pick<PlattformNutzung, "plattformBindungenLesen" | "eigenePlattformBindungenSchliessen"> &
  ErsatzAnfordern & { lesen: NummernLesen; schreiben: NummernSchreiben };

type Startnummer = [e164: string, tenantId: string, provider?: string];

export interface NummernAblage
  extends Freigabespeicher,
    ErsatzAnfordern,
    Pick<NummernLesen, "nummernbildVon" | "alleNummern" | "aktiveNummerVorhanden" | "nummernVorhanden" | "startBestand">,
    Pick<NummernSchreiben, "registrierungEintragen" | "trunkBelegSetzen" | "trunkBelegLoeschen" | "ersatzSpurEintragen" | "ersatzSpurEntfernen"> {
  numberRecordByE164: (e164: string | null, nurUnter?: { mandant: string }) => Promise<GespeicherteNummer | null>;
  aktiveNummerVon: (tenantId: string) => Promise<GespeicherteNummer | null>;
  aktiveNummern: () => Promise<GespeicherteNummer[]>;
  nummernsicht: (tenantId: string) => Promise<{ number: string | null; numberStatus: string; numberCountry: string | null }>;
  kaufbild: (tenantId: string) => Promise<Kaufbild>;
  nummerntauschKandidaten: () => Promise<GespeicherteNummer[]>;
  holdKandidaten: (grenze: { nowMs: number; maxAgeMs: number }) => Promise<GespeicherteNummer[]>;
  seedBootstrapNumber: (...nummer: Startnummer) => Promise<void>;
  bootstrapTenant: (...nummer: Startnummer) => Promise<void>;
}

export function macheNummernAblage({
  kundendaten,
  lesen,
  schreiben,
  ersatzAnfordern,
  bewachteAnrufe,
  numberHasActiveCall,
  withStoreLock,
  plattformBindungenLesen,
  eigenePlattformBindungenSchliessen,
}: Speicherzugang & Abfragen): NummernAblage {
  const aktiveNummern = () => lesen.alleNummern({ status: NUMBER_STATUS.ACTIVE });

  async function kaufbild(tenantId: string): Promise<Kaufbild> {
    const { felder } = await kundendaten.mandantSperreGelesen(tenantId);
    if (!felder) throw new Error(`Kaufstand nicht lesbar: tenant=${tenantId}`);
    return { ...(await lesen.nummernbildVon(tenantId)), tenants: [{ id: tenantId, ...felder }] };
  }

  const startnummerEintragen = async ([e164, tenantId, provider]: Startnummer, mandant?: Pick<Mandant, "id" | "status">) => {
    await schreiben.startnummerAnlegen({ tenantId, number: startnummer(e164, { tenantId, provider }), mandant });
  };

  return {
    nummernbildVon: lesen.nummernbildVon,
    alleNummern: lesen.alleNummern,
    aktiveNummerVorhanden: lesen.aktiveNummerVorhanden,
    nummernVorhanden: lesen.nummernVorhanden,
    startBestand: lesen.startBestand,
    ersatzSpurEintragen: schreiben.ersatzSpurEintragen,
    ersatzSpurEntfernen: schreiben.ersatzSpurEntfernen,
    seedBootstrapNumber: (...nummer) => startnummerEintragen(nummer),
    bootstrapTenant: (...nummer) => startnummerEintragen(nummer, { id: nummer[1], status: TENANT_STATUS.ACTIVE }),
    numberRecordByE164: async (e164, nurUnter) => (e164 ? lesen.nummerZurRufnummer(e164, nurUnter) : null),
    aktiveNummerVon: async (tenantId) => findActiveNumber(await lesen.nummernbildVon(tenantId), tenantId),
    aktiveNummern,
    nummernsicht: async (tenantId) => {
      const bild = await lesen.nummernbildVon(tenantId);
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
    ersatzAnfordern,
    registrierungEintragen: schreiben.registrierungEintragen,
    freigabeBild: async (tenantId) => {
      const platformNumberUse = await plattformBindungenLesen();
      return { ...(await lesen.nummernbildVon(tenantId)), platformNumberUse, calls: bewachteAnrufe() };
    },
    nummerBelegt: (e164) =>
      numberHasActiveCall(e164).then(
        (belegt) => belegt,
        () => true,
      ),
    nummerFreigeben: async ({ id: numberId, tenantId, e164 }) =>
      withStoreLock(async () => {
        await eigenePlattformBindungenSchliessen({ e164, tenantId });
        return schreiben.nummerFreigeben({ tenantId, numberId });
      }),
    trunkBelegSetzen: schreiben.trunkBelegSetzen,
    trunkBelegLoeschen: schreiben.trunkBelegLoeschen,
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
