import { histogrammWirft } from "./messung-wirft.js";
import { WARTEZEIT } from "./wartezeit-export.js";

const wartezeit = histogrammWirft(WARTEZEIT);

export const WERFENDE_WARTEZEIT_UMGEBUNG = wartezeit.umgebung;
export const gescheiterteMessungen = wartezeit.gescheitert;
