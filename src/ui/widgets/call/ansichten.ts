import { eintrag } from "../gemeinsam/ist-objekt.ts";

interface Ansicht {
  phase: string;
  hudPhase: string;
  hudNamed?: string;
  hudEm?: string;
}

export const STATUS_VIEW: Readonly<Record<string, Ansicht>> = {
  queued: {
    phase: "dial",
    hudPhase: "Hermes is waiting for a free line.",
  },
  dialing: {
    phase: "dial",
    hudPhase: "Hermes is calling.",
    hudNamed: "Hermes is calling {name}.",
  },
  in_progress: {
    phase: "live",
    hudPhase: "Hermes is on the call.",
    hudNamed: "Hermes is speaking with {name}.",
  },
  completed: {
    phase: "done",
    hudPhase: "The call has ended.",
    hudNamed: "The call to {name} has ended.",
  },
  failed: {
    phase: "fail",
    hudPhase: "Nobody picked up.",
  },
  cancelled: {
    phase: "cancel",
    hudPhase: "The call was",
    hudEm: "cancelled.",
  },
};

export interface Lage {
  status: string;
  name: string;
  erreicht: unknown;
}

interface Ueberschrift {
  satz: string | undefined;
  mitName: boolean;
  betont: string | undefined;
}

export function ansichtFuer(status: string): Ansicht | undefined {
  return eintrag(STATUS_VIEW, status);
}

export function nenntPerson({ status, name, erreicht }: Lage): boolean {
  return erreicht === "person" && name !== "" && (status === "completed" || status === "failed");
}

export function gespraechGefuehrt(erreicht: unknown): boolean {
  return erreicht === "person" || erreicht === "mailbox";
}

export function ueberschrift(lage: Lage): Ueberschrift {
  const { status, name, erreicht } = lage;
  if (nenntPerson(lage)) return { satz: "Hermes was with {name}.", mitName: true, betont: undefined };
  const ansicht = ansichtFuer(status === "failed" && gespraechGefuehrt(erreicht) ? "completed" : status);
  const mitName = name !== "" && ansicht?.hudNamed !== undefined;
  return { satz: mitName ? ansicht.hudNamed : ansicht?.hudPhase, mitName, betont: ansicht?.hudEm };
}
