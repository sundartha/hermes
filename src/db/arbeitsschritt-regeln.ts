export interface OffenerSchritt {
  kunde: string | null;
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
