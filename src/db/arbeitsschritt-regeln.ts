export interface Fristen {
  anweisung: number;
  sperre: number;
}

export interface OffenerSchritt {
  kunde: string | null;
  bekannteFristen: Fristen | null;
}

interface Anschluss {
  art: "neu" | "anschliessen" | "fremder Kunde";
  kunde: string | null;
}

export function anschluss({ offen, kunde }: { offen: OffenerSchritt | null; kunde: string | null }): Anschluss {
  if (!offen) return { art: "neu", kunde };
  if (kunde === null || offen.kunde === null || offen.kunde === kunde) return { art: "anschliessen", kunde: offen.kunde ?? kunde };
  return { art: "fremder Kunde", kunde: offen.kunde };
}

const KEINE_FRIST = 0;

export function engereFrist(bestehendMs: number, gewuenschtMs: number): number {
  return bestehendMs === KEINE_FRIST ? gewuenschtMs : Math.min(bestehendMs, gewuenschtMs);
}
