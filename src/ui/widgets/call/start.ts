import type { KartenFenster } from "./fenster.ts";
import { Karte } from "./karte.ts";

const fenster: KartenFenster = window;
new Karte(fenster).init();
