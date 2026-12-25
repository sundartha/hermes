import { AUSWEICHZEILE } from "../begriffe/rufnummern.ts";
import { monthlyCostCentsForProviderPrice } from "./provisioning-geo.ts";
import { BESTELLSTATUS, KAUF_BESTELLUNGEN_JE_LAUF, kundenreferenz } from "../begriffe/nummern-vergabe.ts";
import { TRUNK_BELEG } from "./inbound-trunk-beleg.ts";
import { assertKaufbareRufnummer, assertKaufbaresLand } from "../store.js";
import { fehlerText } from "../utils/fehler-text.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { zaehleNummernkaufAufgegeben } from "../utils/betriebsmessung.ts";

export interface KaufNummer {
  id: string;
  tenantId: string;
  status: string;
  e164: string | null;
  country?: string | undefined;
  providerNumberId?: string | null;
  providerAgentPhoneNumberId?: string | null;
  monthlyCostCents?: number;
}

interface Ziel {
  tenantId: string;
  numberId: string;
}

export interface KaufSchreiben {
  preisMerken: (eingabe: Ziel & { lauf: string; cents: number | null; land: string }) => Promise<KaufNummer | null>;
  nummerAktivieren: (eingabe: Ziel & { e164: string; providerNumberId: string }) => Promise<KaufNummer>;
  nummerScheitern: (eingabe: Ziel & { lauf: string; aufgegebenAm: string | null }) => Promise<KaufNummer | null>;
  registrierungEintragen: (eingabe: Ziel & { phoneNumberId: string }) => Promise<KaufNummer>;
  trunkBelegSetzen: (eingabe: Ziel & { nowIso: string; zugangFp: string | null }) => Promise<unknown>;
}

export interface KaufErgebnis {
  number: KaufNummer;
  registrierungOffen: boolean;
}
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
    freigabe?: string;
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
}

interface ProvisionAuftrag {
  number: KaufNummer;
  lauf: string;
  countryCode: string | undefined;
  connectionId?: string | undefined;
  type?: string | undefined;
  freigabe?: string | undefined;
}

const PROVISION_SEARCH_LIMIT = 10;

interface Einrichtung {
  nummernkauf: KaufSchreiben;
  deps: OnboardingDeps;
  number: KaufNummer;
}

interface KaufKontext extends Einrichtung {
  lauf: string;
  freigabe?: string | undefined;
}

const zielVon = ({ number }: Einrichtung): Ziel => ({ tenantId: number.tenantId, numberId: number.id });

async function scheitere(kontext: KaufKontext, fehler: unknown, aufgegebenAm: string | null = null): Promise<boolean> {
  const { nummernkauf, deps, number, lauf } = kontext;
  try {
    return Boolean(await nummernkauf.nummerScheitern({ ...zielVon(kontext), lauf, aufgegebenAm }));
  } catch (err) {
    (deps.logger ?? console).warn(
      `[nummern-sichern] FEHLGESCHLAGEN number=${number.id}: ${fehlerText(err)} - Nummer bleibt provisioning, der naechste Lauf nimmt sie auf (Kauffehler: ${fehlerText(fehler)})`,
    );
    return false;
  }
}

const bestellungOffen = (err: unknown) => Reflect.get(Object(err), "bestellungOffen") === true;

async function gibKaufAuf(kontext: KaufKontext): Promise<never> {
  const { deps, number } = kontext;
  const aufgabe = new Error(
    `provisionNumber: Kauf aufgegeben nach ${String(KAUF_BESTELLUNGEN_JE_LAUF)} gescheiterten Bestellungen (${number.id})`,
  );
  if (await scheitere(kontext, aufgabe, jetztDatum().toISOString())) {
    zaehleNummernkaufAufgegeben();
    (deps.logger ?? console).log(`[nummernkauf-aufgegeben] number=${number.id}`);
  }
  throw aufgabe;
}

async function scheitereOhneAufgabe(kontext: KaufKontext, err: unknown): Promise<never> {
  await scheitere(kontext, err);
  throw err;
}

async function bestelleKandidat(kontext: KaufKontext, kandidat: Kandidat, connectionId: string | undefined) {
  const { deps, number } = kontext;
  try {
    const { freigabe } = kontext;
    return {
      bestellt: await deps.provisioner.orderNumber({
        e164: kandidat.e164,
        connectionId,
        customerReference: kundenreferenz(number.id),
        ...(freigabe && { freigabe }),
      }),
    };
  } catch (err) {
    if (bestellungOffen(err)) throw err;
    return { abgelehnt: err };
  }
}

async function merkePreisVorBestellung(kontext: KaufKontext, price: ProviderPreis, land: string): Promise<boolean> {
  const cents = monthlyCostCentsForProviderPrice(price);
  return Boolean(await kontext.nummernkauf.preisMerken({ ...zielVon(kontext), lauf: kontext.lauf, cents, land }));
}

async function bestelleBisErfolg(
  kontext: KaufKontext,
  { kandidaten, land, connectionId, gescheitert }: { kandidaten: Kandidat[]; land: string; connectionId: string | undefined; gescheitert: number },
): Promise<KaufErgebnis> {
  let anzahl = gescheitert;
  let letzterFehler: unknown = new Error("provisionNumber: keine Bestellung moeglich");
  for (const kandidat of kandidaten) {
    await pruefeKandidat(kontext, kandidat);
    if (!(await merkePreisVorBestellung(kontext, kandidat.price, land))) return unveraendert(kontext.number);
    const antwort = await bestelleKandidat(kontext, kandidat, connectionId);
    if (antwort.bestellt) return schliesseKaufAb(kontext, antwort.bestellt);
    letzterFehler = antwort.abgelehnt;
    anzahl += 1;
    if (anzahl >= KAUF_BESTELLUNGEN_JE_LAUF) return gibKaufAuf(kontext);
  }
  return scheitereOhneAufgabe(kontext, letzterFehler);
}

export async function provisionNumber(
  nummernkauf: KaufSchreiben,
  deps: OnboardingDeps,
  { number, lauf, countryCode, connectionId, type, freigabe }: ProvisionAuftrag,
): Promise<KaufErgebnis> {
  const kontext: KaufKontext = { nummernkauf, deps, number, lauf, freigabe };
  const referenz = kundenreferenz(number.id);

  const bisher = await deps.provisioner.bestellungenZurReferenz(referenz);
  const erfolgreich = bisher.find((bestellung) => bestellung.status === BESTELLSTATUS.ERFOLG);
  if (erfolgreich?.e164 && erfolgreich.providerNumberId)
    return schliesseKaufAb(kontext, { e164: erfolgreich.e164, providerNumberId: erfolgreich.providerNumberId });
  if (bisher.some((bestellung) => bestellung.status === BESTELLSTATUS.OFFEN)) return unveraendert(number);

  const gescheitert = bisher.filter((bestellung) => bestellung.status === BESTELLSTATUS.GESCHEITERT);
  if (gescheitert.length >= KAUF_BESTELLUNGEN_JE_LAUF) return gibKaufAuf(kontext);

  const { kandidaten, land, freigabe: kaufFreigabe } = await sucheKandidaten(kontext, { countryCode, type });
  kontext.freigabe = kaufFreigabe;
  const versucht = new Set(gescheitert.map((bestellung) => bestellung.e164));
  return bestelleBisErfolg(kontext, {
    kandidaten: [...kandidaten.filter((kandidat) => !versucht.has(kandidat.e164)), ...kandidaten.filter((kandidat) => versucht.has(kandidat.e164))],
    land,
    connectionId,
    gescheitert: gescheitert.length,
  });
}

async function schliesseKaufAb(
  kontext: KaufKontext,
  gekauft: { e164: string; providerNumberId: string },
): Promise<KaufErgebnis> {
  const aktiv = await kontext.nummernkauf.nummerAktivieren({ ...zielVon(kontext), ...gekauft });
  return richteNummerEin(kontext.nummernkauf, kontext.deps, aktiv);
}

const unveraendert = (number: KaufNummer): KaufErgebnis => ({ number, registrierungOffen: false });

export async function richteNummerEin(
  nummernkauf: KaufSchreiben,
  deps: OnboardingDeps,
  number: KaufNummer,
): Promise<KaufErgebnis> {
  const einrichtung: Einrichtung = { nummernkauf, deps, number };
  const { agentNummernId, ...ergebnis } = await registriereNummerFailSoft(einrichtung);
  await schreibeInboundTrunkFailSoft({ ...einrichtung, number: ergebnis.number }, agentNummernId);
  return ergebnis;
}

async function registriereNummerFailSoft(einrichtung: Einrichtung): Promise<KaufErgebnis & { agentNummernId: string | null }> {
  const { nummernkauf, deps, number } = einrichtung;
  const { sipRegistrar, logger = console } = deps;
  const bisher = { ...unveraendert(number), agentNummernId: number.providerAgentPhoneNumberId ?? null };
  if (!sipRegistrar || number.providerAgentPhoneNumberId) return bisher;
  let angemeldet: { phoneNumberId: string; angelegt: boolean } | null = null;
  try {
    angemeldet = await sipRegistrar.ensureRegistration({ e164: number.e164, numberId: number.id });
    const registriert = await nummernkauf.registrierungEintragen({ ...zielVon(einrichtung), phoneNumberId: angemeldet.phoneNumberId });
    logger.log(`[el-registrierung] number=${number.id} angelegt=${String(angemeldet.angelegt)}`);
    return { number: registriert, registrierungOffen: false, agentNummernId: registriert.providerAgentPhoneNumberId ?? null };
  } catch (err) {
    logger.warn(
      `[el-registrierung] FEHLGESCHLAGEN number=${number.id}: ${fehlerText(err)} - DID bleibt nutzbar, Registrierung nachholbar`,
    );
    if (!angemeldet) return bisher;
    return { number, registrierungOffen: true, agentNummernId: angemeldet.phoneNumberId };
  }
}

async function schreibeInboundTrunkFailSoft(einrichtung: Einrichtung, agentNummernId: string | null): Promise<void> {
  const { nummernkauf, deps, number } = einrichtung;
  const { inboundTrunkSchreiber, logger = console } = deps;
  if (!inboundTrunkSchreiber || !agentNummernId || !number.e164) return;
  try {
    const beleg = await inboundTrunkSchreiber.ensureInboundTrunk({
      id: number.id,
      e164: number.e164,
      providerAgentPhoneNumberId: agentNummernId,
    });
    if (beleg === TRUNK_BELEG.BELEGT)
      await nummernkauf.trunkBelegSetzen({
        ...zielVon(einrichtung),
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

async function pruefeKandidat(kontext: KaufKontext, kandidat: Kandidat): Promise<void> {
  try {
    assertKaufbareRufnummer(kandidat.e164, "provisionNumber");
  } catch (err) {
    await scheitereOhneAufgabe(kontext, err);
  }
}

async function sucheKandidaten(
  kontext: KaufKontext,
  { countryCode, type }: { countryCode: string | undefined; type: string | undefined },
): Promise<{ kandidaten: Kandidat[]; land: string; freigabe: string | undefined }> {
  try {
    assertKaufbaresLand(countryCode, "provisionNumber");
    const suche = (land: string | undefined, nummernart: string | undefined) =>
      kontext.deps.provisioner.searchNumbers({ countryCode: land, type: nummernart, limit: PROVISION_SEARCH_LIMIT });
    const eigene = await suche(countryCode, type);
    if (eigene.length > 0) return { kandidaten: eigene, land: String(countryCode), freigabe: kontext.freigabe };
    if (countryCode === AUSWEICHZEILE.land) throw new Error(`provisionNumber: keine kaufbare Nummer fuer ${AUSWEICHZEILE.land} verfuegbar`);
    const ausweich = await suche(AUSWEICHZEILE.land, AUSWEICHZEILE.nummernart);
    if (ausweich.length === 0) throw new Error(`provisionNumber: keine kaufbare Nummer fuer ${AUSWEICHZEILE.land} verfuegbar`);
    return { kandidaten: ausweich, land: AUSWEICHZEILE.land, freigabe: AUSWEICHZEILE.freigabe };
  } catch (err) {
    return scheitereOhneAufgabe(kontext, err);
  }
}
