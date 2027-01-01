export const ONLINE_WIDERRUF_SATZ = Object.freeze({
  de:
    "Du kannst dein Widerrufsrecht auch online unter https://sundartha.com/widerruf ausüben. " +
    "Wenn du diese Online-Funktion nutzt, übermitteln wir dir auf einem dauerhaften Datenträger " +
    "(z. B. durch eine E-Mail) unverzüglich eine Eingangsbestätigung mit Informationen zum Inhalt " +
    "der Widerrufserklärung sowie dem Datum und der Uhrzeit ihres Eingangs.",
  en:
    "You can also exercise your right of withdrawal online at https://sundartha.com/widerruf. " +
    "If you use this online function, we will send you without undue delay, on a durable medium " +
    "(e.g. by email), an acknowledgement of receipt with information on the content of the " +
    "withdrawal statement and the date and time of its receipt.",
});

export const SATZ_DAVOR = Object.freeze({
  de: "Du kannst dafür das unten stehende Muster-Widerrufsformular verwenden, das jedoch nicht vorgeschrieben ist.",
  en: "You may use the model withdrawal form below for this purpose, but it is not mandatory.",
});

export const ohneUmbruch = (text) => text.replaceAll("\u00AD", "").replace(/\s+/g, " ").trim();
