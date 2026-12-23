import { MS_PER_SECOND } from "../utils/timer.ts";

export const PROVIDER = Object.freeze({ TELNYX: "telnyx" });
export const DEFAULT_PROVIDER = PROVIDER.TELNYX;

export const PLATFORM_NUMBER_PURPOSE = Object.freeze({
  ALERT_SMS_SENDER: "alert_sms_sender",
});

export const NUMBER_HOLD_REASON = Object.freeze({
  PLATFORM_IN_USE: "platform_number_in_use",
  ACTIVE_CALL: "active_call_on_number",
  NON_TELNYX: "non_telnyx_manual",
});

export const kundenreferenz = (numberId: string): string => `hermes-${numberId}`;

export const GLOBAL_CAP_REASON = "global_cap";

export const NUMMERNKAUF_AUFGEGEBEN_REASON = "nummernkauf_aufgegeben";


export const REQUEST_NUMBER_REASON = Object.freeze({
  TENANT_INACTIVE: "tenant_inactive",
  TENANT_CAP: "tenant_cap",
  GLOBAL_CAP: GLOBAL_CAP_REASON,
});

export const kaufSchluessel = (numberId: string): string => `provision_${numberId}`;

export const SKIP_VERMERK_SCHLUESSEL = Object.freeze([
  "numberProvisionSkipReason",
  "numberProvisionSkipAt",
]);

export function shouldPersistProvisionResult(provisionResult: {
  ok: boolean;
  reason?: string | undefined;
}): boolean {
  return provisionResult.ok || provisionResult.reason === GLOBAL_CAP_REASON;
}

export const PROVISION_NUMBER_JOB = "provision_number";

export const NUMBER_SWAP_JOB = "number_swap";
export const SWAP_ATTEMPTS_MAX = 3;

export const TAUSCH_ERGEBNIS = Object.freeze({
  ERSATZ_AKTIV: "ersatz_aktiv",
  GETAUSCHT: "getauscht",
  FREIGABE_FEHLGESCHLAGEN: "freigabe_fehlgeschlagen",
  REGISTRIERUNG_FEHLGESCHLAGEN: "registrierung_fehlgeschlagen",
  DRY_RUN: "dry_run",
  PLATTFORMDECKE: "plattformdecke",
  KAUF_FEHLGESCHLAGEN: "kauf_fehlgeschlagen",
  MANUELL: "manuell",
});

export const BESTELLSTATUS = Object.freeze({ ERFOLG: "success", OFFEN: "pending", GESCHEITERT: "failure" });

const KAUF_LESEN_FRIST_S = 10;
const KAUF_BESTELLUNG_FRIST_S = 30;
const KAUF_SUCHE_FRIST_MS = KAUF_LESEN_FRIST_S * MS_PER_SECOND;
const KAUF_BESTELLUNG_FRIST_MS = KAUF_BESTELLUNG_FRIST_S * MS_PER_SECOND;
const KAUF_NACHFRAGE_FRIST_MS = KAUF_LESEN_FRIST_S * MS_PER_SECOND;
export const KAUF_BESTELLUNGEN_JE_LAUF = 3;
const KAUF_AUFLOESUNG_VERSUCHE = 8;
const KAUF_AUFLOESUNG_MS = KAUF_AUFLOESUNG_VERSUCHE * MS_PER_SECOND;
const KAUF_SICHERHEITSFAKTOR = 2;

export const KAUF_ANSPRUCH_MS =
  (KAUF_SUCHE_FRIST_MS +
    KAUF_BESTELLUNGEN_JE_LAUF * (KAUF_BESTELLUNG_FRIST_MS + KAUF_NACHFRAGE_FRIST_MS) +
    KAUF_AUFLOESUNG_MS) *
  KAUF_SICHERHEITSFAKTOR;

export const KAUF_LAEUFT_STATUS = "kauf_laeuft";
