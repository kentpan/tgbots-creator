"use client";

import { useMemo, useState } from "react";
import { ChevronDown, Plus, Search, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LOCALE_KEY_PATTERN } from "@/services/menu-config";

/** 追加语言时可选择的标准语言 key（ISO 639-1；列表支持搜索与自定义 key） */
export const STANDARD_LOCALE_KEYS = [
  "de", "fr", "es", "ru", "ja", "ko", "pt", "it", "ar", "tr", "id", "vi", "th", "uk", "pl", "nl",
] as const;

/** 单条文案的多语言值：中文 + 其他语言（en 固定存在，其余为追加语言） */
export interface I18nTextValue {
  zh: string;
  i18n: Record<string, string>;
}

export function makeI18nTextValue(zh: string, extra: Record<string, string> = {}): I18nTextValue {
  return { zh, i18n: { ...extra } };
}

const fieldClass =
  "w-full rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs leading-relaxed resize-y";

function LocaleTag({ locale, className }: { locale: string; className?: string }) {
  const palette =
    locale === "zh"
      ? "border-red-200 bg-red-50 text-red-700"
      : locale === "en"
        ? "border-blue-200 bg-blue-50 text-blue-700"
        : "border-emerald-200 bg-emerald-50 text-emerald-700";
  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center rounded border px-1.5 text-[10px] font-semibold uppercase ${palette} ${className ?? ""}`}
    >
      {locale === "zh" ? "中" : locale.toUpperCase()}
    </span>
  );
}

export interface I18nTextFieldProps {
  idPrefix: string;
  label: string;
  description?: string;
  value: I18nTextValue;
  onChange: (next: I18nTextValue) => void;
  /** 文本框行数（1 = 单行输入框） */
  rows?: number;
  maxLength?: number;
  /** 中文/英文表单字段名（无 JS 提交时按名称读取） */
  zhName?: string;
  enName?: string;
  extraNameFor?: (locale: string) => string;
  /** 本弹窗内其他文案已使用过的语言 key（下拉候选，便于复用） */
  knownLocales?: string[];
}

/**
 * v4.0.9 统一文案输入组件：中文文案 + 「中」tag + 英文文案 + 「EN」tag + ➕；
 * 点 ➕ 弹出添加语言面板（语言 key 自定义下拉：顶部搜索框本地实时筛选，已配置的语言带 tag，
 * 当前文案已配置的语言默认选中 + 文案输入框 + 提交）。留空 = 不发送 / 不显示该文案。
 */
export function I18nTextField({
  idPrefix,
  label,
  description,
  value,
  onChange,
  rows = 2,
  maxLength = 3500,
  zhName,
  enName,
  extraNameFor,
  knownLocales = [],
}: I18nTextFieldProps) {
  const [open, setOpen] = useState(false);
  const [pickLocale, setPickLocale] = useState("de");
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [listOpen, setListOpen] = useState(true);
  const extraLocales = Object.keys(value.i18n).filter((locale) => locale !== "en");
  const inputMode = rows <= 1;

  /** 当前文案各语言是否已配置（中文固定；英文与其他语言以值存在为准） */
  const configuredValue = (locale: string): string | undefined =>
    locale === "zh" ? value.zh : value.i18n[locale];

  /** 候选 key：中文、英文、标准 key、本弹窗其他文案已使用的 key（去重） */
  const candidates = useMemo(() => {
    const all = ["zh", "en", ...STANDARD_LOCALE_KEYS, ...knownLocales, ...extraLocales];
    return [...new Set(all.filter((key) => LOCALE_KEY_PATTERN.test(key)))];
  }, [knownLocales, extraLocales]);

  const query = search.trim().toLowerCase();
  const filtered = candidates.filter((key) => !query || key.includes(query));
  const customCandidate =
    query && LOCALE_KEY_PATTERN.test(query) && !candidates.includes(query) ? query : null;

  const openPanel = (next: boolean) => {
    if (next) {
      // 当前文案已配置追加语言 → 默认选中第一个并带出其文案；否则选中第一个未配置的标准 key
      const firstConfigured = extraLocales[0];
      const firstFree = STANDARD_LOCALE_KEYS.find((key) => !(key in value.i18n)) ?? STANDARD_LOCALE_KEYS[0];
      const pick = firstConfigured ?? firstFree;
      setPickLocale(pick);
      setDraft(configuredValue(pick) ?? "");
      setSearch("");
      setListOpen(true);
    }
    setOpen(next);
  };

  const pick = (locale: string) => {
    setPickLocale(locale);
    setDraft(configuredValue(locale) ?? "");
    setListOpen(false);
    setSearch("");
  };

  const renderField = (
    locale: string,
    text: string,
    name: string | undefined,
    setText: (next: string) => void,
  ) => {
    const common = {
      id: `${idPrefix}-${locale}`,
      name,
      value: text,
      maxLength,
      "aria-label": `${label}（${locale}）`,
      className: fieldClass,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) =>
        setText(event.target.value),
    };
    return inputMode ? <input type="text" {...common} /> : <textarea rows={rows} {...common} />;
  };

  const submitLocale = () => {
    const locale = pickLocale.trim().toLowerCase();
    const text = draft.replace(/\r\n?/g, "\n");
    if (!LOCALE_KEY_PATTERN.test(locale)) return;
    if (locale === "zh") onChange({ ...value, zh: text });
    else onChange({ ...value, i18n: { ...value.i18n, [locale]: text } });
    setOpen(false);
  };

  return (
    <div className="space-y-1">
      <span className="block text-[13px] font-medium text-foreground">{label}</span>
      {description ? (
        <span className="block text-xs leading-relaxed text-muted-foreground">{description}</span>
      ) : null}
      <div className="space-y-1.5">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            {renderField("zh", value.zh, zhName, (zh) => onChange({ ...value, zh }))}
          </div>
          <LocaleTag locale="zh" className="mt-1.5" />
          <div className="min-w-0 flex-1">
            {renderField("en", value.i18n.en ?? "", enName, (en) =>
              onChange({ ...value, i18n: { ...value.i18n, en } }),
            )}
          </div>
          <LocaleTag locale="en" className="mt-1.5" />
          <Popover open={open} onOpenChange={openPanel}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={`为「${label}」添加语言`}
                title="添加语言"
                className="mt-1 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded border border-dashed border-input text-muted-foreground transition-colors hover:border-primary hover:text-primary"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 space-y-2 p-3">
              <p className="text-xs font-semibold">添加语言</p>
              {/* 语言 key 自定义下拉：顶部搜索框本地实时筛选；已配置的语言显示 tag */}
              <div className="relative">
                <div className="flex items-center gap-1.5 rounded-md border border-input bg-background px-2">
                  <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <input
                    type="text"
                    value={search}
                    onFocus={() => setListOpen(true)}
                    onChange={(event) => {
                      setSearch(event.target.value);
                      setListOpen(true);
                    }}
                    placeholder="搜索语言 key，如 de / fr"
                    aria-label="搜索语言 key"
                    className="h-8 w-full bg-transparent font-mono text-xs outline-none placeholder:text-muted-foreground"
                  />
                  <button
                    type="button"
                    onClick={() => setListOpen((prev) => !prev)}
                    aria-label="展开或收起语言 key 列表"
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted"
                  >
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${listOpen ? "rotate-180" : ""}`} aria-hidden />
                  </button>
                </div>
                {!listOpen ? (
                  <button
                    type="button"
                    onClick={() => {
                      setListOpen(true);
                    }}
                    className="mt-1 flex w-full cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-2 py-1.5 text-left font-mono text-xs hover:bg-muted"
                    aria-label={`当前语言 key ${pickLocale}，点击更换`}
                  >
                    <LocaleTag locale={pickLocale} />
                    <span className="flex-1">{pickLocale}</span>
                    {configuredValue(pickLocale) !== undefined ? (
                      <span className="font-sans text-[11px] text-muted-foreground">已配置</span>
                    ) : null}
                  </button>
                ) : null}
                {listOpen ? (
                  <ul
                    role="listbox"
                    aria-label="语言 key 列表"
                    className="mt-1 max-h-48 overflow-auto rounded-md border border-input bg-background py-0.5"
                  >
                    {filtered.map((key) => {
                      const configured = configuredValue(key) !== undefined;
                      const selected = key === pickLocale;
                      return (
                        <li key={key}>
                          <button
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onClick={() => pick(key)}
                            className={`flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left font-mono text-xs hover:bg-muted ${
                              selected ? "bg-primary/10" : ""
                            }`}
                          >
                            <span className="flex-1">{key}</span>
                            {configured ? <LocaleTag locale={key} /> : null}
                          </button>
                        </li>
                      );
                    })}
                    {customCandidate ? (
                      <li>
                        <button
                          type="button"
                          role="option"
                          aria-selected={false}
                          onClick={() => pick(customCandidate)}
                          className="flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left font-mono text-xs hover:bg-muted"
                        >
                          <span className="flex-1">使用自定义 key：{customCandidate}</span>
                        </button>
                      </li>
                    ) : null}
                    {filtered.length === 0 && !customCandidate ? (
                      <li className="px-2 py-1.5 font-sans text-[11px] text-muted-foreground">无匹配的语言 key</li>
                    ) : null}
                  </ul>
                ) : null}
              </div>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={3}
                maxLength={maxLength}
                placeholder={`${pickLocale} 语言的「${label}」文案`}
                aria-label="该语言的文案"
                className={fieldClass}
              />
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-muted-foreground">带 tag = 该语言已为本文案配置</span>
                <button
                  type="button"
                  onClick={submitLocale}
                  disabled={!LOCALE_KEY_PATTERN.test(pickLocale.trim().toLowerCase())}
                  className="cursor-pointer rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
                >
                  提交
                </button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        {extraLocales.map((locale) => (
          <div key={locale} className="flex items-start gap-2 pl-0.5">
            <LocaleTag locale={locale} className="mt-1.5" />
            <div className="min-w-0 flex-1">
              {renderField(locale, value.i18n[locale] ?? "", extraNameFor?.(locale), (text) =>
                onChange({ ...value, i18n: { ...value.i18n, [locale]: text } }),
              )}
            </div>
            <button
              type="button"
              aria-label={`移除 ${locale} 文案`}
              onClick={() => {
                const next = { ...value.i18n };
                delete next[locale];
                onChange({ ...value, i18n: next });
              }}
              className="mt-1.5 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
