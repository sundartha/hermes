import { AUTH_STATE, callsFrom } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { wireSheet } from "./blatt.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const besideNoCalls = byId("kb-ohne-anrufe");
const inCard = byId("kb-assistent");

const promptCopy = copyButton({
  button: byId("kb-auftrag-kopieren"),
  hint: byId("kb-auftrag-hinweis"),
  shown: byId("kb-auftrag"),
  done: "konto.auftragInAblage",
  marked: "konto.auftragMarkiert",
  label: "vb.kopieren",
});

function wireWindow(id) {
  const sheet = byId(id);
  const drawer = wireSheet(id);
  const openers = [...document.querySelectorAll(`[data-fenster="${id}"]`)];
  for (const opener of openers) {
    opener.addEventListener("click", () => {
      drawer.open();
      byId(`${id}-rumpf`).scrollTop = 0;
    });
  }
  sheet.addEventListener("close", () => openers.find((opener) => !opener.closest("[hidden]"))?.focus());
  return () => {
    if (sheet.open) drawer.shut();
  };
}

const shutWindow = wireWindow("kb-andere");

section({
  select: ({ state, data }) => (state === AUTH_STATE.AUTHENTICATED ? { hasCalls: callsFrom(data).length > 0 } : null),
  draw: (view) => {
    besideNoCalls.hidden = !view || view.hasCalls;
    inCard.hidden = !view?.hasCalls;
    promptCopy.offer(t("vb.auftrag"));
    if (!view) shutWindow();
  },
});
