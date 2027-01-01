import { appendFileSync } from "node:fs";
import { stdout } from "node:process";

export const COMMIT_MUSTER = /^[0-9a-f]{40}$/;
export const TEIL_MUSTER = /^[A-Za-z][\w.:/-]{0,79}$/;
export const DEPLOY_ID = /^dep-[a-z0-9]{1,60}$/;
const MIGRATION_MUSTER = /^[\w.-]{1,150}$/;
const CHECK_MUSTER = /^[\p{L}\p{N}][\p{L}\p{N} .:_()/-]{0,99}$/u;
const AUSGABE_NAME = /^[a-z]{1,20}(?:_[a-z]{1,20})?$/;
const PLATZHALTER = /\{(\w+)\}/g;
const TRENNER = /[\s\-/().]/g;
const VERBOTENE_ZEILEN = [/[\r\n]/, /[^\s@]+@[^\s@]+\.[^\s@]+/, /:\/\//, /bearer/i];
const TELEFON = /\+\d{8}/;
const FREMDE_ZEILE = /^[^\p{C}]{1,160}$/u;
const LETZTE_ZEILEN = 20;
export const ABWEICHUNG = "Abweichung: ";
const ZEILE_LAENGE = 160;
export const ZEITPUNKT = /^(?:unbekannt|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z)$/;
const ZEILENENDE = /\r?\n|\r/;
const ADRESSE = /\S*:\/\/\S*/g;
const ADRESSE_ERSATZ = "<url>";
const MASKE_ERSETZUNGEN = [
  [/%/g, "%25"],
  [/\r/g, "%0D"],
  [/\n/g, "%0A"],
];
const MASKE_PRAEFIX = "::add-mask::";
const HOECHSTE_ZAHL = 1_000_000;

const STATUS_WOERTER = new Set([
  "created",
  "queued",
  "build_in_progress",
  "update_in_progress",
  "live",
  "deactivated",
  "build_failed",
  "update_failed",
  "canceled",
  "pre_deploy_in_progress",
  "pre_deploy_failed",
  "success",
  "failure",
  "neutral",
  "cancelled",
  "skipped",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
  "ahead",
  "behind",
  "identical",
  "diverged",
  "offen",
  "unbekannt",
]);
const SCHRITTE = new Set([
  "einstellungen",
  "staging_dienst",
  "staging_bauen",
  "staging_autodeploy",
  "staging",
  "vergleich",
  "ereignis",
  "staging_lauf",
  "staging_letzter",
  "pr",
  "pflicht_checks",
  "check_runs",
  "produktion",
  "produktion_dienst",
  "master",
  "issue_suche",
  "issue_schreiben",
  "deploy_liste",
  "deploy_auftrag",
  "deploy_suche",
  "deploy_status",
  "healthz",
  "rollback",
  "anrufpause",
]);
const EINSTELLUNGEN = new Set([
  "GITHUB_TOKEN",
  "GITHUB_REPOSITORY",
  "GITHUB_API_URL",
  "GITHUB_SERVER_URL",
  "GITHUB_RUN_ID",
  "GITHUB_EVENT_NAME",
  "GITHUB_EVENT_PATH",
  "GITHUB_ACTOR",
  "GITHUB_TRIGGERING_ACTOR",
  "GITHUB_REF",
  "GITHUB_OUTPUT",
  "GITHUB_STEP_SUMMARY",
  "GITHUB_WORKSPACE",
  "STAGING_URL",
  "PRODUKTION_URL",
  "ABSICHTLICH_ROT",
  "LOESCHEN_BESTAETIGT",
  "AUSROLLEN_STAND",
  "RENDER_API_KEY",
  "RENDER_API_URL",
  "RENDER_SERVICE_ID",
  "HERMES_DEPLOY_TOKEN",
  "STAGING_STATUS_TOKEN",
  "BETTER_STACK_ALERT_URL",
  "SLACK_ALERT_URL",
  "GITHUB_ACTIONS",
]);
const DIENSTE = new Set(["hermes-staging", "hermes-web-staging", "hermes-ersatz", "Hermes", "hermes-web"]);
const UMGEBUNGEN = new Set(["Staging", "Produktion"]);
const AUTODEPLOY_ZUSTAENDE = new Set(["off", "commit"]);
const BAUARTEN = new Set(["anlass", "pfade", "schwelle", "unklar"]);
const AUSLIEFERN = new Set(["commit", "checksPass", "off"]);
const EREIGNISSE = new Set(["workflow_run", "workflow_dispatch"]);

const KATALOG = new Map([
  [
    "aufruf",
    "Aufruf: node tools/deploy-weg.mjs staging --commit <sha> | hoertest --anlass nachtlauf|staginglauf --commit <sha> --teile <namen> | ausrollen --commit <sha>|\"\" | ausrollen-melden | ausrollen-nachschau | zurueckrollen --ziel vorher|<sha> | anrufpause --an ja|nein | heartbeat --name nachtlauf | pruefung",
  ],
  ["betterstack_adresse_verworfen", "{name} zeigt nicht auf Better Stack und gilt als fehlend"],
  ["einstellung_ungueltig", "Einstellung fehlt oder ist ungültig: {name}"],
  ["ausgabe_verweigert", "Ausgabe verweigert: ein Wert ist für das Log nicht erlaubt"],
  ["unerwartet", "Abbruch: unerwarteter Fehler im Werkzeug"],
  ["abbruch", "Abbruch im Schritt {schritt}"],
  ["abbruch_http", "Abbruch im Schritt {schritt}: HTTP {http}"],
  ["schutzgrenze", "Schutzgrenze im Schritt {schritt} erreicht nach {minuten} Minuten"],
  ["ergebnis", "Ergebnis: {ok}"],
  ["staging_uebersprungen", "Staging übersprungen: {anzahl} von {schwelle} Merges"],
  ["staging_bauen", "Staging wird gebaut: {bauart}"],
  ["staging_dienst_gebaut", "Staging-Dienst {dienst}: Bau für {commit} ausgelöst (HTTP {http})"],
  ["staging_deploy", "Render-Deploy {dienst}: {status}, Commit {commit}, {zeit}"],
  ["staging_deploy_ohne_commit", "Render-Deploy {dienst}: {status}, ohne Commit, {zeit}"],
  ["staging_deploy_keiner", "Render-Deploy {dienst}: keiner vorhanden"],
  ["staging_autodeploy", "Staging-Dienst {dienst}: Auto-Deploy {zustand}"],
  ["staging_gemeldet", "Staging meldet Commit {commit}"],
  ["staging_ohne_commit", "Staging meldet noch keinen gültigen Commit"],
  ["staging_erreicht", "Staging fährt den erwarteten Commit {commit}"],
  ["staging_ueberholt", "Rot: Staging ist überholt und fährt schon den neueren Commit {commit}"],
  ["pin_wartet", "{umgebung} meldet noch nicht den Commit {commit}, neuer Versuch nach dem Takt"],
  ["pin_fristende", "Frist abgelaufen: {umgebung} meldet Commit {gemeldet}, erwartet war {commit}"],
  ["pin_fristende_ohne_stand", "Frist abgelaufen: {umgebung} meldet nicht den erwarteten Commit {commit}"],
  ["probe_auth", "Negativproben ohne Zugangsdaten gegen Staging: Exit {exit}"],
  ["probe_auth_zeile", "Probe: {zeile}"],
  ["telnyx_schluessel", "Telnyx-Signaturschlüssel laut /intern/status: HTTP {http}, ok: {ok}"],
  ["mcp_ohne_anmeldung", "POST /mcp tools/list ohne Anmeldung: HTTP {http}, erwartet 401"],
  ["probe_webhook_fremd", "Mit fremdem Schlüssel signierter Test-Webhook {teil}: HTTP {http}, erwartet 403"],
  ["probe_stand", "Staging-Status: HTTP {http}, Datenbank und Commit stimmen: {ok}"],
  ["fruehwarnung", "Rot: Frühwarnung, {abgewiesen} abgewiesene Webhooks über die eigenen Proben, {anrufe} Anrufe über der Höchstdauer"],
  ["absichtlich_rot", "Absichtlich rot: dieser Probe-Lauf scheitert wie bestellt"],
  ["ereignis", "Ereignis: {ereignis}"],
  ["kandidat", "Kandidat: {commit}"],
  ["produktion", "Produktion fährt: {commit}"],
  ["produktion_nicht_auf_master", "Hinweis: {commit} läuft in der Produktion, steht nicht auf master und wird beim Ausrollen ersetzt"],
  ["darf_ausrollen", "Commit {commit} darf in die Produktion"],
  ["rot_commit_ungueltig", "Rot: Commit ungültig: erlaubt sind genau 40 Zeichen (0-9, a-f) oder ein leeres Feld für den neuesten grün geprüften Stand"],
  ["rot_kein_gruener_lauf", "Rot: keiner der letzten {anzahl} Staging-Läufe auf master war grün"],
  ["commit_gewaehlt", "Kein Commit angegeben: gewählt ist {commit}, der neueste auf master mit grünem Staging-Lauf"],
  ["rot_nicht_auf_master", "Rot: Commit {commit} steht nicht auf master"],
  ["rot_staging_lauf", "Rot: der letzte Staging-Lauf mit Prüfung war für Commit {commit} nicht grün"],
  ["rot_staging_ohne_beweis", "Rot: kein abgeschlossener Staging-Lauf hat Commit {commit} geprüft"],
  ["rot_aelter_als_produktion", "Rot: Commit {commit} ist älter als die Produktion; zurück geht es nur mit dem Ablauf notfall"],
  [
    "rot_zurueckgerollt",
    "Rot: die Produktion wurde zurückgerollt, {commit} wird nicht von selbst gewählt. Zum Ausrollen neu starten und den Commit eintragen",
  ],
  ["rot_migrationen_unlesbar", "Rot: die Migrationen bis Commit {commit} lassen sich nicht aus Git lesen"],
  ["migration_loescht", "Migration {migration} löscht oder benennt Tabellen oder Spalten um, oder sie ist nicht lesbar"],
  ["loeschung_bestaetigt", "Für Commit {commit} ist bestätigt, dass die laufende Version das Gelöschte nicht mehr liest"],
  [
    "rot_loeschung_unbestaetigt",
    "Rot: die Löschung ist nicht für diesen Commit bestätigt. Liest die laufende Version das Gelöschte nicht mehr, neu starten mit Commit {commit} und gesetztem Häkchen",
  ],
  ["frisch_geweckt", "Produktion hat geschlafen und ist frisch geweckt"],
  [
    "rot_aufwachen_zeitgrenze",
    "Rot: Produktion ist im Schritt {schritt} nach {minuten} Minuten nicht aufgewacht",
  ],
  ["rot_hand_nutzer", "Rot: Hand-Start durch einen Nutzer ohne Freigaberecht"],
  [
    "ueberholt",
    "Nichts zu tun: der abgebrochene Staging-Lauf ist überholt, master liegt schon weiter",
  ],
  ["nachtlauf_ersetzt", "Nachtlauf-Issue #{nummer}: Text ersetzt"],
  ["nachtlauf_angelegt", "Nachtlauf-Issue #{nummer} angelegt"],
  ["staginglauf_ersetzt", "Staging-Deploy-Issue #{nummer}: Text ersetzt"],
  ["staginglauf_angelegt", "Staging-Deploy-Issue #{nummer} angelegt"],
  ["slack_uebersprungen", "Slack: übersprungen (SLACK_ALERT_URL fehlt)"],
  ["slack_gesendet", "Slack: Vorfall gesendet"],
  ["slack_ergebnis_gesendet", "Slack: Ergebnis gesendet"],
  ["slack_nachschau_gesendet", "Slack: Abschlussmeldung der Nachschau gesendet"],
  ["slack_entprellt", "Slack: kein neuer Vorfall (letzte Meldung vor weniger als 60 Minuten)"],
  ["slack_nicht_zugestellt", "Slack: nicht zugestellt (HTTP {http})"],
  ["vorfall_uebersprungen", "Better Stack: übersprungen (BETTER_STACK_ALERT_URL fehlt)"],
  ["vorfall_gesendet", "Better Stack: Vorfall gesendet"],
  ["vorfall_entprellt", "Better Stack: kein neuer Vorfall (letzte Meldung vor weniger als 60 Minuten)"],
  ["vorfall_nicht_zugestellt", "Better Stack: nicht zugestellt (HTTP {http})"],
  ["heartbeat_uebersprungen", "Heartbeat nachtlauf: übersprungen (BETTER_STACK_HEARTBEAT_NACHTLAUF fehlt)"],
  ["heartbeat_gemeldet", "Heartbeat nachtlauf: gemeldet"],
  ["heartbeat_nicht_zugestellt", "Heartbeat nachtlauf: nicht zugestellt (HTTP {http})"],
  ["pruefung_uebersprungen", "Prüfung der Prüfung: übersprungen (nicht der Monatserste)"],
  ["pruefung_ohne_slack", "Rot: Prüfung der Prüfung ohne SLACK_ALERT_URL am Monatsersten"],
  ["pruefung_defekt", "Rot: Prüfung defekt, Schicht {schicht} wird unter roter Bedingung nicht rot"],
  ["pruefung_nicht_zugestellt", "Rot: Probe-Alarm Schicht {schicht} nicht zugestellt (HTTP {http})"],
  ["pruefung_zeit", "Zeit bis Alarm Schicht {schicht}: {ms} ms"],
  ["deploy_status", "Deploy-Status: {status}"],
  ["rot_deploy_laeuft", "Rot: {dienst}: bei Render läuft noch ein Deploy ({status}); erst danach kann ausgerollt werden"],
  ["deploy_beauftragt", "{dienst}: Deploy von Commit {commit} bei Render beauftragt (HTTP {http})"],
  ["deploy_unauffindbar", "Rot: {dienst}: kein neuer Deploy in der Liste, der Auftrag für {commit} kann bei Render noch laufen"],
  ["deploy_abgebrochen", "Abbruch von Deploy {id} bei Render angefordert: HTTP {http}"],
  ["abbruch_nicht_angenommen", "Warnung: {dienst}: Render hat den Abbruch nicht angenommen, {commit} kann noch live gehen oder schon live sein"],
  ["deploy_gescheitert", "Rot: der Deploy endet mit {status}"],
  ["live", "Produktion fährt jetzt {commit}"],
  ["ausliefern_vorher", "Automatisches Ausliefern bei Render vor dem Rollback: {ausliefern}"],
  ["ausliefern_nachher", "Automatisches Ausliefern bei Render nach dem Rollback: {ausliefern}"],
  ["ausliefern_unlesbar", "Automatisches Ausliefern bei Render nicht lesbar: HTTP {http}"],
  [
    "ausliefern_zurueckgesetzt",
    "Automatisches Ausliefern auf {ausliefern} zurückgesetzt: HTTP {http}",
  ],
  ["ausliefern_wie_vorher", "Automatisches Ausliefern wie vor dem Rollback: {ok}"],
  ["rot_kein_live", "Rot: Render meldet keinen laufenden Deploy"],
  ["rot_kein_ziel", "Rot: Render kennt keinen passenden früheren Deploy für den Rollback"],
  ["rollback_ziel", "Rollback-Ziel: der frühere Deploy von Commit {commit}"],
  [
    "umgebung_geaendert",
    "Warnung: seit dem Ziel-Deploy liefen {anzahl} Deploys wegen geänderter Umgebungsvariablen; der Rollback nimmt die alten Werte",
  ],
  ["umgebung_nicht_pruefbar", "Warnung: geänderte Umgebungsvariablen nicht prüfbar (HTTP {http})"],
  [
    "umgebung_save_only",
    "Hinweis: Änderungen an Umgebungsvariablen mit „Save only“ sind nicht erkennbar; der Rollback nimmt die Werte des Ziel-Deploys",
  ],
  ["rollback_ausgeloest", "Rollback angefordert: HTTP {http}"],
  [
    "rollback_abgelehnt",
    "Render lehnt den Rollback ab (HTTP {http}). Render erlaubt auf Free nur Rollbacks auf die zwei letzten früheren Deploys; jetzt die Anrufpause oder das Render-Dashboard nutzen.",
  ],
  ["rollback_laeuft_trotzdem", "Rollback läuft trotzdem: Deploy {id}"],
  ["rollback_nicht_gefunden", "Kein Rollback-Deploy gefunden (Deploy-Liste: HTTP {http})"],
  [
    "ziel_ohne_anrufpause",
    "Warnung: Der Ziel-Stand kennt die Anrufpause nicht: eine eingeschaltete Pause wirkt jetzt nicht mehr, nur OUTBOUND_FROZEN mit Neustart sperrt; beim nächsten Deploy ab V6 gilt der gespeicherte Wert wieder.",
  ],
  ["probe_auth_produktion", "Negativproben ohne Zugangsdaten gegen Produktion: Exit {exit}"],
  [
    "rot_probe_auth_fehlt",
    "Rot: die Negativproben des Ziel-Commits lassen sich nicht aus Git holen",
  ],
  ["probeanruf", "Jetzt Probeanruf an eine Nummer von Sundartha; er muss gelingen."],
  ["anrufpause_angefordert", "Anrufpause angefordert: HTTP {http}"],
  ["anrufpause_stand", "Anrufpause in Produktion: {an}"],
  ["rot_anrufpause_abweichend", "Rot: Produktion meldet die Anrufpause nicht wie verlangt"],
  ["revert_fehlgeschlagen", "Rot: der Revert-Branch ließ sich nicht bauen oder pushen"],
  ["anrufpause_probe", "Jetzt ein Versuch über place_call; er muss mit „pausiert“ scheitern."],
]);

function ganzeZahl(wert) {
  return Number.isInteger(wert) && Math.abs(wert) < HOECHSTE_ZAHL;
}

function istText(muster) {
  return (wert) => typeof wert === "string" && muster.test(wert);
}

function ausMenge(menge) {
  return (wert) => menge.has(wert);
}

function istWahrheit(wert) {
  return typeof wert === "boolean";
}

const PRUEFER = new Map([
  ["commit", istText(COMMIT_MUSTER)],
  ["gemeldet", istText(COMMIT_MUSTER)],
  ["teil", istText(TEIL_MUSTER)],
  ["zeile", istText(FREMDE_ZEILE)],
  ["id", istText(DEPLOY_ID)],
  ["migration", istText(MIGRATION_MUSTER)],
  ["check", istText(CHECK_MUSTER)],
  ["status", ausMenge(STATUS_WOERTER)],
  ["schritt", ausMenge(SCHRITTE)],
  ["name", ausMenge(EINSTELLUNGEN)],
  ["ereignis", ausMenge(EREIGNISSE)],
  ["ausliefern", ausMenge(AUSLIEFERN)],
  ["bauart", ausMenge(BAUARTEN)],
  ["dienst", ausMenge(DIENSTE)],
  ["umgebung", ausMenge(UMGEBUNGEN)],
  ["zustand", ausMenge(AUTODEPLOY_ZUSTAENDE)],
  ["zeit", istText(ZEITPUNKT)],
  ["schwelle", ganzeZahl],
  ["http", ganzeZahl],
  ["exit", ganzeZahl],
  ["anzahl", ganzeZahl],
  ["abgewiesen", ganzeZahl],
  ["anrufe", ganzeZahl],
  ["minuten", ganzeZahl],
  ["ms", ganzeZahl],
  ["schicht", istText(/^\d[a-z]?$/)],
  ["nummer", ganzeZahl],
  ["ok", istWahrheit],
  ["deploy", istWahrheit],
  ["hoertest", istWahrheit],
  ["an", istWahrheit],
]);

export class AusgabeVerweigert extends Error {
  constructor() {
    super("Ausgabe verweigert");
    this.name = "AusgabeVerweigert";
  }
}

export class Abbruch extends Error {
  constructor(schritt, http = null) {
    super("Abbruch");
    this.name = "Abbruch";
    this.schritt = schritt;
    this.http = http;
  }
}

export function statusWort(wert) {
  if (wert === null || wert === undefined) return "offen";
  return STATUS_WOERTER.has(wert) ? wert : "unbekannt";
}

function wertOhnePruefungAlsText(wert) {
  if (typeof wert === "boolean") return wert ? "ja" : "nein";
  return String(wert);
}

function wertText(name, wert) {
  const pruefer = PRUEFER.get(name);
  if (pruefer === undefined || !pruefer(wert)) throw new AusgabeVerweigert();
  return wertOhnePruefungAlsText(wert);
}

function zeileErlaubt(text) {
  const verdichtet = text.replace(TRENNER, "");
  return !VERBOTENE_ZEILEN.some((muster) => muster.test(text)) && !TELEFON.test(verdichtet);
}

export function zeileBauen(schluessel, werte = {}) {
  const vorlage = KATALOG.get(schluessel);
  if (vorlage === undefined) throw new AusgabeVerweigert();
  const text = vorlage.replace(PLATZHALTER, (_treffer, name) => {
    if (!Object.hasOwn(werte, name)) throw new AusgabeVerweigert();
    return wertText(name, werte[name]);
  });
  if (!zeileErlaubt(text)) throw new AusgabeVerweigert();
  return text;
}

function zeileKuerzen(zeile) {
  const ohneAdresse = zeile.replace(ADRESSE, ADRESSE_ERSATZ);
  return ohneAdresse.trim().slice(0, ZEILE_LAENGE);
}

export function fremdeZeilenMelden(ausgabe, text) {
  const zeilen = text
    .split(ZEILENENDE)
    .map(zeileKuerzen)
    .filter((zeile) => zeile !== "" && FREMDE_ZEILE.test(zeile) && zeileErlaubt(zeile));
  const abweichungen = zeilen.filter((zeile) => zeile.startsWith(ABWEICHUNG));
  const uebrige = zeilen.filter((zeile) => !zeile.startsWith(ABWEICHUNG));
  for (const zeile of [...abweichungen, ...uebrige.slice(-LETZTE_ZEILEN)]) ausgabe.melde("probe_auth_zeile", { zeile });
}

function maskenText(wert) {
  return MASKE_ERSETZUNGEN.reduce((text, [muster, ersatz]) => text.replace(muster, ersatz), wert);
}

function standardSchreiben(zeile) {
  stdout.write(zeile + "\n");
}

export function ausgabeAnlegen(schreiben = standardSchreiben) {
  return Object.freeze({
    melde(schluessel, werte) {
      schreiben(zeileBauen(schluessel, werte));
    },
    maskiere(geheimnisse) {
      const echte = geheimnisse.filter((wert) => typeof wert === "string" && wert !== "");
      for (const wert of echte) schreiben(MASKE_PRAEFIX + maskenText(wert));
    },
  });
}

function ausgabeWert(wert) {
  const text = wertOhnePruefungAlsText(wert);
  if (!zeileErlaubt(text)) throw new AusgabeVerweigert();
  return text;
}

export function ausgabenSchreiben(datei, werte) {
  const zeilen = Object.entries(werte).map(([name, wert]) => {
    if (!AUSGABE_NAME.test(name)) throw new AusgabeVerweigert();
    return name + "=" + ausgabeWert(wert);
  });
  appendFileSync(datei, zeilen.join("\n") + "\n");
}
