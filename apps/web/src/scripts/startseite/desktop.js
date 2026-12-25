document.querySelector('[data-fassung="desktop"]')?.setAttribute("data-geladen", "");
import "../geschichte/desktop.js";
import { lassAnrufen } from "./assistenten.js";

lassAnrufen(document.querySelector('[data-fassung="desktop"] .start'));
