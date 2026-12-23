export const INVALID_LANGUAGE = "invalid_language";

export const invalidLanguageBody = (): { error: string; code: string } => ({
  error: INVALID_LANGUAGE,
  code: INVALID_LANGUAGE,
});
