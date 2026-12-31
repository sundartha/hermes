import { feedbackAnbieten } from "../gemeinsam/feedback.ts";
import { mount } from "../gemeinsam/fluegel-animation.ts";
import { setzeRuhendenFluegel } from "../gemeinsam/fluegel-ruhend.ts";
import { uebersetzungStarten } from "../gemeinsam/uebersetzung.ts";
import { anrufeZeigen, nummerGliedern, nutzungZeigen } from "./karte.ts";

uebersetzungStarten(window);
setzeRuhendenFluegel({ HermesWingCanvas: { mount } }, document);
nutzungZeigen(document, MutationObserver);
anrufeZeigen(document, MutationObserver, window);
nummerGliedern(document, MutationObserver);
feedbackAnbieten(window);
