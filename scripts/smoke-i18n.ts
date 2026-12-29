/**
 * i18n 文案注册表冒烟测试（v4.0.9，无网络/无数据库）：
 * 运行：npx tsx scripts/smoke-i18n.ts
 *
 * 覆盖：注册表解析（中文默认 / 英文默认 / 显式覆盖 / 显式空串 = 不发送）、追加语言回退链
 * （未填写 → 中文配置 → 中文默认；英文未配置 → 内置英文默认）、语言协商顺序（会话偏好 →
 * language_code 仅命中已配置语言 → 默认中文；TGAPI 申请机器人非中文一律英文）、模板渲染
 * （{{var}} 与 {{#var}} 条件段）、菜单/键盘按钮多语言文案、TGAPI 文案（追加语言、显式空串、
 * 平台按钮文案表）与客服支持文案解析。
 */
import {
  BOT_TEXT_DEF_MAP,
  BOT_TEXT_DEFS,
  createBotTextResolver,
  negotiateBotLocale,
  parseBotTexts,
  parseBotTextsI18n,
  renderBotTextTemplate,
  resolveBotText,
  supportedBotLocales,
  type BotTextSource,
} from "@/services/bot-messages";
import { localizedButtonText, parseTextI18n } from "@/services/menu-config";
import { parseCustomKeyboardConfig, renderCustomKeyboardMarkup } from "@/services/custom-keyboard";
import {
  normalizeTgApiSection,
  negotiateTgApiLang,
  resolveTgApiTexts,
  resolveTgApiSystemTexts,
  supportedTgApiLocales,
  TGAPI_TEXTS_EN,
  TGAPI_TEXTS_ZH,
  tgApiPlatformLabels,
} from "@/services/tgapi-config";
import { supportTextsFromResolver, SUPPORT_TEXT_DEFAULTS_EN, SUPPORT_TEXT_KEYS } from "@/services/support-texts";

let passed = 0;
const failures: string[] = [];
function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed += 1;
    console.log(`  ok  ${label}`);
  } else {
    failures.push(label);
    console.log(`FAIL  ${label}`, detail === undefined ? "" : JSON.stringify(detail));
  }
}

function main(): void {
  console.log("== 1. 注册表完整性 ==");
  const keys = BOT_TEXT_DEFS.map((def) => def.key);
  check("key 无重复", new Set(keys).size === keys.length);
  check("每条文案都有英文默认值", BOT_TEXT_DEFS.every((def) => typeof def.en === "string" && def.en.length > 0));
  check("每条文案都有分组且分组已登记", BOT_TEXT_DEFS.every((def) => typeof def.group === "string"));

  console.log("== 2. 解析与空串语义 ==");
  const source: BotTextSource = {
    texts: { start_welcome: "自定义中文欢迎", help_text: "" },
    textsI18n: { en: { help_text: "Custom EN help", start_keyboard: "" }, de: { start_welcome: "Willkommen" } },
  };
  check("中文显式覆盖优先", resolveBotText(source, "start_welcome", "zh") === "自定义中文欢迎");
  check("中文显式空串 = 不发送", resolveBotText(source, "help_text", "zh") === "");
  check("英文显式覆盖", resolveBotText(source, "help_text", "en") === "Custom EN help");
  check("英文未配置取英文默认值", resolveBotText(source, "start_welcome", "en") === BOT_TEXT_DEF_MAP.start_welcome.en);
  check("英文显式空串保留", resolveBotText(source, "start_keyboard", "en") === "");
  check("追加语言显式配置", resolveBotText(source, "start_welcome", "de") === "Willkommen");
  check("追加语言缺失 → 中文配置（含空串语义）", resolveBotText(source, "help_text", "de") === "");
  check("追加语言缺失 → 中文默认值", resolveBotText(source, "menu_hint", "de") === BOT_TEXT_DEF_MAP.menu_hint.defaultValue && resolveBotText(source, "menu_hint", "en") === BOT_TEXT_DEF_MAP.menu_hint.en);
  check("未知 key 返回空串", resolveBotText(source, "no_such_key", "zh") === "");
  check("已配置语言集合", JSON.stringify(supportedBotLocales(source)) === JSON.stringify(["zh", "en", "de"]));
  const parsed = parseBotTextsI18n({ en: { a: "x", b: 1 }, zh_CN: { a: "y" }, bad: { a: "z" }, de: "str", "fr-ca": { a: "w" } });
  check("textsI18n 解析只保留合法语言与字符串值", JSON.stringify(parsed) === JSON.stringify({ en: { a: "x" }, "fr-ca": { a: "w" } }), parsed);
  check("texts 解析只保留字符串值", JSON.stringify(parseBotTexts({ a: "x", b: 2 })) === JSON.stringify({ a: "x" }));

  console.log("== 3. 语言协商（与 @grammyjs/i18n 默认协商器同序）==");
  const supported = ["zh", "en", "de"];
  check("会话已选语言优先", negotiateBotLocale({ remembered: "en", languageCode: "zh-CN", supported }) === "en");
  check("会话语言未配置时忽略", negotiateBotLocale({ remembered: "fr", languageCode: "zh-CN", supported }) === "zh");
  check("language_code zh* → 中文", negotiateBotLocale({ languageCode: "zh-Hans", supported }) === "zh");
  check("language_code 命中已配置语言", negotiateBotLocale({ languageCode: "de-DE", supported }) === "de");
  check("language_code 未命中 → 默认语言（普通机器人中文）", negotiateBotLocale({ languageCode: "fr", supported, nonZhDefault: "zh" }) === "zh");
  check("language_code 未命中 → 默认语言（TGAPI 英文）", negotiateBotLocale({ languageCode: "fr", supported, nonZhDefault: "en" }) === "en");
  check("无 language_code → 默认语言", negotiateBotLocale({ languageCode: undefined, supported }) === "zh");

  console.log("== 4. 模板渲染 ==");
  const t = createBotTextResolver(source, "de", { bot_name: "Demo", first_name: "" });
  check(
    "基础变量渲染（追加语言 + 变量）",
    t("start_welcome") === "Willkommen" &&
      createBotTextResolver({ texts: { help_text: "帮助 {{bot_name}}" }, textsI18n: {} }, "zh", { bot_name: "Demo" })("help_text") === "帮助 Demo",
  );
  check(
    "条件段：变量为空时整段不输出",
    renderBotTextTemplate("A{{#name}} {{name}}{{/name}}B", { name: "" }) === "AB" && renderBotTextTemplate("A{{#name}} {{name}}{{/name}}B", { name: "x" }) === "A xB",
  );
  check("未提供变量渲染为空串", renderBotTextTemplate("<{{missing}}>", {}) === "<>");

  console.log("== 5. 菜单 / 键盘按钮多语言文案 ==");
  const i18n = parseTextI18n({ en: "My Tickets", de: "Meine Tickets" });
  check("中文 = text", localizedButtonText("zh", { text: "我的工单", textI18n: i18n }) === "我的工单");
  check("英文取 textI18n.en", localizedButtonText("en", { text: "我的工单", textI18n: i18n }) === "My Tickets");
  check("其他语言取自身，未填写用中文", localizedButtonText("de", { text: "我的工单", textI18n: i18n }) === "Meine Tickets" && localizedButtonText("fr", { text: "我的工单", textI18n: i18n }) === "我的工单" && localizedButtonText("fr", { text: "我的工单" }) === "我的工单");
  const kb = parseCustomKeyboardConfig({
    options: { resize: true, persistent: false, oneTime: false, inputPlaceholder: "" },
    root: { rows: [{ id: "r1", buttons: [{ id: "b1", kind: "text", text: "提交工单", textI18n: { en: "Submit" } }] }] },
  });
  const firstLabel = (locale: string): string => {
    const first = renderCustomKeyboardMarkup(kb!, locale).keyboard.flat()[0];
    return typeof first === "string" ? first : first.text;
  };
  const kbEn = firstLabel("en");
  const kbZh = firstLabel("zh");
  check("键盘按钮按语言渲染", kbEn === "Submit" && kbZh === "提交工单", { kbEn, kbZh });

  console.log("== 6. TGAPI 文案 ==");
  const tg = normalizeTgApiSection({
    enabled: true,
    verificationMethodId: 1,
    texts: {
      zh: { start: "中文开始", helpText: "中文帮助" },
      en: { start: "", unknownFunc: "Unknown {{func}}" },
      de: { start: "Los geht's" },
    },
  });
  check("TGAPI 中文覆盖", resolveTgApiTexts(tg, "zh").start === "中文开始");
  check("TGAPI 英文显式空串保留", resolveTgApiTexts(tg, "en").start === "");
  check("TGAPI 英文未配置取英文默认", resolveTgApiTexts(tg, "en").askPhone === TGAPI_TEXTS_EN.askPhone);
  check("TGAPI 未配置任何语言时非中文用户一律英文", resolveTgApiTexts(normalizeTgApiSection({ enabled: true }), "fr").start === TGAPI_TEXTS_EN.start);
  check("TGAPI 追加语言显式配置", resolveTgApiTexts(tg, "de").start === "Los geht's");
  check("TGAPI 追加语言缺失 → 中文配置 → 中文默认", resolveTgApiTexts(tg, "de").helpText === "中文帮助" && resolveTgApiTexts(tg, "de").unknownFunc === TGAPI_TEXTS_ZH.unknownFunc && resolveTgApiTexts(tg, "de").askPhone === TGAPI_TEXTS_ZH.askPhone);
  check("TGAPI 默认配置中文/英文内置值", resolveTgApiTexts(normalizeTgApiSection({ enabled: true }), "zh").start === TGAPI_TEXTS_ZH.start && resolveTgApiTexts(normalizeTgApiSection({ enabled: true }), "en").start === TGAPI_TEXTS_EN.start);
  check("TGAPI 语言集合", JSON.stringify(supportedTgApiLocales(tg)) === JSON.stringify(["zh", "en", "de"]));
  check("TGAPI 协商：会话偏好 → language_code（仅已配置语言）→ 非中文一律英文", negotiateTgApiLang(tg, undefined, "de") === "de" && negotiateTgApiLang(tg, undefined, "zh-TW") === "zh" && negotiateTgApiLang(tg, undefined, "en-US") === "en" && negotiateTgApiLang(tg, undefined, "fr") === "en" && negotiateTgApiLang(tg, "zh", "de") === "zh");
  const sys = resolveTgApiSystemTexts(tg, "zh");
  check("系统提示带参模板", sys.gateBanActive(12).includes("12") && sys.languageHelp("en").includes("English"));
  const labels = tgApiPlatformLabels(resolveTgApiTexts(tg, "en"));
  check("平台按钮文案表（英文 Desktop / Other）", labels.desktop === "Desktop" && labels.other === "Other" && Object.keys(labels).length === 8);
  check("平台按钮文案表（中文 桌面端）", tgApiPlatformLabels(resolveTgApiTexts(tg, "zh")).desktop === "桌面端");
  check("平台按钮文案置空 = 不显示该按钮", Object.keys(tgApiPlatformLabels({ ...resolveTgApiTexts(tg, "zh"), platformLabelOther: "" })).length === 7);

  console.log("== 7. 客服支持文案 ==");
  const support = supportTextsFromResolver((key) => resolveBotText({ texts: {}, textsI18n: {} }, key, "zh"));
  check("全部支持文案键有中文默认值", SUPPORT_TEXT_KEYS.every((key) => typeof support[key] === "string"));
  check("支持文案英文默认值齐全", SUPPORT_TEXT_KEYS.every((key) => typeof SUPPORT_TEXT_DEFAULTS_EN[key] === "string"));
  const supportEn = supportTextsFromResolver((key) => resolveBotText({ texts: {}, textsI18n: { en: { support_title: "Support" } } }, key, "en"));
  check("支持文案英文：显式覆盖 + 默认值回退", supportEn.title === "Support" && supportEn.welcome === SUPPORT_TEXT_DEFAULTS_EN.welcome);
  const supportDe = supportTextsFromResolver((key) => resolveBotText({ texts: { support_title: "自定义标题" }, textsI18n: {} }, key, "de"));
  check("支持文案追加语言：未填写取中文配置", supportDe.title === "自定义标题" && supportDe.welcome === support.welcome);

  console.log(`\n${passed} 项通过，${failures.length} 项失败`);
  if (failures.length > 0) process.exit(1);
}

main();
