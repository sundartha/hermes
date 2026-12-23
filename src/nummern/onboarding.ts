import {
  activateNumber,
  attachNumberRegistration,
  markNumberElInboundTrunkBelegtImZustand as markNumberElInboundTrunkBelegt,
  failNumber,
  kaufAufgeben,
  setzeMonatspreis,
  findNumber,
} from "../store.js";
import { monthlyCostCentsForProviderPrice } from "./provisioning-geo.ts";
import { BESTELLSTATUS, KAUF_BESTELLUNGEN_JE_LAUF, kundenreferenz } from "../begriffe/nummern-vergabe.ts";
import { TRUNK_BELEG } from "../elevenlabs/inbound-trunk-beleg.ts";
import { assertKaufbareRufnummer, assertKaufbaresLand } from "../store.js";
import { fehlerText } from "../utils/fehler-text.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { zaehleNummernkaufAufgegeben } from "../utils/betriebsmessung.ts";

type OnboardingState = Parameters<typeof failNumber>[0] & Parameters<typeof activateNumber>[0];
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


const sichernFuer = ({ deps, number }: KaufKontext): Sichern => () => deps.sichern?.(number.tenantId) ?? Promise.resolve();

async function sichereVorBestellung(kontext: KaufKontext, { nochNieBestellt }: { nochNieBestellt: boolean }): Promise<void> {
  const { state, number } = kontext;
  try {
    await sichernFuer(kontext)();
  } catch (err) {
    if (nochNieBestellt) failNumber(state, number.id);
    throw err;
  }
}

const bestellungOffen = (err: unknown) => Reflect.get(Object(err), "bestellungOffen") === true;

async function gibKaufAuf(kontext: KaufKontext): Promise<never> {
  const { state, deps, number } = kontext;
  kaufAufgeben(state, number.id, jetztDatum().toISOString());
  zaehleNummernkaufAufgegeben();
  (deps.logger ?? console).log(`[nummernkauf-aufgegeben] number=${number.id}`);
  await sichereFailSoft(sichernFuer(kontext), deps.logger ?? console, number.id);
  throw new Error(
    `provisionNumber: Kauf aufgegeben nach ${String(KAUF_BESTELLUNGEN_JE_LAUF)} gescheiterten Bestellungen (${number.id})`,
  );
}

async function scheitereOhneAufgabe(kontext: KaufKontext, err: unknown): Promise<never> {
  const { state, deps, number } = kontext;
  failNumber(state, number.id);
  await sichereFailSoft(sichernFuer(kontext), deps.logger ?? console, number.id);
  throw err;
}

async function bestelleKandidat(kontext: KaufKontext, kandidat: Kandidat, connectionId: string | undefined) {
  const { deps, number } = kontext;
  try {
    return { bestellt: await deps.provisioner.orderNumber({ e164: kandidat.e164, connectionId, customerReference: kundenreferenz(number.id) }) };
  } catch (err) {
    if (bestellungOffen(err)) throw err;
    return { abgelehnt: err };
  }
}

async function merkePreisVorBestellung(kontext: KaufKontext, price: ProviderPreis): Promise<void> {
  setzeMonatspreis(kontext.state, kontext.number.id, monthlyCostCentsForProviderPrice(price));
  await sichernFuer(kontext)();
}

async function bestelleBisErfolg(
  kontext: KaufKontext,
  { kandidaten, connectionId, gescheitert }: { kandidaten: Kandidat[]; connectionId: string | undefined; gescheitert: number },
): Promise<OnboardingNumber> {
  let anzahl = gescheitert;
  let letzterFehler: unknown = new Error("provisionNumber: keine Bestellung moeglich");
  for (const kandidat of kandidaten) {
    pruefeKandidat(kontext, kandidat);
    await merkePreisVorBestellung(kontext, kandidat.price);
    const antwort = await bestelleKandidat(kontext, kandidat, connectionId);
    if (antwort.bestellt) return schliesseKaufAb(kontext, antwort.bestellt);
    letzterFehler = antwort.abgelehnt;
    anzahl += 1;
    if (anzahl >= KAUF_BESTELLUNGEN_JE_LAUF) return gibKaufAuf(kontext);
  }
  return scheitereOhneAufgabe(kontext, letzterFehler);
}

export async function provisionNumber(
  state: OnboardingState,
  deps: OnboardingDeps,
  { numberId, countryCode, connectionId, type }: ProvisionAuftrag,
): Promise<OnboardingNumber> {
  const number = findNumber(state, numberId);
  if (!number) throw new Error(`provisionNumber: Nummer ${numberId} nicht gefunden`);
  const kontext: KaufKontext = { state, deps, number };

  const bisher = await deps.provisioner.bestellungenZurReferenz(kundenreferenz(numberId));
  const erfolgreich = bisher.find((bestellung) => bestellung.status === BESTELLSTATUS.ERFOLG);
  if (erfolgreich?.e164 && erfolgreich.providerNumberId)
    return schliesseKaufAb(kontext, { e164: erfolgreich.e164, providerNumberId: erfolgreich.providerNumberId });
  if (bisher.some((bestellung) => bestellung.status === BESTELLSTATUS.OFFEN)) return number;

  const gescheitert = bisher.filter((bestellung) => bestellung.status === BESTELLSTATUS.GESCHEITERT);
  if (gescheitert.length >= KAUF_BESTELLUNGEN_JE_LAUF) return gibKaufAuf(kontext);

  await sichereVorBestellung(kontext, { nochNieBestellt: bisher.length === 0 });
  const kandidaten = await sucheKandidaten(state, numberId, { provisioner: deps.provisioner, countryCode, type });
  const versucht = new Set(gescheitert.map((bestellung) => bestellung.e164));
  return bestelleBisErfolg(kontext, {
    kandidaten: [...kandidaten.filter((kandidat) => !versucht.has(kandidat.e164)), ...kandidaten.filter((kandidat) => versucht.has(kandidat.e164))],
    connectionId,
    gescheitert: gescheitert.length,
  });
}

async function schliesseKaufAb(
  kontext: KaufKontext,
  gekauft: { e164: string; providerNumberId: string },
): Promise<OnboardingNumber> {
  const { state, deps, number } = kontext;
  const { sipRegistrar, inboundTrunkSchreiber, logger = console } = deps;
  const activatedNumber = activateNumber(state, number.id, {
    e164: gekauft.e164,
    providerNumberId: gekauft.providerNumberId,
  });
  await sichereFailSoft(sichernFuer(kontext), logger, number.id);
  await registriereNummerFailSoft(state, activatedNumber, { sipRegistrar, logger });
  if (activatedNumber.providerAgentPhoneNumberId) await sichereFailSoft(sichernFuer(kontext), logger, number.id);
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

function pruefeKandidat(kontext: KaufKontext, kandidat: Kandidat): void {
  try {
    assertKaufbareRufnummer(kandidat.e164, "provisionNumber");
  } catch (err) {
    failNumber(kontext.state, kontext.number.id);
    throw err;
  }
}

async function sucheKandidaten(
  state: OnboardingState,
  numberId: string,
  {
    provisioner,
    countryCode,
    type,
  }: { provisioner: OnboardingProvisioner; countryCode: string | undefined; type: string | undefined },
): Promise<Kandidat[]> {
  try {
    assertKaufbaresLand(countryCode, "provisionNumber");
    const candidates = await provisioner.searchNumbers({
      countryCode,
      type,
      limit: PROVISION_SEARCH_LIMIT,
    });
    if (candidates.length === 0)
      throw new Error(`provisionNumber: keine kaufbare Nummer fuer ${String(countryCode)} verfuegbar`);
    return candidates;
  } catch (err) {
    failNumber(state, numberId);
    throw err;
  }
}
