export interface Fristen {
  anweisung: number;
  sperre: number;
}

export interface OffenerSchritt {
  kunde: string | null;
  bekannteFristen: Fristen | null;
}

interface Anschluss {
  art: "anschliessen" | "fremder Kunde";
  kunde: string;
}

export function anschluss({ offen, kunde }: { offen: OffenerSchritt; kunde: string }): Anschluss {
  if (offen.kunde === null || offen.kunde === kunde) return { art: "anschliessen", kunde };
  return { art: "fremder Kunde", kunde: offen.kunde };
}

const KEINE_FRIST = 0;

export function engereFrist(bestehendMs: number, gewuenschtMs: number): number {
  return bestehendMs === KEINE_FRIST ? gewuenschtMs : Math.min(bestehendMs, gewuenschtMs);
}
