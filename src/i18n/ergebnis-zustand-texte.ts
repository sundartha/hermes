import { ERGEBNIS_SAETZE, ERGEBNIS_SCHLUESSEL } from "../ui/widget-i18n.js";

const GRUND_DE: Readonly<Record<string, string>> = {
  "menu-only": "Nicht erledigt: Erreicht wurde nur eine Menü-Ansage, keine Person.",
  mailbox: "Nicht erledigt: Erreicht wurde nur eine Mailbox, keine Person.",
  declined: "Nicht erledigt: Die Gegenseite hat abgelehnt.",
  "content-guardrail": "Nicht erledigt: Der Anruf wurde von der Inhaltsprüfung des Sprachdienstes beendet.",
  "provider-error": "Nicht erledigt: Der Sprachdienst hat den Anruf wegen eines Fehlers beendet.",
};

const GRUND_FR: Readonly<Record<string, string>> = {
  "menu-only": "Non effectué : seul un menu vocal a été atteint, aucune personne.",
  mailbox: "Non effectué : seule une messagerie vocale a été atteinte, aucune personne.",
  declined: "Non effectué : votre interlocuteur a refusé.",
  "content-guardrail": "Non effectué : l'appel a été interrompu par le contrôle de contenu du service vocal.",
  "provider-error": "Non effectué : le service vocal a interrompu l'appel à cause d'une erreur.",
};

interface TerminTexte {
  offen: string;
  bestaetigt: string;
  gegenseite: string;
  fehlt: string;
}

const TERMIN_DE: TerminTexte = {
  offen: "Zum Termin wurde nichts bestätigt. Nächster Schritt: den Stand direkt bei der Gegenseite klären.",
  bestaetigt: "Bestätigt von {who}. Datum des Termins: {date}. Uhrzeit: {time}.",
  gegenseite: "der Gegenseite",
  fehlt: "nicht genannt",
};

const TERMIN_FR: TerminTexte = {
  offen: "Rien n'a été confirmé pour le rendez-vous. Prochaine étape : vérifier la situation directement auprès de votre interlocuteur.",
  bestaetigt: "Confirmé par {who}. Date du rendez-vous : {date}. Heure : {time}.",
  gegenseite: "votre interlocuteur",
  fehlt: "non précisée",
};

function vorbefuellt(grund: Readonly<Record<string, string>>, termin: TerminTexte): Record<string, string> {
  const texte: Record<string, string> = {
    [ERGEBNIS_SAETZE.terminOffen]: termin.offen,
    [ERGEBNIS_SAETZE.terminBestaetigt]: termin.bestaetigt,
    [ERGEBNIS_SAETZE.gegenseite]: termin.gegenseite,
    [ERGEBNIS_SAETZE.nichtGenannt]: termin.fehlt,
  };
  for (const [kennwort, original] of Object.entries(ERGEBNIS_SAETZE.grund)) texte[original] = grund[kennwort] ?? "";
  return texte;
}

export const ERGEBNIS_BESTAND = Object.freeze({
  name: "ergebnis",
  schluessel: ERGEBNIS_SCHLUESSEL,
  vorbefuellt: Object.freeze({
    de: vorbefuellt(GRUND_DE, TERMIN_DE),
    fr: vorbefuellt(GRUND_FR, TERMIN_FR),
  }),
});
