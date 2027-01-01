import { t } from "../../lib/i18n.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const AREAS = [
  { area: "kb-ideen", hint: "kb-ideen-hinweis", resting: () => t("konto.ideenText") },
  { area: "kb-probe", hint: "kb-probe-hinweis", resting: () => "" },
];

const sentences = AREAS.flatMap(({ area, hint, resting }) =>
  [...document.getElementById(area).querySelectorAll("[data-idee]")].map((button) => ({
    key: button.dataset.idee,
    resting,
    copy: copyButton({
      button,
      hint: document.getElementById(hint),
      shown: button.closest(".kb-idee").querySelector("q"),
      done: "konto.ideeInAblage",
      marked: "konto.ideeMarkiert",
      label: "konto.ideeKopieren",
    }),
  })),
);

section({
  select: () => null,
  draw() {
    for (const { key, resting, copy } of sentences) copy.offer(t(key), resting());
  },
});
