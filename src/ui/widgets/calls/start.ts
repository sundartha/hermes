import { feedbackAnbieten } from "../gemeinsam/feedback.ts";
import { karteStarten } from "./karte.ts";

declare const window: Parameters<typeof karteStarten>[0];

karteStarten(window);
feedbackAnbieten(globalThis.window);
