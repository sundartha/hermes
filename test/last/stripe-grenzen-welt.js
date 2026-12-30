import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const UHR_STEHT = `const jetzt = Date.now(); Date.now = () => jetzt;`;
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;

export const starteErsatzMitStehenderUhr = (t, einstellungen) => starteErsatz(t, { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(UHR_STEHT)}` }, einstellungen);

export async function rufeStripe(ersatz, { methode = "GET", pfad, felder, schluessel }) {
  const kopf = { ...ZUGANGS_KOPF, ...(schluessel ? { "idempotency-key": schluessel } : {}) };
  const antwort = await ersatz.hole(pfad, { method: methode, headers: kopf, ...(felder ? { body: new URLSearchParams(felder) } : {}) });
  return { status: antwort.status, grund: antwort.headers.get("stripe-rate-limited-reason"), inhalt: await antwort.json() };
}

export const rufeStripeMehrmals = (ersatz, anzahl, aufruf) => Promise.all(Array.from({ length: anzahl }, () => rufeStripe(ersatz, aufruf)));

export function zaehleAntworten(antworten) {
  const mitStatus = (gesucht) => antworten.filter(({ status }) => status === gesucht).length;
  return { angenommen: mitStatus(HTTP_OK), abgewiesen: mitStatus(HTTP_ZU_VIELE) };
}
