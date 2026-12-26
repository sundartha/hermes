export const AUSWERTUNG = Object.freeze({
  OFFEN: "offen",
  FERTIG: "fertig",
  NICHT_MOEGLICH: "nicht_moeglich",
} as const);

export type Auswertung = (typeof AUSWERTUNG)[keyof typeof AUSWERTUNG];
