import type { TgApiLang } from "./tgapi-config";

export interface TgApiLanguagePolicy {
  lang: TgApiLang;
  values: readonly string[];
}

export const TGAPI_LANGUAGE_POLICIES: readonly TgApiLanguagePolicy[] = [
  { lang: "zh", values: ["中文", "chinese"] },
  { lang: "en", values: ["english", "英文"] },
];

export function resolveTgApiLanguageValue(value: string | undefined | null): TgApiLang | null {
  const input = (value ?? "").trim().toLowerCase();
  if (!input) return null;
  for (const policy of TGAPI_LANGUAGE_POLICIES) {
    if (policy.values.some((candidate) => candidate.toLowerCase() === input)) {
      return policy.lang;
    }
  }
  return null;
}
