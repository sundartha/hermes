import { feedbackAnbieten } from "../gemeinsam/feedback.ts";
import { mount } from "../gemeinsam/fluegel-animation.ts";
import { setzeRuhendenFluegel } from "../gemeinsam/fluegel-ruhend.ts";
import { uebersetzungStarten } from "../gemeinsam/uebersetzung.ts";
import { hinweisZeigen, nummerZeigen } from "./karte.ts";

uebersetzungStarten(window);
setzeRuhendenFluegel({ HermesWingCanvas: { mount } }, document);
nummerZeigen(document, MutationObserver);
hinweisZeigen(document, MutationObserver);
feedbackAnbieten(window);
