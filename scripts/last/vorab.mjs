import { fehlercode } from "../anruf-probe/wiederholung.mjs";
import { setzeAbfragenZurueck } from "./abfragen.mjs";
import { anrufProfil, INSTANZEN_MINDESTENS, wechselPlan } from "./arten.mjs";
import { festerGrund } from "./bestand-datenbank.mjs";
import { pruefeGrenzwerte } from "./grenzen.mjs";
import { probeMesswerte } from "./metrik.mjs";
import { pruefeRenderDienst } from "./wechsel.mjs";
import { abbruch, LastlaufAbbruch } from "./ziel.mjs";

const ANRUFE_KOPF = "x-hermes-anrufe";
const OHNE_ECHTE_TELEFONIE = "attrappe";
const ABFRAGE_FRIST_MS = 10_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG_AB = 300;
const HTTP_WEITERLEITUNG_BIS = 400;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_NICHT_UMGESETZT = 501;
const LOGIN_PFAD = "/auth/login";
const ERSATZ_EINSTELLUNGEN_PFAD = "/ersatz/einstellungen";
const INSTANZ_ABFRAGEN = 20;

const ZUGAENGE = Object.freeze({
  statusToken: "STAGING_STATUS_TOKEN",
  ersatzZugang: "STAGING_ERSATZ_ZUGANG",
  ersatzAdresse: "STAGING_ERSATZ_ADRESSE",
  datenbank: "STAGING_DATENBANK_URL",
  metrikUrl: "STAGING_METRIK_URL",
  metrikToken: "STAGING_METRIK_TOKEN",
  renderSchluessel: "RENDER_API_KEY",
  commit: "GITHUB_SHA",
});

const NICHT_ERREICHBAR = Object.freeze({
  staging: ["staging_nicht_erreichbar", "Prüfen, ob hermes-staging bei Render läuft."],
  ersatz: ["ersatz_nicht_erreichbar", "Prüfen, ob hermes-ersatz bei Render läuft und STAGING_ERSATZ_ADRESSE stimmt."],
});

const DATENBANK_ABHILFE = Object.freeze({
  datenbank_nicht_erreichbar: "Prüfen, ob die Staging-Datenbank läuft und STAGING_DATENBANK_URL ihre externe Adresse mit gültigem Kennwort ist.",
  datenbank_fehler: "Prüfen, ob STAGING_DATENBANK_URL eine lesbare Adresse ist und die Staging-Datenbank Abfragen beantwortet.",
  datenbank_ohne_tls: "In STAGING_DATENBANK_URL sslmode=require setzen und andere TLS-Angaben entfernen.",
  abfragen_leserecht_fehlt: "STAGING_DATENBANK_URL auf die Rolle umstellen, mit der Hermes verbunden ist, und prüfen, dass Hermes läuft.",
  abfragen_erweiterung_fehlt: "Auf der Staging-Datenbank die Erweiterung pg_stat_statements anlegen oder bei Render vorladen lassen.",
  abfragen_ruecksetzrecht_fehlt: "Der Rolle aus STAGING_DATENBANK_URL das Ausführen von pg_stat_statements_reset erlauben.",
});

export function leseZugaenge(umgebung) {
  const werte = Object.fromEntries(Object.entries(ZUGAENGE).map(([schluessel, name]) => [schluessel, (umgebung[name] ?? "").trim()]));
  const fehlend = Object.entries(ZUGAENGE).filter(([schluessel]) => werte[schluessel] === "").map(([, name]) => name);
  if (fehlend.length > 0) abbruch("zugaenge_fehlen", `Nicht gesetzt: ${fehlend.join(", ")}. Im Repository als Secret anlegen, die Ersatz-Adresse als Variable.`);
  return werte;
}

export function leseErsatzUrsprung(adresse) {
  const ziel = URL.canParse(adresse) ? new URL(adresse) : undefined;
  if (ziel === undefined || ziel.protocol !== "https:" || ziel.username !== "" || ziel.password !== "") {
    abbruch("ersatz_adresse_unerlaubt", "STAGING_ERSATZ_ADRESSE muss eine https-Adresse ohne Zugangsdaten sein.");
  }
  return ziel.origin;
}

export async function hole(abfrage, url, { methode = "GET", kopf = {}, koerper, umleitung = "error", dienst = "staging" } = {}) {
  try {
    return await abfrage(url, { method: methode, headers: kopf, body: koerper, redirect: umleitung, signal: AbortSignal.timeout(ABFRAGE_FRIST_MS) });
  } catch {
    return abbruch(...NICHT_ERREICHBAR[dienst]);
  }
}

export async function pruefeStand({ abfrage, basis, commit }) {
  const antwort = await hole(abfrage, `${basis}/healthz`);
  const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => undefined) : undefined;
  if (koerper?.commit !== commit) abbruch("stand_unerwartet", "Staging läuft nicht mit dem Commit des Laufs und muss auf ihn ausgeliefert werden.");
}

export async function pruefeTelefonie({ abfrage, basis, statusToken }) {
  const antwort = await hole(abfrage, `${basis}/intern/status`, { kopf: { authorization: `Bearer ${statusToken}` } });
  if (antwort.status === HTTP_NICHT_ANGEMELDET) abbruch("status_token_abgelehnt", "Staging lehnt den Status-Token ab, STAGING_STATUS_TOKEN prüfen.");
  if (antwort.headers.get(ANRUFE_KOPF) !== OHNE_ECHTE_TELEFONIE) {
    abbruch("anrufe_nicht_belegt_ohne_echte_telefonie", "Staging belegt nicht, dass es gegen den Ersatz-Server telefoniert. Dessen Adresse und OUTBOUND_FROZEN in staging-last prüfen.");
  }
  return antwort;
}

function zeigtAufUrsprung(antwort, basis, ursprung) {
  const ziel = antwort.status >= HTTP_WEITERLEITUNG_AB && antwort.status < HTTP_WEITERLEITUNG_BIS ? antwort.headers.get("location") : null;
  return ziel !== null && URL.canParse(ziel, basis) && new URL(ziel, basis).origin === ursprung;
}

export async function pruefeLoginAmErsatz({ abfrage, basis, ersatz }) {
  const antwort = await hole(abfrage, `${basis}${LOGIN_PFAD}`, { umleitung: "manual" });
  if (!zeigtAufUrsprung(antwort, basis, ersatz)) {
    abbruch("ersatz_nicht_angebunden", "Staging leitet den Login nicht an den Ersatz-Server weiter. Dessen Adresse in staging-last mit STAGING_ERSATZ_ADRESSE vergleichen.");
  }
}

export async function sendeErsatzWerte({ abfrage, ersatz, zugang, werte }) {
  const antwort = await hole(abfrage, `${ersatz}${ERSATZ_EINSTELLUNGEN_PFAD}`, {
    methode: "POST",
    kopf: { authorization: `Bearer ${zugang}`, "content-type": "application/json" },
    koerper: JSON.stringify(werte),
    dienst: "ersatz",
  });
  if (antwort.status === HTTP_NICHT_ANGEMELDET) {
    abbruch("ersatz_zugang_abgelehnt", "Der Ersatz-Server lehnt den Zugang ab. Prüfen, ob STAGING_ERSATZ_ZUGANG mit seinem ERSATZ_ZUGANG übereinstimmt.");
  }
  if (antwort.status === HTTP_NICHT_UMGESETZT) {
    abbruch("ersatz_veraltet", "Der Ersatz-Server kennt das Setzen der Einstellungen nicht und muss auf den Stand des Laufs ausgeliefert werden.");
  }
  return antwort.status;
}

async function pruefeErsatzZugang(ziel) {
  const status = await sendeErsatzWerte({ ...ziel, werte: {} });
  if (status === HTTP_UNGUELTIG) return;
  const [grund, satz] = NICHT_ERREICHBAR.ersatz;
  abbruch(grund, `Der Ersatz-Server antwortet auf die Probe mit HTTP ${status}. ${satz}`);
}

export async function mitDatenbankAbhilfe(arbeit) {
  try {
    return await arbeit();
  } catch (fehler) {
    const { grund } = fehler instanceof LastlaufAbbruch ? fehler : festerGrund(fehler);
    return abbruch(grund, DATENBANK_ABHILFE[grund]);
  }
}

async function leseGrenzwerte(statusAntwort) {
  const status = await statusAntwort.json().catch(() => abbruch("statusroute_nicht_lesbar", "Staging antwortet auf /intern/status ohne lesbares JSON."));
  return pruefeGrenzwerte(status?.grenzen);
}

async function pruefeZweiInstanzen({ abfrage, basis }) {
  const gesehen = new Set();
  for (let nummer = 0; nummer < INSTANZ_ABFRAGEN && gesehen.size < INSTANZEN_MINDESTENS; nummer += 1) {
    const antwort = await hole(abfrage, `${basis}/healthz`);
    const instanz = antwort.status === HTTP_OK ? (await antwort.json().catch(() => undefined))?.instanz : undefined;
    if (instanz) gesehen.add(instanz);
  }
  if (gesehen.size < INSTANZEN_MINDESTENS) abbruch("zweite_instanz_fehlt", `Die Art braucht ${INSTANZEN_MINDESTENS} Instanzen von Staging, geantwortet haben ${gesehen.size}.`);
}

function alsMangel(fehler) {
  if (fehler instanceof LastlaufAbbruch) return fehler;
  return new LastlaufAbbruch(`vorabpruefung_gescheitert (${fehlercode(fehler)})`, "Eine Prüfung endete mit einem unerwarteten Fehler, der Lauf hat nichts gemessen.");
}

async function pruefeAlle(pruefungen) {
  const ergebnisse = await Promise.allSettled(Object.values(pruefungen));
  const texte = ergebnisse.filter(({ status }) => status === "rejected").map(({ reason }) => alsMangel(reason).text);
  if (texte.length > 0) abbruch([...new Set(texte)].join(" | "));
  return Object.fromEntries(Object.keys(pruefungen).map((name, stelle) => [name, ergebnisse[stelle].value]));
}

export function pruefeVoraussetzungen({ art, werte, abfrage, basis, ersatz, metrik, zugangRender, datenbank }) {
  const { grenzen } = anrufProfil(art);
  const telefonie = pruefeTelefonie({ abfrage, basis, statusToken: werte.statusToken });
  return pruefeAlle({
    stand: pruefeStand({ abfrage, basis, commit: werte.commit }),
    grenzwerte: grenzen ? telefonie.then(leseGrenzwerte) : telefonie.then(() => undefined),
    instanzen: grenzen ? pruefeZweiInstanzen({ abfrage, basis }) : undefined,
    login: pruefeLoginAmErsatz({ abfrage, basis, ersatz }),
    ersatz: pruefeErsatzZugang({ abfrage, ersatz, zugang: werte.ersatzZugang }),
    messwerte: probeMesswerte(metrik),
    abfragen: mitDatenbankAbhilfe(() => setzeAbfragenZurueck(datenbank)),
    render: wechselPlan(art) === undefined ? undefined : pruefeRenderDienst(zugangRender),
  });
}
