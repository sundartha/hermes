import { AUTH_STATE, callsFrom } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const FEW = 2;
const ROOM_FOR_ONE_IDEA_REM = 16;
const area = document.getElementById("kb-ideen");
const hint = document.getElementById("kb-ideen-hinweis");
const roll = document.getElementById("kb-anrufe-rolle");
const list = document.getElementById("kb-anrufliste");

let count = 0;

const ideas = [...area.querySelectorAll("[data-idee]")].map((button) => ({
  key: button.dataset.idee,
  copy: copyButton({
    button,
    hint,
    shown: button.closest(".kb-idee").querySelector("q"),
    done: "konto.ideeInAblage",
    marked: "konto.ideeMarkiert",
    label: "konto.ideeKopieren",
  }),
}));

function roomBelowCalls() {
  const { overflowY, paddingBottom } = getComputedStyle(roll);
  if (overflowY !== "auto") return false;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return roll.clientHeight - parseFloat(paddingBottom) - list.offsetHeight >= ROOM_FOR_ONE_IDEA_REM * rem;
}

function applyVisibility() {
  area.hidden = !count || (count > FEW && !roomBelowCalls());
}

const resized = new ResizeObserver(applyVisibility);
for (const element of [roll, list]) resized.observe(element);

section({
  select: ({ state, data }) => (state === AUTH_STATE.AUTHENTICATED ? callsFrom(data).length : 0),
  draw(calls) {
    count = calls;
    applyVisibility();
    for (const { key, copy } of ideas) copy.offer(t(key), t("konto.ideenText"));
  },
});
