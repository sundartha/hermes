import { starte } from "./ablauf.js";

const geschichte = starte("desktop");

export const fuehrung = () => geschichte?.fuehrung() ?? null;
export const zeigeErneut = () => geschichte?.zeige(geschichte.stand);
