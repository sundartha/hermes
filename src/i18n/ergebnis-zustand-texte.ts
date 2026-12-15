interface ErgebnisSaetze {
  grund: Readonly<Record<string, string>>;
  terminOffen: string;
  terminBestaetigt: string;
  gegenseite: string;
  nichtGenannt: string;
}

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

function inSprache(saetze: ErgebnisSaetze, grund: Readonly<Record<string, string>>, termin: TerminTexte): Record<string, string> {
  const texte: Record<string, string> = {
    [saetze.terminOffen]: termin.offen,
    [saetze.terminBestaetigt]: termin.bestaetigt,
    [saetze.gegenseite]: termin.gegenseite,
    [saetze.nichtGenannt]: termin.fehlt,
  };
  for (const [kennwort, original] of Object.entries(saetze.grund)) texte[original] = grund[kennwort] ?? "";
  return texte;
}

export function ergebnisVorbefuellung(saetze: ErgebnisSaetze): Readonly<Record<string, Readonly<Record<string, string>>>> {
  return Object.freeze({
    de: inSprache(saetze, GRUND_DE, TERMIN_DE),
    fr: inSprache(saetze, GRUND_FR, TERMIN_FR),
  });
}
