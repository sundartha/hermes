import {
  erreichtAus,
  gegenseitenAntwortAus,
  gegenseitenTexte,
  nurTelefonmenue,
  type Erreicht,
  type GegenseitenAntwort,
  type GegenseitenUrteil,
} from "../../begriffe/eingang.ts";

export const GEGENSEITEN_KLAUSEL =
  ' Ergaenze ausserdem "reached": wer am anderen Ende erreicht wurde, genau einer der Werte "person" (ein Mensch hat gesprochen), "mailbox" (nur ein Anrufbeantworter oder eine Mailbox) oder "nobody" (kein Mensch und keine Mailbox, z.B. nur ein Telefonmenue oder Stille). Ergaenze ausserdem "counterparty_answer": die Antwort der Gegenseite auf das Anliegen als {"kind": "agreed"|"declined", "text": "...", "quote": "..."} oder null. "agreed" gilt nur, wenn die Gegenseite AUSDRUECKLICH zugesagt oder bestaetigt hat, "declined" nur, wenn sie AUSDRUECKLICH abgelehnt hat. "text" ist EIN Satz mit dem Inhalt der Zusage oder Absage, hoechstens 200 Zeichen, in der Sprache der "summary", in eigenen Worten und nicht woertlich. "quote" ist das woertliche Zitat der Gegenseite aus dem Transkript, das die Antwort belegt. Ohne ein solches Zitat ist "counterparty_answer" null, ebenso wenn kein Mensch erreicht wurde. Eine Zusage des Assistenten oder ein Schweigen der Gegenseite ist keine Antwort.';

type Transkript = readonly { role?: string; text?: string }[];

interface ModellAntwort {
  reached?: unknown;
  counterparty_answer?: unknown;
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

function erreicht(antwort: ModellAntwort, transcript: Transkript): Erreicht | null {
  const reached = erreichtAus(antwort.reached);
  return reached !== "mailbox" && nurTelefonmenue(transcript) ? "nobody" : reached;
}

function belegteAntwort(antwort: unknown, { reached, transcript }: { reached: Erreicht | null; transcript: Transkript }): GegenseitenAntwort | null {
  const zitat: unknown = Reflect.get(Object(antwort), "quote");
  return zitatBelegt(zitat, transcript) ? gegenseitenAntwortAus(antwort, reached) : null;
}

export function gegenseitenUrteil(antwort: ModellAntwort, transcript: Transkript): GegenseitenUrteil {
  const reached = erreicht(antwort, transcript);
  return {
    reached,
    counterpartyAnswer: belegteAntwort(antwort.counterparty_answer, { reached, transcript }),
  };
}
