import { AUTH_STATE } from "../../lib/api.js";
import { wireSheet } from "./blatt.js";
import { section } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const opener = byId("kb-gespraechsdaten-oeffnen");
const sheet = byId("kb-gespraechsdaten");
const sheetBody = byId("kb-gespraechsdaten-rumpf");
const drawer = wireSheet("kb-gespraechsdaten");

opener.addEventListener("click", () => {
  drawer.open();
  sheetBody.scrollTop = 0;
});
sheet.addEventListener("close", () => opener.focus({ preventScroll: true }));
section({
  select: ({ state }) => state === AUTH_STATE.AUTHENTICATED,
  draw: (signedIn) => {
    if (!signedIn && sheet.open) drawer.shut();
  },
});
