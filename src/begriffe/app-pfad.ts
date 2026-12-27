export const APP_PATH = "/app";

export const KUNDENPORTAL_PFAD = `${APP_PATH}#kundenportal`;

export const BEZAHL_PFAD = `${APP_PATH}/bezahlen`;

export function oeffentlicheAdresse(publicUrl: string | undefined, pfad: string): string {
  return `${(publicUrl ?? "").replace(/\/+$/, "")}${pfad}`;
}
