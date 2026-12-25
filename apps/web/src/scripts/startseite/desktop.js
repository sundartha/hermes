document.querySelector('[data-fassung="desktop"]')?.setAttribute("data-geladen", "");
import "../geschichte/desktop.js";
import { lassAnrufen } from "./assistenten.js";
import { lassAnnehmen } from "./annehmen.js";

const start = document.querySelector('[data-fassung="desktop"] .start');
lassAnrufen(start);
lassAnnehmen(start.querySelector(".telefon"));
