import { defineMiddleware } from "astro:middleware";
import { Window } from "happy-dom";
import { GERMAN_HOME_PATH, HOME_PATH } from "./lib/routes.js";
import { zeigeSprache } from "./scripts/sprachwahl.js";

const OHNE_AUSFUEHREN = { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true };

function setzeDeutschEinWieDerBrowser(html) {
  const fenster = new Window({ settings: OHNE_AUSFUEHREN });
  const seite = new fenster.DOMParser().parseFromString(html, "text/html");
  zeigeSprache("de", seite);
  for (const link of seite.querySelectorAll(`a[href="${HOME_PATH}"], a[href^="${HOME_PATH}#"]`)) {
    link.setAttribute("href", link.getAttribute("href").replace(HOME_PATH, GERMAN_HOME_PATH));
  }
  return `<!DOCTYPE html>${seite.documentElement.outerHTML}`;
}

export const onRequest = defineMiddleware(async ({ url }, next) => {
  const antwort = await next();
  if (`${url.pathname.replace(/\/$/, "")}/` !== GERMAN_HOME_PATH) return antwort;
  return new Response(setzeDeutschEinWieDerBrowser(await antwort.text()), antwort);
});
