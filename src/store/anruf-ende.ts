interface AnrufEndeFelder {
  status: string;
  endedAt?: string | null;
}

interface AnrufZusammenfassung {
  summary?: string | null;
}

export function setzeEnde(call: AnrufEndeFelder, { status, endedAt }: { status: string; endedAt: string }): void {
  Object.assign(call, { status, endedAt });
}

export function setzeZusammenfassung(call: AnrufZusammenfassung, summary: string | null): void {
  Object.assign(call, { summary });
}
