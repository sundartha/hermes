import { MCP_URL } from "../../lib/agent-docs.js";
import { AUTH_STATE } from "../../lib/api.js";
import { fuelleText, t } from "../../lib/i18n.js";
import { copyText } from "../gestaltung/kopieren.js";
import { wireSheet } from "./blatt.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const DIRECT_HASH = "#verbinden";

const byId = (id) => document.getElementById(id);
const opener = byId("kb-verbinden");
const sheet = byId("kb-vb");
const body = byId("kb-vb-weg");
const address = byId("kb-vb-adresse");
const pasteNote = byId("kb-vb-einsetzen");
const link = byId("kb-vb-link");
const options = [...sheet.querySelectorAll(".kb-vb-wahl")];

const drawer = wireSheet({ sheet, handle: byId("kb-vb-kopf"), closeButton: byId("kb-vb-zu") });
const promptCopy = copyButton({
  button: byId("kb-vb-auftrag-kopieren"),
  hint: byId("kb-vb-auftrag-hinweis"),
  shown: byId("kb-vb-auftragstext"),
  done: "konto.auftragInAblage",
  marked: "konto.auftragMarkiert",
  label: "vb.kopieren",
});
const addressCopy = copyButton({
  button: byId("kb-vb-adresse-kopieren"),
  hint: byId("kb-vb-adresse-hinweis"),
  shown: address,
  done: "konto.adresseInAblage",
  marked: "konto.adresseMarkiert",
});

let chosen = options[0];
let openWhenSignedIn = window.location.hash === DIRECT_HASH;

function drawWay() {
  const { name, url, adresse } = chosen.dataset;
  const named = { name: name ?? t("konto.deineKi") };
  const fill = (id, key, values = named) => fuelleText(byId(id), key, values);
  for (const option of options) option.setAttribute("aria-pressed", String(option === chosen));
  fill("kb-vb-name", name ? "konto.verbinde" : "konto.jedeKi");
  for (const id of ["kb-vb-oeffnen", "kb-vb-bestaetigen"]) byId(id).hidden = !url;
  for (const id of ["kb-vb-auftrag", "kb-vb-einfuegen"]) byId(id).hidden = Boolean(url);
  fill("kb-vb-oeffnen-titel", "konto.hermesOeffnen");
  fill("kb-vb-fragt", "konto.fragtEinmal");
  fill("kb-vb-einfuegen-titel", "konto.einfuegen");
  fill("kb-vb-sagt", "konto.sagtDir", { name: name ?? t("konto.sie") });
  fill("kb-vb-adresse-wozu", url ? "konto.vonHand" : "konto.fragtAdresse");
  pasteNote.hidden = !adresse;
  if (adresse) fill("kb-vb-einsetzen", "konto.kopiertBeimOeffnen");
  if (url) {
    link.href = url;
    fill("kb-vb-link", "konto.inOeffnen");
  }
  promptCopy.offer(byId("kb-vb-auftragstext").textContent);
  addressCopy.offer(MCP_URL);
}

function choose(option) {
  chosen = option;
  drawWay();
  body.scrollTop = 0;
}

function open() {
  drawer.open();
  body.scrollTop = 0;
}

link.addEventListener("click", async () => {
  const option = chosen;
  if (!option.dataset.adresse) return;
  const copied = await copyText(MCP_URL, address);
  if (option !== chosen) return;
  fuelleText(pasteNote, copied ? "konto.adresseEinfuegen" : "konto.adresseSelbst", { name: option.dataset.name });
});
for (const option of options) option.addEventListener("click", () => choose(option));
opener.addEventListener("click", open);
sheet.addEventListener("close", () => opener.focus({ preventScroll: true }));

section({
  select: ({ state }) => state === AUTH_STATE.AUTHENTICATED,
  draw: (signedIn) => {
    opener.hidden = !signedIn;
    if (!signedIn) {
      if (sheet.open) drawer.shut();
      return;
    }
    drawWay();
    if (!openWhenSignedIn) return;
    openWhenSignedIn = false;
    open();
  },
});
