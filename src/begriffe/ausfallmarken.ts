export interface Ausfallmarker {
  id: string;
  code: string;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  lastAttemptAt: string | null;
  reportedAt: string | null;
  deliveredChannels: string | null;
  closedAt: string | null;
}

export type Markerpruefung = (marker: Ausfallmarker | undefined) => boolean;

export interface Markerverwaltung {
  beanspruchMarker: (auftrag: { code: string; nowMs: number; istFaellig: Markerpruefung }) => Promise<boolean>;
  offeneMarkerSchliessen: (auftrag: { istZuSchliessen: (code: string) => boolean; nowMs: number }) => Promise<number>;
  offeneMarkerListe: () => Promise<Ausfallmarker[]>;
}
