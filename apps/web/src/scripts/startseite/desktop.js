document.querySelector('[data-fassung="desktop"]')?.setAttribute("data-geladen", "");
import "../geschichte/desktop.js";
import { lassAnrufen } from "./assistenten.js";
import { lassAnnehmen } from "./annehmen.js";
import { einmalSichtbar } from "./einmal-sichtbar.js";
import { lassAmDesktopFliegen } from "./fluegel/desktop.js";

const fassung = document.querySelector('[data-fassung="desktop"]');
lassAnrufen(fassung);
lassAnnehmen(fassung.querySelector(".telefon"));
fassung.querySelectorAll("[data-einmal]").forEach(einmalSichtbar);
lassAmDesktopFliegen(fassung);
