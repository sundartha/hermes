type ErgebnisSaetze = Readonly<Record<"person" | "mailbox" | "nobody" | "content-guardrail" | "provider-error", string>>;

const SAETZE_DE: ErgebnisSaetze = {
  person: "Eine Person",
  mailbox: "Nur eine Mailbox",
  nobody: "Niemand",
  "content-guardrail": "Der Anruf wurde von der Inhaltsprüfung des Sprachdienstes beendet.",
  "provider-error": "Der Sprachdienst hat den Anruf wegen eines Fehlers beendet.",
};

const SAETZE_FR: ErgebnisSaetze = {
  person: "Une personne",
  mailbox: "Seulement une messagerie vocale",
  nobody: "Personne",
  "content-guardrail": "L'appel a été interrompu par le contrôle de contenu du service vocal.",
  "provider-error": "Le service vocal a interrompu l'appel à cause d'une erreur.",
};

function inSprache(original: ErgebnisSaetze, saetze: ErgebnisSaetze): Record<string, string> {
  return {
    [original.person]: saetze.person,
    [original.mailbox]: saetze.mailbox,
    [original.nobody]: saetze.nobody,
    [original["content-guardrail"]]: saetze["content-guardrail"],
    [original["provider-error"]]: saetze["provider-error"],
  };
}

export function ergebnisVorbefuellung(original: ErgebnisSaetze): Readonly<Record<string, Readonly<Record<string, string>>>> {
  return Object.freeze({ de: inSprache(original, SAETZE_DE), fr: inSprache(original, SAETZE_FR) });
}
