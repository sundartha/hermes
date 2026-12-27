import {
  erreichtAus,
  gegenseitenAntwortAus,
  gegenseitenTexte,
  nurTelefonmenue,
  type Erreicht,
  type GegenseitenAntwort,
  type GegenseitenUrteil,
} from "../../begriffe/eingang.ts";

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
