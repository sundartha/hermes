document.querySelector('[data-fassung="handy"]')?.setAttribute("data-geladen", "");
import "../geschichte/handy.js";
import "./handy/abheben.js";
import "./handy/auftritt.js";
import "./handy/einrasten.js";
import "./handy/fluegel.js";
import "./handy/klingeln.js";
import "./handy/seitenende.js";
import { einmalSichtbar } from "./einmal-sichtbar.js";

document.querySelectorAll('[data-fassung="handy"] [data-einmal]').forEach(einmalSichtbar);
