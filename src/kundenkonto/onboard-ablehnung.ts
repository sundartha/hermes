import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_FORBIDDEN, HTTP_SERVICE_UNAVAILABLE } from "../utils/eingang.ts";

interface Ablehnung {
  status: number;
  error: string;
}

const ONBOARD_STATUS: Readonly<Partial<Record<string, number>>> = {
  tenant_inactive: HTTP_FORBIDDEN,
  tenant_cap: HTTP_CONFLICT,
};
const WIEDERHOLUNG_STATUS: Readonly<Partial<Record<string, number>>> = {
  already_provisioned: HTTP_CONFLICT,
  tenant_cap: HTTP_CONFLICT,
  persist_error: HTTP_SERVICE_UNAVAILABLE,
};
const KENNUNG_ZEICHEN = "abcdefghijklmnopqrstuvwxyz0123456789_";

const istKennung = (grund: string): boolean => grund !== "" && Array.from(grund).every((zeichen) => KENNUNG_ZEICHEN.includes(zeichen));

function ablehnung(statusJeGrund: typeof ONBOARD_STATUS, grund: string | undefined, ersatz: string): Ablehnung {
  if (grund === undefined || !istKennung(grund)) return { status: HTTP_BAD_REQUEST, error: ersatz };
  return { status: statusJeGrund[grund] ?? HTTP_BAD_REQUEST, error: grund };
}

export const onboardAblehnung = (grund: string | undefined): Ablehnung => ablehnung(ONBOARD_STATUS, grund, "onboard_rejected");

export const wiederholungAblehnung = (grund: string | undefined): Ablehnung => ablehnung(WIEDERHOLUNG_STATUS, grund, "retry_rejected");
