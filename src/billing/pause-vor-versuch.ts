const KUERZESTE_PAUSE_MS = 250;
const FAKTOR_JE_WIEDERHOLUNG = 2;

export function pauseVorVersuchMs(wiederholung: number, zufall: number): number {
  return KUERZESTE_PAUSE_MS * FAKTOR_JE_WIEDERHOLUNG ** (wiederholung - 1) * (1 + zufall);
}
