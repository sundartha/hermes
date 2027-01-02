import { HTTP_NOT_FOUND, hoechstensGleichzeitig } from "../utils/eingang.ts";
import { isDeepStrictEqual } from "node:util";
import {
  e164Endung,
  inboundElAccessDefects,
  istNichtLeererString,
  traegtTrunkBeleg,
  zugangsFingerabdruck,
  type GespeicherteNummer,
  type RegistrierteNummer,
} from "../begriffe/eingang.ts";
import { hatUnserenAusgang, type Ausgang } from "./ausgangs-trunk.ts";

interface Trunk {
  has_auth_credentials?: unknown;
  username?: unknown;
  allowed_numbers?: unknown;
  wait_for_ack?: unknown;
}

interface Registrierung {
  inbound_trunk?: Trunk | null;
  outbound_trunk?: Ausgang | null;
  assigned_agent?: { agent_id?: unknown } | null;
  phone_number?: unknown;
  [schluessel: string]: unknown;
}

type PruefbareNummer = GespeicherteNummer & RegistrierteNummer;

interface Soll {
  sipUser: unknown;
  agentId: unknown;
}

interface Abruf {
  beleg: string;
  registrierung: Registrierung | null;
}

interface ElRead {
  fetchPhoneNumber: (
    phoneNumberId: string,
    optionen?: { timeoutMs: number },
  ) => Promise<Registrierung | null>;
  listPhoneNumbers: () => Promise<Registrierung[]>;
}

interface Lauf {
  liste: Map<string, Registrierung>;
  zugangFp: string | null;
  schreibe: (number: PruefbareNummer, beleg: string) => Promise<void>;
}

interface SweepErgebnis {
  endung: string;
  ergebnis: string;
  repariert?: boolean;
  ohneAusgang?: boolean;
}

interface Logger {
  log: (zeile: string) => void;
}

interface Reparatur {
  ensureInboundTrunk: (number: RegistrierteNummer, gelesenerEingang?: Trunk | null) => Promise<string>;
  schreibeAusgang?: (number: RegistrierteNummer) => Promise<boolean>;
}

interface Store {
  aktiveNummern: () => Promise<GespeicherteNummer[]>;
  trunkBelegSetzen: (eingabe: {
    tenantId: string;
    numberId: string;
    nowIso: string;
    zugangFp: string | null;
  }) => Promise<unknown>;
  trunkBelegLoeschen: (eingabe: { tenantId: string; numberId: string }) => Promise<unknown>;
}

interface SweepConfig {
  voice: {
    elevenLabsInbound: {
      sipUser: string | undefined;
      sipPassword: string | undefined;
      initWebhookToken: string | undefined;
    };
    elevenLabsOutbound: {
      apiKey?: unknown;
      agentId?: unknown;
      trunkBenutzer?: string | undefined;
      trunkPasswort?: string | undefined;
    };
  };
}

export const TRUNK_ABRUF_FRIST_MS = 10000;
export const SWEEP_PARALLEL = 2;
export const SONDE_MAX_ENDUNGEN = 10;
const LOG_PRAEFIX = "[el-trunk]";
const SWEEP_UEBERSPRUNGEN_NUMMERNLISTE = "nummernliste";
const ABRUF_STATUS_FRIST = "timeout";
const ABRUF_STATUS_SONST = "fehler";
const FRIST_FEHLER_NAME = "TimeoutError";

export const TRUNK_BELEG = Object.freeze({
  BELEGT: "belegt",
  ABWEICHUNG: "abweichung",
  UNBEKANNT: "unbekannt",
});
export const SWEEP_ERGEBNIS = Object.freeze({
  ...TRUNK_BELEG,
  OHNE_REGISTRIERUNG: "ohne_registrierung",
});
const SWEEP_REPARIERT = "repariert";
const SWEEP_OHNE_AUSGANG = "ohne_ausgang";
const ENDUNG_OHNE_RUFNUMMER = "ohne_rufnummer";
const ERGEBNISZEILE_SCHLUESSEL = Object.freeze([
  SWEEP_ERGEBNIS.BELEGT,
  SWEEP_REPARIERT,
  SWEEP_ERGEBNIS.ABWEICHUNG,
  SWEEP_ERGEBNIS.UNBEKANNT,
  SWEEP_ERGEBNIS.OHNE_REGISTRIERUNG,
  SWEEP_OHNE_AUSGANG,
]);
export const SWEEP_HINDERNIS = Object.freeze({
  ZUGANG_UNVOLLSTAENDIG: "zugang_unvollstaendig",
  EL_KONTO_UNVOLLSTAENDIG: "el_konto_unvollstaendig",
});
export const REPARATUR_HINDERNIS = Object.freeze({
  UNBEKANNT: "unbekannt",
  NICHT_GEFUNDEN: "nicht_gefunden",
  FREMDE_REGISTRIERUNG: "fremde_registrierung",
  OHNE_OUTBOUND_TRUNK: "ohne_outbound_trunk",
});

function gleichUndGesetzt(wert: unknown, soll: unknown) {
  return istNichtLeererString(soll) && wert === soll;
}

function trunkTraegtZugang(trunk: Trunk | null | undefined, sipUser: unknown) {
  return trunk?.has_auth_credentials === true && gleichUndGesetzt(trunk.username, sipUser);
}

function trunkErlaubtNurDid(trunk: Trunk | null | undefined, e164: unknown) {
  return istNichtLeererString(e164) && isDeepStrictEqual(trunk?.allowed_numbers, [e164]);
}

function registrierungGehoertAgentUndDid(
  registrierung: Registrierung | null | undefined,
  { agentId, e164 }: { agentId: unknown; e164: unknown },
) {
  const agentPasst = gleichUndGesetzt(registrierung?.assigned_agent?.agent_id, agentId);
  return agentPasst && gleichUndGesetzt(registrierung?.phone_number, e164);
}

export function belegeInboundTrunk({
  number,
  registrierung,
  sipUser,
  agentId,
}: { number: RegistrierteNummer; registrierung: Registrierung | null | undefined } & Soll): string {
  const trunk = registrierung?.inbound_trunk;
  const e164 = number.e164;
  const belegt =
    trunkTraegtZugang(trunk, sipUser) &&
    trunkErlaubtNurDid(trunk, e164) &&
    registrierungGehoertAgentUndDid(registrierung, { agentId, e164 });
  return belegt ? TRUNK_BELEG.BELEGT : TRUNK_BELEG.ABWEICHUNG;
}

export function belegAusAbruffehler(fehler: unknown): string {
  return Reflect.get(Object(fehler), "providerStatus") === HTTP_NOT_FOUND
    ? TRUNK_BELEG.ABWEICHUNG
    : TRUNK_BELEG.UNBEKANNT;
}

function abrufStatus(fehler: unknown): string {
  const providerStatus: unknown = Reflect.get(Object(fehler), "providerStatus");
  if (typeof providerStatus === "number") return String(providerStatus);
  return Reflect.get(Object(fehler), "name") === FRIST_FEHLER_NAME
    ? ABRUF_STATUS_FRIST
    : ABRUF_STATUS_SONST;
}

export async function leseTrunkBeleg({
  lies,
  number,
  soll,
}: {
  lies: (phoneNumberId: string) => Promise<Registrierung | null>;
  number: RegistrierteNummer;
  soll: Soll;
}): Promise<Abruf> {
  let registrierung: Registrierung | null;
  try {
    registrierung = await lies(number.providerAgentPhoneNumberId);
  } catch (fehler) {
    return { beleg: belegAusAbruffehler(fehler), registrierung: null };
  }
  return { beleg: belegeInboundTrunk({ number, registrierung, ...soll }), registrierung };
}

export function reparaturHindernis({
  abruf,
  number,
  agentId,
}: {
  abruf: Abruf;
  number: RegistrierteNummer;
  agentId: unknown;
}): string | null {
  if (abruf.beleg === TRUNK_BELEG.UNBEKANNT) return REPARATUR_HINDERNIS.UNBEKANNT;
  if (!abruf.registrierung) return REPARATUR_HINDERNIS.NICHT_GEFUNDEN;
  if (!registrierungGehoertAgentUndDid(abruf.registrierung, { agentId, e164: number.e164 }))
    return REPARATUR_HINDERNIS.FREMDE_REGISTRIERUNG;
  return abruf.registrierung.outbound_trunk ? null : REPARATUR_HINDERNIS.OHNE_OUTBOUND_TRUNK;
}

export function trunkSweepHindernis({
  elevenLabsInbound,
  elevenLabsOutbound,
}: SweepConfig["voice"]): string | null {
  if (inboundElAccessDefects(elevenLabsInbound).length > 0)
    return SWEEP_HINDERNIS.ZUGANG_UNVOLLSTAENDIG;
  const kontoVollstaendig =
    istNichtLeererString(elevenLabsOutbound.apiKey) &&
    istNichtLeererString(elevenLabsOutbound.agentId);
  return kontoVollstaendig ? null : SWEEP_HINDERNIS.EL_KONTO_UNVOLLSTAENDIG;
}

function anzahlJeSchluessel(ergebnisse: SweepErgebnis[], schluessel: string) {
  const trifft = ({ ergebnis, repariert, ohneAusgang }: SweepErgebnis) => {
    if (schluessel === SWEEP_REPARIERT) return repariert;
    return schluessel === SWEEP_OHNE_AUSGANG ? ohneAusgang : ergebnis === schluessel;
  };
  return ergebnisse.filter(trifft).length;
}

function zaehlerTeil(ergebnisse: SweepErgebnis[]) {
  return ERGEBNISZEILE_SCHLUESSEL.map(
    (schluessel) => `${schluessel}=${String(anzahlJeSchluessel(ergebnisse, schluessel))}`,
  ).join(" ");
}

function endungenTeil(endungen: string[]) {
  if (endungen.length === 0) return "";
  const sortiert = [...endungen].sort();
  const sichtbar = sortiert.slice(0, SONDE_MAX_ENDUNGEN);
  const rest = sortiert.length - sichtbar.length;
  const restTeil = rest > 0 ? `,+${String(rest)}` : "";
  return ` ohne_beleg_endungen=${sichtbar.join(",")}${restTeil}`;
}

export function trunkSweepErgebnisZeile({ ergebnisse }: { ergebnisse: SweepErgebnis[] }): string {
  const ohneBelegEndungen = ergebnisse
    .filter(({ ergebnis }) => ergebnis !== TRUNK_BELEG.BELEGT)
    .map(({ endung }) => endung);
  const aktiv = String(ergebnisse.length);
  return `${LOG_PRAEFIX} sweep fertig aktiv=${aktiv} ${zaehlerTeil(ergebnisse)}${endungenTeil(ohneBelegEndungen)}`;
}

function mitEndung({ e164 }: Pick<GespeicherteNummer, "e164">, ergebnis: string): SweepErgebnis {
  return { endung: e164 ? e164Endung(e164) : ENDUNG_OHNE_RUFNUMMER, ergebnis };
}

function pruefbar(number: GespeicherteNummer): PruefbareNummer | null {
  const { e164, providerAgentPhoneNumberId } = number;
  return e164 && providerAgentPhoneNumberId ? { ...number, e164, providerAgentPhoneNumberId } : null;
}

async function holeListe(elRead: ElRead, aktive: GespeicherteNummer[]): Promise<Map<string, Registrierung>> {
  if (!aktive.some(pruefbar)) return new Map();
  const liste = await elRead.listPhoneNumbers();
  return new Map(liste.map((eintrag) => [String(eintrag["phone_number_id"]), eintrag]));
}

function makeBelegSchreiber({
  nummern,
  zugangFp,
  jetzt,
}: {
  nummern: Store;
  zugangFp: string | null;
  jetzt: () => Date;
}): { schreibe: Lauf["schreibe"]; pruefeGeschrieben: () => void } {
  let gescheitert = false;
  async function schreibe({ tenantId, id: numberId }: PruefbareNummer, beleg: string) {
    try {
      if (beleg === TRUNK_BELEG.BELEGT)
        await nummern.trunkBelegSetzen({ tenantId, numberId, nowIso: jetzt().toISOString(), zugangFp });
      else if (beleg === TRUNK_BELEG.ABWEICHUNG) await nummern.trunkBelegLoeschen({ tenantId, numberId });
    } catch {
      gescheitert = true;
    }
  }
  function pruefeGeschrieben() {
    if (gescheitert) throw new Error("Trunk-Beleg nicht geschrieben");
  }
  return { schreibe, pruefeGeschrieben };
}

function makeNummernPruefung({
  config,
  elRead,
  reparatur,
  logger,
}: {
  config: SweepConfig;
  elRead: ElRead;
  reparatur: Reparatur | null | undefined;
  logger: Logger;
}): (number: GespeicherteNummer, lauf: Lauf) => Promise<SweepErgebnis> {
  function sollZugang() {
    return {
      sipUser: config.voice.elevenLabsInbound.sipUser,
      agentId: config.voice.elevenLabsOutbound.agentId,
    };
  }

  function leseEinzeln(number: PruefbareNummer): Promise<Abruf> {
    const lies = (phoneNumberId: string) =>
      elRead.fetchPhoneNumber(phoneNumberId, { timeoutMs: TRUNK_ABRUF_FRIST_MS }).catch((fehler: unknown) => {
        logger.log(`${LOG_PRAEFIX} abruf_fehler endung=${e164Endung(number.e164)} status=${abrufStatus(fehler)}`);
        throw fehler;
      });
    return leseTrunkBeleg({ lies, number, soll: sollZugang() });
  }

  const hatAusgang = (registrierung: Registrierung | undefined) => hatUnserenAusgang(registrierung, config.voice.elevenLabsOutbound);

  async function stelleAusgangSicher(number: PruefbareNummer, eintrag: Registrierung | undefined) {
    const { agentId } = config.voice.elevenLabsOutbound;
    if (hatAusgang(eintrag) || !registrierungGehoertAgentUndDid(eintrag, { agentId, e164: number.e164 })) return eintrag;
    const geschrieben = await reparatur?.schreibeAusgang?.(number);
    if (!geschrieben) return eintrag;
    const { registrierung } = await leseEinzeln(number);
    return registrierung ?? eintrag;
  }

  async function pruefeNummer(aktive: GespeicherteNummer, { liste, ...lauf }: Lauf): Promise<SweepErgebnis> {
    const number = pruefbar(aktive);
    if (!number) return { ...mitEndung(aktive, SWEEP_ERGEBNIS.OHNE_REGISTRIERUNG), ohneAusgang: true };
    const eintrag = await stelleAusgangSicher(number, liste.get(number.providerAgentPhoneNumberId));
    return { ...(await pruefeEingang(number, eintrag, lauf)), ohneAusgang: !hatAusgang(eintrag) };
  }

  async function pruefeEingang(
    number: PruefbareNummer,
    eintrag: Registrierung | undefined,
    { zugangFp, schreibe }: Omit<Lauf, "liste">,
  ): Promise<SweepErgebnis> {
    if (eintrag && belegeInboundTrunk({ number, registrierung: eintrag, ...sollZugang() }) === TRUNK_BELEG.BELEGT) {
      if (!traegtTrunkBeleg(number, zugangFp)) await schreibe(number, TRUNK_BELEG.BELEGT);
      return mitEndung(number, TRUNK_BELEG.BELEGT);
    }
    const abruf = eintrag ? await leseEinzeln(number) : { beleg: TRUNK_BELEG.ABWEICHUNG, registrierung: null };
    await schreibe(number, abruf.beleg);
    if (abruf.beleg === TRUNK_BELEG.BELEGT || !reparatur) return mitEndung(number, abruf.beleg);
    return repariereEinmal(number, { abruf, schreibe, reparatur });
  }

  async function repariereEinmal(
    number: PruefbareNummer,
    { abruf, schreibe, reparatur }: { abruf: Abruf; schreibe: Lauf["schreibe"]; reparatur: Reparatur },
  ): Promise<SweepErgebnis> {
    const hindernis = reparaturHindernis({
      abruf,
      number,
      agentId: config.voice.elevenLabsOutbound.agentId,
    });
    if (hindernis) {
      logger.log(`${LOG_PRAEFIX} nicht_repariert nummer_id=${number.id} grund=${hindernis}`);
      return mitEndung(number, abruf.beleg);
    }
    const beleg = await reparatur.ensureInboundTrunk(number, abruf.registrierung?.inbound_trunk);
    await schreibe(number, beleg);
    return { ...mitEndung(number, beleg), repariert: beleg === TRUNK_BELEG.BELEGT };
  }

  return pruefeNummer;
}

export function makeTrunkSweep({
  store: nummern,
  config,
  elRead,
  reparatur,
  logger = console,
  jetzt,
}: {
  store: Store;
  config: SweepConfig;
  elRead: ElRead;
  reparatur?: Reparatur | null | undefined;
  logger?: Logger;
  jetzt: () => Date;
}): { pruefeNummern: () => Promise<void> } {
  const pruefeNummer = makeNummernPruefung({ config, elRead, reparatur, logger });

  async function pruefeNummern() {
    const hindernis = trunkSweepHindernis(config.voice);
    if (hindernis) {
      logger.log(`${LOG_PRAEFIX} sweep uebersprungen grund=${hindernis}`);
      return;
    }
    const aktive = await nummern.aktiveNummern();
    let liste: Map<string, Registrierung>;
    try {
      liste = await holeListe(elRead, aktive);
    } catch (fehler) {
      logger.log(`${LOG_PRAEFIX} sweep uebersprungen grund=${SWEEP_UEBERSPRUNGEN_NUMMERNLISTE} status=${abrufStatus(fehler)}`);
      throw fehler;
    }
    const zugangFp = zugangsFingerabdruck(config.voice.elevenLabsInbound.sipUser);
    const { schreibe, pruefeGeschrieben } = makeBelegSchreiber({ nummern, zugangFp, jetzt });
    const mitPlatz = hoechstensGleichzeitig(SWEEP_PARALLEL);
    const ergebnisse = await Promise.all(
      aktive.map((nummer) => mitPlatz(() => pruefeNummer(nummer, { liste, zugangFp, schreibe }))),
    );
    logger.log(
      trunkSweepErgebnisZeile({ ergebnisse }),
    );
    pruefeGeschrieben();
  }

  return { pruefeNummern };
}
