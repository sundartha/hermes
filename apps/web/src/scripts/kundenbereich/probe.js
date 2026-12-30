import { AUTH_STATE } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const copy = copyButton({
  button: document.getElementById("kb-probe-kopieren"),
  hint: document.getElementById("kb-probe-hinweis"),
  shown: document.getElementById("kb-probe-satz"),
  done: "konto.ideeInAblage",
  marked: "konto.ideeMarkiert",
  label: "konto.ideeKopieren",
});

section({
  select: ({ state }) => state === AUTH_STATE.AUTHENTICATED,
  draw() {
    copy.offer(t("konto.probe"));
  },
});
