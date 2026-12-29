import { AUTH_STATE, callsFrom } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const FEW = 2;
const area = document.getElementById("kb-ideen");
const hint = document.getElementById("kb-ideen-hinweis");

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

section({
  select: ({ state, data }) => state === AUTH_STATE.AUTHENTICATED && callsFrom(data).length <= FEW,
  draw(few) {
    area.hidden = !few;
    for (const { key, copy } of ideas) copy.offer(t(key), t("konto.ideenText"));
  },
});
