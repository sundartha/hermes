import { karteStarten } from "./karte.ts";

declare const window: Parameters<typeof karteStarten>[0];

karteStarten(window);
