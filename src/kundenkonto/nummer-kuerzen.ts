const ITU_LANDESVORWAHL = "[17]|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|\\d{3}";
const MIT_DREI_VERDECKTEN_ZIFFERN = new RegExp(`^\\+(${ITU_LANDESVORWAHL})(\\d{3})\\d{3,}(\\d{2})$`);
const SICHTBARE_ENDZIFFERN = 2;

export function gekuerzteNummer(e164: string | null): string | null {
  if (!e164) return null;
  if (!MIT_DREI_VERDECKTEN_ZIFFERN.test(e164)) return `••• ${e164.slice(-SICHTBARE_ENDZIFFERN)}`;
  return e164.replace(MIT_DREI_VERDECKTEN_ZIFFERN, "+$1 $2 ••• $3");
}
