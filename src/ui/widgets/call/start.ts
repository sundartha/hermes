import { feedbackAnbieten } from "../gemeinsam/feedback.ts";
import type { KartenFenster } from "./fenster.ts";
import { uebersetzungStarten } from "../gemeinsam/uebersetzung.ts";
import { Karte } from "./karte.ts";

const fenster: KartenFenster = window;
uebersetzungStarten(window);
new Karte(fenster).init();
feedbackAnbieten(window);
