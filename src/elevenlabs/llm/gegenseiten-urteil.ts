import {
  gegenseitenTexte,
  gueltigerZeitpunkt,
  type GegenseitenUrteil,
  type TerminBeleg,
} from "../../begriffe/eingang.ts";

export const BESTAETIGUNGS_KLAUSEL =
  ' Ergaenze ausserdem "confirmed_by_counterparty" (true nur, wenn die Gegenseite das Ergebnis AUSDRUECKLICH bestaetigt hat, z.B. "ja, Dienstag um 10 Uhr passt"; sonst false), "confirmation_quote" (das woertliche Zitat der Gegenseite aus dem Transkript, das die Bestaetigung belegt, sonst null), "declined" (true nur, wenn die Gegenseite den Auftrag ausdruecklich abgelehnt hat, sonst false) und "mailbox_only" (true nur, wenn ausser einem Anrufbeantworter oder einer Mailbox niemand erreicht wurde; sonst false). Eine Zusage des Assistenten oder ein Schweigen der Gegenseite ist keine Bestaetigung. Ergaenze ausserdem "appointment_task" (true nur, wenn der Auftrag einen Termin betrifft, also vereinbaren, verschieben oder absagen; sonst false), "appointment_at" (Datum und Uhrzeit des vereinbarten, verschobenen oder abgesagten Termins als "YYYY-MM-DDTHH:MM" oder "YYYY-MM-DD", nur wenn im Transkript genannt, sonst null) und "confirmed_by" (Name der bestaetigenden Person, woertlich wie von der Gegenseite genannt, sonst null).';

type Transkript = readonly { role?: string; text?: string }[];

interface ModellAntwort {
  confirmed_by_counterparty?: unknown;
  confirmation_quote?: unknown;
  declined?: unknown;
  mailbox_only?: unknown;
  appointment_task?: unknown;
  appointment_at?: unknown;
  confirmed_by?: unknown;
}

function normalisiert(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function zitatBelegt(zitat: unknown, transcript: Transkript): boolean {
  if (typeof zitat !== "string") return false;
  const gesucht = normalisiert(zitat);
  if (gesucht === "") return false;
  return gegenseitenTexte(transcript).some((text) => normalisiert(text).includes(gesucht));
}

function terminBeleg(antwort: ModellAntwort, transcript: Transkript): TerminBeleg {
  const name = antwort.confirmed_by;
  return {
    at: gueltigerZeitpunkt(antwort.appointment_at),
    confirmedBy: zitatBelegt(name, transcript) ? String(name).trim() : null,
  };
}

export function gegenseitenUrteil(antwort: ModellAntwort, transcript: Transkript): GegenseitenUrteil {
  return {
    confirmed: antwort.confirmed_by_counterparty === true && zitatBelegt(antwort.confirmation_quote, transcript),
    declined: antwort.declined === true,
    ...(antwort.mailbox_only === true && { mailbox: true }),
    ...(antwort.appointment_task === true && { appointment: terminBeleg(antwort, transcript) }),
  };
}
