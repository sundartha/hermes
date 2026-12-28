import { eintrag } from "../gemeinsam/ist-objekt.ts";

export const WING_STATUS_IDLE = "idle";
export const WING_STATUS_CONNECTING = "connecting";

const DURCHMESSER_FAKTOR = 2;
const RING_RADIUS_PX = 74;
const RING_CIRCUMFERENCE = DURCHMESSER_FAKTOR * Math.PI * RING_RADIUS_PX;
const RING_ARC_DIALING_PX = 110;
const RING_ARC_IN_PROGRESS_PX = 270;
const RING_ARC_INTERRUPTED_DASH_PX = 37;
const RING_ARC_INTERRUPTED_GAP_PX = 23;

export interface Ring {
  cls: string;
  dash: string;
}

export interface Ansicht {
  phase: string;
  wingStatus: string;
  pillLabel: string;
  pillClass: string;
  dot: boolean;
  hudPhase: string;
  hudNamed?: string;
  hudEm?: string;
  ringPreset: Ring;
}

export const RING_PRESET_DEFAULT: Ring = { cls: "ring", dash: `${String(RING_CIRCUMFERENCE)} 0` };

const RING_DIALING: Ring = { cls: "ring ring--spin ring--accent", dash: `${String(RING_ARC_DIALING_PX)} ${String(RING_CIRCUMFERENCE - RING_ARC_DIALING_PX)}` };
const RING_INTERRUPTED: Ring = { cls: "ring ring--muted", dash: `${String(RING_ARC_INTERRUPTED_DASH_PX)} ${String(RING_ARC_INTERRUPTED_GAP_PX)}` };

export const STATUS_VIEW: Readonly<Record<string, Ansicht>> = {
  queued: {
    phase: "dial",
    wingStatus: WING_STATUS_CONNECTING,
    pillLabel: "Waiting for a line",
    pillClass: "pill pill--active",
    dot: true,
    hudPhase: "Hermes is waiting for a free line.",
    ringPreset: RING_DIALING,
  },
  dialing: {
    phase: "dial",
    wingStatus: WING_STATUS_CONNECTING,
    pillLabel: "Connecting",
    pillClass: "pill pill--active",
    dot: true,
    hudPhase: "Hermes is calling.",
    hudNamed: "Hermes is calling {name}.",
    ringPreset: RING_DIALING,
  },
  in_progress: {
    phase: "live",
    wingStatus: "working",
    pillLabel: "Live",
    pillClass: "pill pill--active",
    dot: true,
    hudPhase: "Hermes is on the call.",
    hudNamed: "Hermes is speaking with {name}.",
    ringPreset: { cls: "ring ring--spin ring--accent-strong", dash: `${String(RING_ARC_IN_PROGRESS_PX)} ${String(RING_CIRCUMFERENCE - RING_ARC_IN_PROGRESS_PX)}` },
  },
  completed: {
    phase: "done",
    wingStatus: "success",
    pillLabel: "Completed",
    pillClass: "pill pill--done",
    dot: false,
    hudPhase: "The call has ended.",
    hudNamed: "The call to {name} has ended.",
    ringPreset: { cls: "ring ring--accent-solid", dash: `${String(RING_CIRCUMFERENCE)} 0` },
  },
  failed: {
    phase: "fail",
    wingStatus: "error",
    pillLabel: "Failed",
    pillClass: "pill pill--muted",
    dot: false,
    hudPhase: "Nobody picked up.",
    ringPreset: RING_INTERRUPTED,
  },
  cancelled: {
    phase: "cancel",
    wingStatus: "error",
    pillLabel: "Cancelled",
    pillClass: "pill pill--muted",
    dot: false,
    hudPhase: "The call was",
    hudEm: "cancelled.",
    ringPreset: RING_INTERRUPTED,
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
