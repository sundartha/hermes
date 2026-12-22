import { fehlerText } from "./fehler-text.ts";

export interface PausenSpeicher {
  anrufpauseGelesen?: () => Promise<unknown>;
}

export async function anrufpauseGilt(store: PausenSpeicher): Promise<boolean> {
  try {
    if (!store.anrufpauseGelesen) throw new Error("kein Leseweg für die Anrufpause");
    return (await store.anrufpauseGelesen()) === true;
  } catch (fehler) {
    console.error("[anrufpause] nicht lesbar, gilt als aktiv:", fehlerText(fehler));
    return true;
  }
}
