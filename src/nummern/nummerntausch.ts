import { randomUUID } from "node:crypto";
import { provisionNumber } from "./onboarding.ts";
import { kaufeUnterAnspruch, type Nummernkauf } from "./provisioning.ts";
import { searchParamsForCountry } from "./provisioning-geo.ts";
import { elevenlabsNummern } from "./nummern-port.ts";
import { performNumberRelease } from "./release-reconcile.ts";
import { TAUSCH_ERGEBNIS, NUMBER_STATUS, speicherBereiche } from "../store/eingang.js";
import type { GespeicherteNummer } from "../begriffe/eingang.ts";
import type { Ergebnis } from "../utils/eingang.ts";

type Anspruch = Ergebnis<{ number: GespeicherteNummer; purchase: boolean }>;

interface NummernBereich {
  nummerntauschKandidaten: () => Promise<GespeicherteNummer[]>;
  ersatzAnfordern: (eingabe: {
    tenantId: string;
    oldNumberId: string;
    lauf: string;
  }) => Promise<Anspruch>;
  registrierungEintragen: (eingabe: {
    tenantId: string;
    numberId: string;
    phoneNumberId: string;
  }) => Promise<GespeicherteNummer>;
}

interface Bereiche {
  nummern: NummernBereich;
  nummernkauf: Nummernkauf & {
    nummernbild: (tenantId: string) => Promise<{ numbers: GespeicherteNummer[] }>;
  };
}

type Ausgang = (typeof TAUSCH_ERGEBNIS)[keyof typeof TAUSCH_ERGEBNIS];
type SipRegistrar = NonNullable<ProvisionDeps["sipRegistrar"]>;
type NummernPort = ReturnType<typeof elevenlabsNummern>;
type Konfiguration = Parameters<NummernPort["sipRegistrarWennAktiv"]>[0] &
  Parameters<NummernPort["inboundTrunkSchreiberWennErlaubt"]>[0] & {
    provisioning: { provisioningEnabled: boolean };
  };
type ProvisionDeps = Parameters<typeof provisionNumber>[1];
type FreigabeDeps = Parameters<typeof performNumberRelease>[0];
type Speicher = FreigabeDeps["store"];

interface Logger {
  log: (zeile: string) => void;
  warn: (zeile: string) => void;
  error: (zeile: string) => void;
}

type Deps = ProvisionDeps &
  Pick<FreigabeDeps, "provisioner" | "sipRegistrar"> & {
    logger: Logger;
    audit?: FreigabeDeps["audit"] | undefined;
  };

interface Kontext {
  store: Speicher;
  bereiche: Bereiche;
  config: Konfiguration;
  deps: Deps;
}

interface Eintrag {
  tenantId: string;
  alt: GespeicherteNummer;
  neu: GespeicherteNummer | null;
  ergebnis: string;
}

const LOG_PREFIX = "[nummerntausch]";
const BESTAND_PREFIX = "[kundennummern]";
const ENDUNG_STELLEN = 4;
const UNBEKANNT = "-";
const TAUSCH_ACTOR = "system:nummerntausch";

function endung(e164: string | null | undefined): string {
  return e164 ? `…${e164.slice(-ENDUNG_STELLEN)}` : UNBEKANNT;
}

function logge(logger: Logger, { tenantId, alt, neu, ergebnis }: Eintrag): void {
  logger.log(
    `${LOG_PREFIX} tenant=${tenantId} alt=${endung(alt.e164)} neu=${endung(neu?.e164)} ergebnis=${ergebnis}`,
  );
}

async function fordereErsatzAn({ bereiche }: Kontext, alt: GespeicherteNummer, lauf: string): Promise<Anspruch> {
  return bereiche.nummern.ersatzAnfordern({
    tenantId: alt.tenantId,
    oldNumberId: alt.id,
    lauf,
  });
}

async function kaufeErsatz(
  { bereiche, deps }: Kontext,
  number: GespeicherteNummer,
  lauf: string,
): Promise<{ ergebnis: Ausgang; number: GespeicherteNummer }> {
  const gescheitert = { ergebnis: TAUSCH_ERGEBNIS.KAUF_FEHLGESCHLAGEN, number };
  try {
    const eingabe = { tenantId: number.tenantId, numberId: number.id, lauf };
    const gekauft = await kaufeUnterAnspruch(bereiche.nummernkauf, eingabe, () =>
      provisionNumber(bereiche.nummernkauf, deps, { number, lauf, ...searchParamsForCountry(number.country) }),
    );
    if ("skipped" in gekauft || gekauft.number.status !== NUMBER_STATUS.ACTIVE) return gescheitert;
    return { ergebnis: TAUSCH_ERGEBNIS.ERSATZ_AKTIV, number: gekauft.number };
  } catch (err) {
    deps.logger.error(
      `${LOG_PREFIX} Kauf fehlgeschlagen number=${number.id}: ${String(Reflect.get(Object(err), "message"))}`,
    );
    return gescheitert;
  }
}

async function sichereRegistrierung(
  { bereiche, deps }: Kontext,
  sipRegistrar: SipRegistrar,
  number: GespeicherteNummer,
): Promise<Ausgang> {
  try {
    const { phoneNumberId } = await sipRegistrar.ensureRegistration({
      e164: number.e164,
      numberId: number.id,
    });
    await bereiche.nummern.registrierungEintragen({
      tenantId: number.tenantId,
      numberId: number.id,
      phoneNumberId,
    });
    return TAUSCH_ERGEBNIS.ERSATZ_AKTIV;
  } catch (err) {
    deps.logger.error(
      `${LOG_PREFIX} Registrierung fehlgeschlagen number=${number.id}: ${String(Reflect.get(Object(err), "message"))}`,
    );
    return TAUSCH_ERGEBNIS.REGISTRIERUNG_FEHLGESCHLAGEN;
  }
}

async function pruefeRegistrierung(
  kontext: Kontext,
  number: GespeicherteNummer,
  ergebnis: Ausgang,
): Promise<Ausgang> {
  if (ergebnis !== TAUSCH_ERGEBNIS.ERSATZ_AKTIV) return ergebnis;
  if (number.providerAgentPhoneNumberId) return ergebnis;
  const { sipRegistrar } = kontext.deps;
  if (!sipRegistrar) return TAUSCH_ERGEBNIS.REGISTRIERUNG_FEHLGESCHLAGEN;
  return sichereRegistrierung(kontext, sipRegistrar, number);
}

async function ersatzBereit({ bereiche, deps }: Kontext, neu: GespeicherteNummer): Promise<boolean> {
  try {
    const { numbers } = await bereiche.nummernkauf.nummernbild(neu.tenantId);
    const frisch = numbers.find((number) => number.id === neu.id);
    return frisch?.status === NUMBER_STATUS.ACTIVE && Boolean(frisch.providerAgentPhoneNumberId);
  } catch (err) {
    deps.logger.error(
      `${LOG_PREFIX} Ersatz nicht lesbar number=${neu.id}: ${String(Reflect.get(Object(err), "message"))}`,
    );
    return false;
  }
}

async function gibAlteNummerFrei(kontext: Kontext, alt: GespeicherteNummer, neu: GespeicherteNummer): Promise<Ausgang> {
  const { store, deps } = kontext;
  if (!deps.audit) {
    deps.logger.warn(
      `${LOG_PREFIX} keine Audit-Senke - alte Nummer ${alt.id} wird nicht freigegeben`,
    );
    return TAUSCH_ERGEBNIS.ERSATZ_AKTIV;
  }
  if (!(await ersatzBereit(kontext, neu))) return TAUSCH_ERGEBNIS.FREIGABE_FEHLGESCHLAGEN;
  const freigegeben = await performNumberRelease({
    store,
    provisioner: deps.provisioner,
    audit: deps.audit,
    logger: deps.logger,
    actor: TAUSCH_ACTOR,
    number: alt,
    sipRegistrar: deps.sipRegistrar,
  });
  return freigegeben ? TAUSCH_ERGEBNIS.GETAUSCHT : TAUSCH_ERGEBNIS.FREIGABE_FEHLGESCHLAGEN;
}

async function tausche(
  kontext: Kontext,
  alt: GespeicherteNummer,
): Promise<Pick<Eintrag, "ergebnis"> & { neu?: GespeicherteNummer }> {
  const lauf = randomUUID();
  const anspruch = await fordereErsatzAn(kontext, alt, lauf);
  if (!anspruch.ok) return { ergebnis: anspruch.fehler };
  const { purchase } = anspruch.wert;
  const { ergebnis: gekauft, number } = purchase
    ? await kaufeErsatz(kontext, anspruch.wert.number, lauf)
    : { ergebnis: TAUSCH_ERGEBNIS.ERSATZ_AKTIV, number: anspruch.wert.number };
  const registriert = await pruefeRegistrierung(kontext, number, gekauft);
  const ergebnis =
    registriert === TAUSCH_ERGEBNIS.ERSATZ_AKTIV
      ? await gibAlteNummerFrei(kontext, alt, number)
      : registriert;
  return { ergebnis, neu: number };
}

async function tauscheEinen(kontext: Kontext, alt: GespeicherteNummer): Promise<Eintrag> {
  const { config, deps } = kontext;
  const eintrag: Eintrag = {
    tenantId: alt.tenantId,
    alt,
    neu: null,
    ergebnis: TAUSCH_ERGEBNIS.KAUF_FEHLGESCHLAGEN,
  };
  try {
    if (config.provisioning.provisioningEnabled)
      Object.assign(eintrag, await tausche(kontext, alt));
    else eintrag.ergebnis = TAUSCH_ERGEBNIS.DRY_RUN;
  } catch (err) {
    deps.logger.error(
      `${LOG_PREFIX} Fehler tenant=${alt.tenantId}: ${String(Reflect.get(Object(err), "message"))}`,
    );
  }
  logge(deps.logger, eintrag);
  return eintrag;
}

interface Optionen {
  store: Speicher;
  config: Konfiguration;
  numberProvisioning: () => Deps["provisioner"];
  sipRegistrar?: Deps["sipRegistrar"];
  inboundTrunkSchreiber?: Deps["inboundTrunkSchreiber"];
  audit?: Deps["audit"];
  logger?: Logger;
}

export async function runNummerntausch({
  store,
  config,
  numberProvisioning,
  sipRegistrar = elevenlabsNummern().sipRegistrarWennAktiv(config),
  inboundTrunkSchreiber = elevenlabsNummern().inboundTrunkSchreiberWennErlaubt(config),
  audit,
  logger = console,
}: Optionen): Promise<Eintrag[]> {
  const deps = {
    provisioner: numberProvisioning(),
    sipRegistrar,
    inboundTrunkSchreiber,
    audit,
    logger,
  };
  const bereiche: Bereiche = speicherBereiche(store);
  const kandidaten = await bereiche.nummern.nummerntauschKandidaten();
  logger.log(`${BESTAND_PREFIX} aktive_ausserhalb_plus1=${String(kandidaten.length)}`);
  const ergebnisse: Eintrag[] = [];
  for (const alt of kandidaten)
    ergebnisse.push(await tauscheEinen({ store, bereiche, config, deps }, alt));
  return ergebnisse;
}
