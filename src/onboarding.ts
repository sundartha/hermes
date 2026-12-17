import {
  beginProvisioning,
  activateNumber,
  attachNumberRegistration,
  markNumberElInboundTrunkBelegtImZustand as markNumberElInboundTrunkBelegt,
  failNumber,
  findNumber,
} from "./store.js";
import { monthlyCostCentsForProviderPrice } from "./telephony/provisioning-geo.ts";
import { BESTELLSTATUS } from "./begriffe/nummern-vergabe.ts";
import { NUMBER_STATUS } from "./begriffe/nummern.ts";
import { TRUNK_BELEG } from "./elevenlabs/inbound-trunk-beleg.ts";
import { assertKaufbareRufnummer, assertKaufbaresLand } from "./store.js";
import { fehlerText } from "./utils/fehler-text.ts";
import { jetztDatum } from "./utils/zeitquelle.ts";

type OnboardingState = Parameters<typeof beginProvisioning>[0] & Parameters<typeof activateNumber>[0];
type OnboardingNumber = ReturnType<typeof activateNumber>;
type ProviderPreis = Parameters<typeof monthlyCostCentsForProviderPrice>[0];

interface Kandidat {
  e164: string;
  price?: ProviderPreis;
}

interface Bestellung {
  status: string;
  e164: string | null;
  providerNumberId?: string;
}

interface OnboardingProvisioner {
  searchNumbers: (suche: { countryCode: string | undefined; type: string | undefined; limit: number }) => Promise<Kandidat[]>;
  orderNumber: (bestellung: {
    e164: string;
    connectionId: string | undefined;
    customerReference: string;
  }) => Promise<{ e164: string; providerNumberId: string }>;
  bestellungenZurReferenz: (referenz: string) => Promise<Bestellung[]>;
  releaseNumber: (providerNumberId: string) => Promise<unknown>;
}

interface OnboardingSipRegistrar {
  ensureRegistration: (nummer: { e164: string | null; numberId: string }) => Promise<{ phoneNumberId: string; angelegt: boolean }>;
}

interface TrunkNummer {
  id: string;
  e164: string;
  providerAgentPhoneNumberId: string;
}

interface OnboardingInboundTrunkSchreiber {
  ensureInboundTrunk: (number: TrunkNummer) => Promise<string>;
  zugangFp: string | null;
}

interface OnboardingLogger {
  log: (zeile: string) => void;
  warn: (zeile: string) => void;
}

interface OnboardingDeps {
  provisioner: OnboardingProvisioner;
  sipRegistrar?: OnboardingSipRegistrar | null | undefined;
  inboundTrunkSchreiber?: OnboardingInboundTrunkSchreiber | null | undefined;
  logger?: OnboardingLogger;
  sichern?: ((tenantId: string) => Promise<unknown>) | undefined;
}

type Sichern = () => Promise<unknown>;

interface ProvisionAuftrag {
  numberId: string;
  countryCode: string | undefined;
  connectionId?: string | undefined;
  type?: string | undefined;
}

const PROVISION_SEARCH_LIMIT = 10;

type Nummernsatz = NonNullable<ReturnType<typeof findNumber>>;

interface KaufKontext {
  state: OnboardingState;
  deps: OnboardingDeps;
  number: Nummernsatz;
}

const kundenreferenz = (numberId: string) => `hermes-${numberId}`;

const sichernFuer = ({ deps, number }: KaufKontext): Sichern => () => deps.sichern?.(number.tenantId) ?? Promise.resolve();

async function beginneBereitstellung(kontext: KaufKontext): Promise<void> {
  const { state, number } = kontext;
  if (number.status !== NUMBER_STATUS.REQUESTED) return;
  beginProvisioning(state, number.id);
  try {
    await sichernFuer(kontext)();
  } catch (err) {
    failNumber(state, number.id);
    throw err;
  }
}

async function bestelle(
  kontext: KaufKontext,
  { e164, connectionId }: { e164: string; connectionId: string | undefined },
) {
  const { state, deps, number } = kontext;
  try {
    return await deps.provisioner.orderNumber({ e164, connectionId, customerReference: kundenreferenz(number.id) });
  } catch (err) {
    if (Reflect.get(Object(err), "bestellungOffen") === true) throw err;
    failNumber(state, number.id);
    await sichereFailSoft(sichernFuer(kontext), deps.logger ?? console, number.id);
    throw err;
  }
}

export async function provisionNumber(
  state: OnboardingState,
  deps: OnboardingDeps,
  { numberId, countryCode, connectionId, type }: ProvisionAuftrag,
): Promise<OnboardingNumber> {
  const number = findNumber(state, numberId);
  if (!number) throw new Error(`provisionNumber: Nummer ${numberId} nicht gefunden`);
  const kontext: KaufKontext = { state, deps, number };

  await beginneBereitstellung(kontext);

  const bisher = await deps.provisioner.bestellungenZurReferenz(kundenreferenz(numberId));
  const erfolgreich = bisher.find((bestellung) => bestellung.status === BESTELLSTATUS.ERFOLG);
  if (erfolgreich?.e164 && erfolgreich.providerNumberId)
    return schliesseKaufAb(kontext, { e164: erfolgreich.e164, providerNumberId: erfolgreich.providerNumberId });
  if (bisher.some((bestellung) => bestellung.status === BESTELLSTATUS.OFFEN)) return number;

  const candidate = await findPurchasableNumber(state, numberId, {
    provisioner: deps.provisioner,
    countryCode,
    type,
  });
  const ordered = await bestelle(kontext, { e164: candidate.e164, connectionId });
  return schliesseKaufAb(kontext, ordered, candidate.price);
}

async function schliesseKaufAb(
  kontext: KaufKontext,
  gekauft: { e164: string; providerNumberId: string },
  price?: ProviderPreis,
): Promise<OnboardingNumber> {
  const { state, deps, number } = kontext;
  const { sipRegistrar, inboundTrunkSchreiber, logger = console } = deps;
  const activatedNumber = activateNumber(state, number.id, {
    e164: gekauft.e164,
    providerNumberId: gekauft.providerNumberId,
    monthlyCostCents: monthlyCostCentsForProviderPrice(price),
  });
  await sichereFailSoft(sichernFuer(kontext), logger, number.id);
  await registriereNummerFailSoft(state, activatedNumber, { sipRegistrar, logger });
  await schreibeInboundTrunkFailSoft(state, activatedNumber, { e164: gekauft.e164, inboundTrunkSchreiber, logger });
  return activatedNumber;
}

async function sichereFailSoft(sichern: Sichern, logger: OnboardingLogger, numberId: string) {
  try {
    await sichern();
  } catch (err) {
    logger.warn(`[nummern-sichern] FEHLGESCHLAGEN number=${numberId}: ${fehlerText(err)} - Stand bleibt im Speicher, die Wiederholung schreibt ihn`);
  }
}

async function registriereNummerFailSoft(
  state: OnboardingState,
  number: OnboardingNumber,
  { sipRegistrar, logger = console }: { sipRegistrar: OnboardingSipRegistrar | null | undefined; logger?: OnboardingLogger },
) {
  if (!sipRegistrar || number.providerAgentPhoneNumberId) return;
  try {
    const { phoneNumberId, angelegt } = await sipRegistrar.ensureRegistration({
      e164: number.e164,
      numberId: number.id,
    });
    attachNumberRegistration(state, number.id, phoneNumberId);
    logger.log(`[el-registrierung] number=${number.id} angelegt=${String(angelegt)}`);
  } catch (err) {
    logger.warn(
      `[el-registrierung] FEHLGESCHLAGEN number=${number.id}: ${fehlerText(err)} - DID bleibt nutzbar, Registrierung nachholbar`,
    );
  }
}

async function schreibeInboundTrunkFailSoft(
  state: OnboardingState,
  number: OnboardingNumber,
  {
    e164,
    inboundTrunkSchreiber,
    logger = console,
  }: {
    e164: string;
    inboundTrunkSchreiber: OnboardingInboundTrunkSchreiber | null | undefined;
    logger?: OnboardingLogger;
  },
) {
  const agentNummernId = number.providerAgentPhoneNumberId;
  if (!inboundTrunkSchreiber || !agentNummernId) return;
  try {
    const beleg = await inboundTrunkSchreiber.ensureInboundTrunk({
      id: number.id,
      e164,
      providerAgentPhoneNumberId: agentNummernId,
    });
    if (beleg === TRUNK_BELEG.BELEGT)
      markNumberElInboundTrunkBelegt(state, number.id, {
        nowIso: jetztDatum().toISOString(),
        zugangFp: inboundTrunkSchreiber.zugangFp,
      });
    logger.log(`[el-trunk] onboarding nummer_id=${number.id} beleg=${beleg}`);
  } catch {
    logger.warn(
      `[el-trunk] onboarding FEHLGESCHLAGEN nummer_id=${number.id} - DID bleibt nutzbar, Boot-Sweep prueft erneut`,
    );
  }
}

async function findPurchasableNumber(
  state: OnboardingState,
  numberId: string,
  {
    provisioner,
    countryCode,
    type,
  }: { provisioner: OnboardingProvisioner; countryCode: string | undefined; type: string | undefined },
) {
  try {
    assertKaufbaresLand(countryCode, "provisionNumber");
    const candidates = await provisioner.searchNumbers({
      countryCode,
      type,
      limit: PROVISION_SEARCH_LIMIT,
    });
    const candidate = candidates[0];
    if (!candidate)
      throw new Error(`provisionNumber: keine kaufbare Nummer fuer ${String(countryCode)} verfuegbar`);
    assertKaufbareRufnummer(candidate.e164, "provisionNumber");
    return candidate;
  } catch (err) {
    failNumber(state, numberId);
    throw err;
  }
}
