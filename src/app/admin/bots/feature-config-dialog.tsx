"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ListTree, X } from "lucide-react";
import { EditorMobileSwitch } from "@/components/admin/editor-mobile-switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { GateUnlockSwitches } from "@/components/admin/gate-unlock-switches";
import {
  SIM_SUPPORT_BUTTONS,
  TgSimulator,
  type TgSimulatorHandle,
} from "@/components/admin/tg-simulator";
import { TgApiBotGroupsPanel } from "@/components/admin/tgapi-bot-groups-panel";
import { useRealGroups } from "@/components/admin/use-real-groups";
import { CustomKeyboardDesigner } from "@/components/admin/custom-keyboard-dialog";
import { emptyKeyboardOptions } from "@/components/admin/custom-keyboard-editor";
import { parseCustomKeyboardConfig, type CustomKeyboardConfig } from "@/services/custom-keyboard";
import { ConfigPanel } from "@/components/admin/config-panel";
import { SubmitButton } from "@/components/admin/submit-button";
import { TgApiGatePanel } from "@/components/admin/tgapi-gate-panel";
import { MenuDesignerFields } from "@/components/admin/menu-designer-fields";
import {
  CommandMenuConfigFields,
  type CommandLibraryItem,
} from "@/app/admin/bots/command-menu-dialog";
import { saveBotFeatureConfigAction } from "./actions";
import {
  BOT_TEXT_DEF_MAP,
  BOT_TEXT_DEFS,
  BOT_TEXT_GROUPS,
  DEFAULT_START_WELCOME_TEXT,
} from "@/services/bot-messages";
import { I18nTextField, makeI18nTextValue, type I18nTextValue } from "@/components/admin/i18n-text-field";
import {
  DesignerBasicInfo,
  designerInputClass,
  parseDesignerProfile,
  parseDesignerTgApiCfg,
  type DesignerBotInfo,
} from "../tgapi/bot-designer-shared";
import { useDesignerSimChat } from "../tgapi/use-designer-sim-chat";
import {
  emptyMenuConfig,
  parseBotMenuConfig,
  countMenuStats,
  renderMenuTemplate,
  type BotMenuConfig,
} from "@/services/menu-config";
import type { CustomKeyboardButton } from "@/services/custom-keyboard";
import {
  parseBotFeatureConfig,
  type GateFeatureConfig,
} from "@/services/bot-feature-config";
import type { AdPreviewMessage } from "@/components/admin/tg-simulator";
import { SUPPORT_TEXT_DEFAULTS } from "@/services/support-texts";

/** v4.0.3 广告配置选项（服务端页面传入；telegramHtml 与发布管道同源，含联盟头） */
export interface AdCampaignOption {
  id: string;
  title: string;
  contentType: "text" | "media";
  telegramHtml: string;
  media: { type: "photo" | "video"; url: string }[];
  pin: boolean;
  /** v4.0.4 内嵌按钮文字行列（仅 label 供仿真屏展示；URL 不下发前端） */
  buttons?: { text: string }[][];
  /** 佣金联盟开启时的联盟名（列表/预览标注用；未开启 = null） */
  allianceName: string | null;
}

/**
 * 机器人管理「功能配置」弹窗（v2.3 重构：独立组件，不再与 TGAPI 弹窗共用 variant 分支）：
 *
 * 数据驱动模型（单一事实源）：
 * - 左侧 = 配置状态（feature 开关 / menu / keyboard / joinVerify / gate），全部为弹窗 state；
 * - 右侧 = 固定仿真屏容器（TgSimulator），配置经 props 实时呈现 —— 开关只切换「哪些配置
 *   生效」，仿真屏随配置变化即时渲染，不改容器、不做两套仿真屏。
 *
 * 模块：基本信息 / 加群验证 / 门禁解锁 / 功能开关（消息内嵌按钮 ⇄ 自定义键盘互斥 +
 * 指令菜单独立）/ 真实群组。保存走 saveBotFeatureConfigAction（仅落库；部署统一在仿真 APP 按群组执行）。
 */

interface FeatureDraft {
  /** 互斥界面开关：inline=内嵌按钮 / keyboard=自定义键盘 / none=全关（配置保留） */
  uiMode: "inline" | "keyboard" | "none";
  commandsEnabled: boolean;
  gateMenuRequired: boolean;
  gateKeyboardRequired: boolean;
  gateCommandsRequired: boolean;
  gateCommandsRelock: boolean;
  joinVerifyEnabled: boolean;
  gateEnabled: boolean;
  /** v3.0.6 群管家套件三面板开关（参数字段 uncontrolled 直接随表单提交） */
  checkinEnabled: boolean;
  keywordsEnabled: boolean;
  moderationEnabled: boolean;
  /** v4.0.3 广告配置面板开关 */
  adBotEnabled: boolean;
  /** v4.0.3 关联的广告 id 有序列表（数组顺序 = 发布顺序；兼容旧单值展开） */
  adCampaignIds: string[];
}

function readFeatureDraft(bot?: DesignerBotInfo): FeatureDraft {
  if (!bot) {
    return {
      uiMode: "none",
      commandsEnabled: false,
      gateMenuRequired: false,
      gateKeyboardRequired: false,
      gateCommandsRequired: false,
      gateCommandsRelock: false,
      joinVerifyEnabled: false,
      gateEnabled: false,
      checkinEnabled: false,
      keywordsEnabled: false,
      moderationEnabled: false,
      adBotEnabled: false,
      adCampaignIds: [],
    };
  }
  const feature = parseBotFeatureConfig(bot.config, false);
  const uiMode: FeatureDraft["uiMode"] = feature.keyboard.enabled
    ? "keyboard"
    : feature.menu.enabled
      ? "inline"
      : "none";
  return {
    uiMode,
    commandsEnabled: feature.commands.enabled,
    gateMenuRequired: feature.gateMenuRequired === true,
    gateKeyboardRequired: feature.gateKeyboardRequired === true,
    gateCommandsRequired: feature.gateCommandsRequired === true,
    gateCommandsRelock: feature.gateCommandsRelock === true,
    joinVerifyEnabled: feature.joinVerify.enabled,
    gateEnabled: feature.gate.enabled,
    checkinEnabled: feature.checkin.enabled,
    keywordsEnabled: feature.keywords.enabled,
    moderationEnabled: feature.moderation.enabled,
    adBotEnabled: feature.adBot.enabled,
    adCampaignIds: feature.adBot.campaignIds,
  };
}

function readMenuDraft(bot?: DesignerBotInfo): BotMenuConfig {
  if (!bot) return emptyMenuConfig();
  try {
    const parsed = JSON.parse(bot.menuConfig) as {
      content?: BotMenuConfig["content"];
      root?: BotMenuConfig["root"];
    };
    if (parsed.root && Array.isArray(parsed.root.rows)) {
      return {
        content: parsed.content ?? emptyMenuConfig().content,
        root: parsed.root,
      } as BotMenuConfig;
    }
  } catch {
    /* 坏数据按空菜单处理 */
  }
  return emptyMenuConfig();
}

function readWelcomeText(bot?: DesignerBotInfo): string {
  // v3.0.2：文本框默认回填产品默认文案（用户要求所有文案默认可见可编辑）；
  // 清空保存 = 删除 welcomeText 键，运行时回落 texts.start_welcome / 内置默认。
  if (!bot) return DEFAULT_START_WELCOME_TEXT;
  try {
    const parsed = JSON.parse(bot.config) as { welcomeText?: unknown };
    const value = parsed.welcomeText;
    return typeof value === "string" && value.trim() ? value : DEFAULT_START_WELCOME_TEXT;
  } catch {
    return DEFAULT_START_WELCOME_TEXT;
  }
}

/** v3.0.2 文案配置中心：读 bots.config.texts（key → 文案；缺失/坏数据回落默认值） */
function readBotTexts(bot?: DesignerBotInfo): Record<string, string> {
  let saved: Record<string, unknown> = {};
  if (bot) {
    try {
      const parsed = JSON.parse(bot.config) as { texts?: unknown };
      if (parsed.texts && typeof parsed.texts === "object" && !Array.isArray(parsed.texts)) {
        saved = parsed.texts as Record<string, unknown>;
      }
    } catch {
      /* 坏数据按未配置处理 */
    }
  }
  const merged: Record<string, string> = {};
  for (const def of BOT_TEXT_DEFS) {
    const value = saved[def.key];
    merged[def.key] = typeof value === "string" ? value : def.defaultValue;
  }
  return merged;
}

/**
 * v4.0.9 i18n 文案：读 bots.config.textsI18n（语言 → key → 文案）；英文缺失时预填注册表英文默认值，
 * 其余追加语言原样回显。
 */
function readBotTextsI18n(bot?: DesignerBotInfo): Record<string, Record<string, string>> {
  let saved: Record<string, unknown> = {};
  if (bot) {
    try {
      const parsed = JSON.parse(bot.config) as { textsI18n?: unknown };
      if (parsed.textsI18n && typeof parsed.textsI18n === "object" && !Array.isArray(parsed.textsI18n)) {
        saved = parsed.textsI18n as Record<string, unknown>;
      }
    } catch {
      /* 坏数据按未配置处理 */
    }
  }
  const merged: Record<string, Record<string, string>> = {};
  for (const [locale, node] of Object.entries(saved)) {
    if (node && typeof node === "object" && !Array.isArray(node)) {
      const entries: Record<string, string> = {};
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (typeof value === "string") entries[key] = value;
      }
      if (Object.keys(entries).length > 0) merged[locale] = entries;
    }
  }
  const en: Record<string, string> = { ...(merged.en ?? {}) };
  for (const def of BOT_TEXT_DEFS) {
    if (typeof en[def.key] !== "string") en[def.key] = def.en || def.defaultValue;
  }
  merged.en = en;
  return merged;
}

/** 通用机器人键盘保存在 bots.config.customKeyboard 顶层；兼容旧版 tgapi 子段。 */
function readCustomKeyboard(bot?: DesignerBotInfo): CustomKeyboardConfig | null {
  if (!bot) return null;
  try {
    const parsed = JSON.parse(bot.config) as {
      customKeyboard?: unknown;
      tgapi?: { customKeyboard?: unknown };
    };
    return (
      parseCustomKeyboardConfig(parsed.customKeyboard) ??
      parseCustomKeyboardConfig(parsed.tgapi?.customKeyboard)
    );
  } catch {
    return null;
  }
}

export function FeatureConfigDialog({
  bot,
  methods,
  library,
  campaigns,
  trigger,
  triggerClassName,
}: {
  bot?: DesignerBotInfo;
  methods: { id: number; name: string; enabled: boolean; type: string }[];
  /** 指令库（SSR 按当前机器人过滤后的可见指令：内置 + 全局/群组/本机器人自定义） */
  library: CommandLibraryItem[];
  /** v4.0.2 广告配置列表（服务端预转换 Telegram HTML + 媒体 URL，供下拉与仿真预览） */
  campaigns: AdCampaignOption[];
  trigger: React.ReactNode;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<"config" | "preview">("config");
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const cfg = useMemo(() => parseDesignerTgApiCfg(bot), [bot]);
  const keyboardConfig = useMemo(() => readCustomKeyboard(bot), [bot]);
  const profile = useMemo(() => parseDesignerProfile(bot), [bot]);
  const suffix = bot ? String(bot.id) : "new";
  const botDisplayName = bot?.username ? `@${bot.username}` : bot?.name ?? "机器人";

  // —— 配置状态（单一事实源；每次打开按最新已保存数据重置） ——
  const [feature, setFeature] = useState<FeatureDraft>(() => readFeatureDraft(bot));
  const [menu, setMenu] = useState<BotMenuConfig>(() => readMenuDraft(bot));
  const [welcomeText, setWelcomeText] = useState(() => readWelcomeText(bot));
  const [botTexts, setBotTexts] = useState<Record<string, string>>(() => readBotTexts(bot));
  /** v4.0.9 其他语言文案（语言 key → key → 文案；en 固定存在） */
  const [botTextsI18n, setBotTextsI18n] = useState<Record<string, Record<string, string>>>(() =>
    readBotTextsI18n(bot),
  );
  /** v3.0.3 默认文案区块默认收起（避免配置页被撑出数屏高度） */
  const [textsOpen, setTextsOpen] = useState(false);
  const [kbPayload, setKbPayload] = useState<string>(() =>
    keyboardConfig ? JSON.stringify(keyboardConfig) : "",
  );
  const [privacyMode, setPrivacyMode] = useState(profile.privacyMode);
  const [selectedCommandIds, setSelectedCommandIds] = useState<number[]>(profile.commandIds);
  /** v3.0.4 指令菜单面板「验证交互方式」开关（通用组件，随功能配置保存） */
  const [commandPrivateReply, setCommandPrivateReply] = useState(
    () => parseBotFeatureConfig(bot?.config ?? "{}", false).commandInteraction.privateReply,
  );
  const [commandLockUser, setCommandLockUser] = useState(
    () => parseBotFeatureConfig(bot?.config ?? "{}", false).commandInteraction.lockUser,
  );
  const featureGate = useMemo<GateFeatureConfig>(() => {
    if (!bot) return { enabled: false, verificationMethodId: null };
    return parseBotFeatureConfig(bot.config, false).gate;
  }, [bot]);
  const joinVerifyOverride = useMemo(() => {
    if (!bot) return {} as { timeout_seconds?: number; max_attempts?: number };
    return {
      timeout_seconds: parseBotFeatureConfig(bot.config, false).joinVerify.override?.timeout_seconds,
      max_attempts: parseBotFeatureConfig(bot.config, false).joinVerify.override?.max_attempts,
    };
  }, [bot]);
  /** v3.0.6 群管家套件参数默认值（uncontrolled input 的 defaultValue 来源） */
  const groupOps = useMemo(() => parseBotFeatureConfig(bot?.config ?? "{}", false), [bot]);

  useEffect(() => {
    if (open) {
      const draft = readFeatureDraft(bot);
      // v4.0.3：清理已被删除广告的悬挂引用（保存时即落库为干净列表）
      const known = new Set(campaigns.map((item) => item.id));
      draft.adCampaignIds = draft.adCampaignIds.filter((id) => known.has(id));
      setFeature(draft);
      setMenu(readMenuDraft(bot));
      setWelcomeText(readWelcomeText(bot));
      setBotTexts(readBotTexts(bot));
      setKbPayload(keyboardConfig ? JSON.stringify(keyboardConfig) : "");
      setPrivacyMode(profile.privacyMode);
      setSelectedCommandIds(profile.commandIds);
      const featureInteraction = parseBotFeatureConfig(bot?.config ?? "{}", false).commandInteraction;
      setCommandPrivateReply(featureInteraction.privateReply);
      setCommandLockUser(featureInteraction.lockUser);
    }
  }, [open, bot, keyboardConfig, profile, campaigns]);

  const patch = (partial: Partial<FeatureDraft>): void =>
    setFeature((prev) => ({ ...prev, ...partial }));

  // v4.0.3 广告配置多选 + 排序操作（开启面板后勾选广告，↑↓ 调整发布顺序）
  const toggleAdCampaign = (id: string): void => {
    setFeature((prev) => ({
      ...prev,
      adCampaignIds: prev.adCampaignIds.includes(id)
        ? prev.adCampaignIds.filter((item) => item !== id)
        : [...prev.adCampaignIds, id],
    }));
  };
  const moveAdCampaign = (index: number, delta: -1 | 1): void => {
    setFeature((prev) => {
      const next = [...prev.adCampaignIds];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return { ...prev, adCampaignIds: next };
    });
  };
  const removeAdCampaign = (id: string): void => {
    setFeature((prev) => ({ ...prev, adCampaignIds: prev.adCampaignIds.filter((item) => item !== id) }));
  };

  // 子编辑器在 commit 后通过 effect 回传变更；宿主直接更新待保存载荷。
  const handleKbConfigChange = useCallback((config: CustomKeyboardConfig): void => {
    setKbPayload(config.root.rows.length === 0 ? "" : JSON.stringify(config));
  }, []);
  const currentKb = useMemo<CustomKeyboardConfig>(() => {
    if (!kbPayload) return { options: emptyKeyboardOptions(), root: { rows: [] } };
    try {
      return JSON.parse(kbPayload) as CustomKeyboardConfig;
    } catch {
      return { options: emptyKeyboardOptions(), root: { rows: [] } };
    }
  }, [kbPayload]);

  // —— 仿真屏（固定容器，配置驱动） ——
  const simRef = useRef<TgSimulatorHandle>(null);
  const sim = useDesignerSimChat({ simRef, cfg });
  const realGroups = useRealGroups({
    botId: bot ? String(bot.id) : null,
    enabled: open && Boolean(bot),
  });
  const realGroupTitle = realGroups.groups[0]?.chatTitle?.trim() || "My Bot Group";
  const [simNodeId, setSimNodeId] = useState("root");
  const simulatorConfig = useMemo<BotMenuConfig>(
    () => ({ content: menu.content, root: menu.root }),
    [menu],
  );
  // v4.0.3 广告配置仿真预览：开启并选择广告后，右侧仿真屏按发布样式依次渲染
  // 每条所选广告的消息（telegramHtml / 媒体 URL 由服务端页面预转换 —— 含联盟头，
  // 与真实发布完全同一管道；顺序 = 广告配置面板的排序）
  const adPreviewList = useMemo<AdPreviewMessage[]>(() => {
    if (!feature.adBotEnabled) return [];
    const list: AdPreviewMessage[] = [];
    for (const id of feature.adCampaignIds) {
      const campaign = campaigns.find((item) => item.id === id);
      if (!campaign) continue;
      list.push({
        title: campaign.title,
        telegramHtml: campaign.telegramHtml,
        media: campaign.media,
        pin: campaign.pin,
        buttons: campaign.buttons,
      });
    }
    return list;
  }, [feature.adBotEnabled, feature.adCampaignIds, campaigns]);
  const adPreview = adPreviewList.length > 0 ? adPreviewList : null;

  // 仿真屏键盘按钮点击响应（replyKeyboard 面板）：按按钮配置给出真实语义预览
  const handleSimReplyClick = (button: CustomKeyboardButton): void => {
    if (button.kind === "web_app" && button.url) {
      window.open(button.url, "_blank", "noopener");
      return;
    }
    const simAppend = (from: "bot" | "user", text: string): void => {
      simRef.current?.appendMessage("dm", { from, text });
    };
    simAppend("user", button.text);
    const action = button.action;
    if (!action) {
      simAppend("bot", "（该按钮未配置点击后的交互：机器人不会响应）");
      return;
    }
    if (
      action.gateRequired === true ||
      action.tgapi_unlock === true ||
      action.tgapi_relock === true
    ) {
      simAppend("bot", "🔒 已开启「门禁解锁」：真实端未解锁用户点击先收到验证挑战，解锁后重新点击执行。");
    }
    if (action.type === "reply") {
      const raw = action.content?.text || action.text || "";
      // v4.0.8 该键盘按钮发送的消息附带内嵌按钮时，仿真消息底部同步渲染
      simRef.current?.appendMessage("dm", {
        from: "bot",
        text:
          renderMenuTemplate(raw, {
            user_id: "777000",
            username: "preview_user",
            first_name: "预览",
            chat_id: "-1001998877661",
          }) || "（未配置回复内容）",
        inlineButtons: action.inlineButtons,
      });
      return;
    }
    if (action.type === "support") {
      // v4.0.8 客服支持 / 用户反馈：真实端发送客服支持消息 + 「提交工单」「我的工单」内嵌按钮
      simRef.current?.appendMessage("dm", {
        from: "bot",
        text: `${button.text}\n\n${SUPPORT_TEXT_DEFAULTS.welcome}`,
        inlineButtons: SIM_SUPPORT_BUTTONS,
      });
      return;
    }
    if (action.type === "url") {
      simAppend("bot", `🔗 打开链接：${action.url || "（未配置）"}（真实端发送携带 URL 内联按钮的消息）`);
      return;
    }
    if (action.type === "web_app") {
      simAppend("bot", `🪟 打开 WebApp：${action.url || "（未配置）"}（真实端发送携带 WebApp 内联按钮的消息）`);
      return;
    }
    if (action.type === "command") {
      simAppend("bot", `⌨️ 执行指令 /${action.target || "（未选择）"}：真实端等同用户发送该指令`);
      return;
    }
    if (action.type === "verify") {
      simAppend("bot", "🔐 外部验证 API：真实端在输入框直接发送验证码，机器人调用绑定验证方式核验；无需回复提示消息。");
      return;
    }
    if (action.type === "switch_inline") {
      simAppend("bot", `↗️ 切换到其他聊天的内联查询（预填：${action.switch_query || "（未配置）"}）`);
      return;
    }
    if (action.type === "switch_inline_current") {
      simAppend("bot", `⌨️ 在当前聊天输入框预填内容：${action.switch_query || "（未配置）"}`);
      return;
    }
    if (action.type === "submenu") {
      simAppend("bot", "📂 进入子菜单：真实端机器人发送子菜单键盘替换当前键盘（保存并部署后生效）。");
      return;
    }
    if (action.type === "back") {
      simAppend("bot", "🔙 返回上一级：真实端机器人发送上一级键盘替换当前键盘（保存并部署后生效）。");
      return;
    }
    simAppend("bot", "（该交互类型暂无仿真预览；真实行为以部署后运行为准）");
  };

  const menuStats = useMemo(() => countMenuStats(menu.root), [menu]);
  const keyboardButtonCount = currentKb.root.rows.reduce((n, row) => n + row.buttons.length, 0);

  // 指令库/验证方式选项（与机器人管理页同一过滤规则）
  const builtinCommands = useMemo(
    () =>
      library
        .filter((item) => item.type === "builtin")
        .map((item) => ({ id: item.id, name: item.name, label: `/${item.name} — ${item.description}` })),
    [library],
  );
  const customCommands = useMemo(
    () =>
      library
        .filter((item) => item.type === "custom")
        .map((item) => ({ id: item.id, name: item.name, label: `/${item.name} — ${item.description}` })),
    [library],
  );
  // 指令菜单数据驱动：开关开启且已勾选指令时，仿真屏输入区出现「菜单」按钮与指令滑屏
  const configuredCommands = useMemo(
    () =>
      library
        .filter((item) => selectedCommandIds.map(String).includes(item.id))
        .map((item) => ({ name: item.name, description: item.description })),
    [library, selectedCommandIds],
  );

  const verificationOptions = useMemo(
    () =>
      methods.map((method) => ({
        id: String(method.id),
        name: method.name,
        enabled: method.enabled,
        type: method.type,
      })),
    [methods],
  );

  const inlineOn = feature.uiMode === "inline";
  const keyboardOn = feature.uiMode === "keyboard";

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className={triggerClassName}>
          {trigger}
        </button>
      </DialogTrigger>
      <DialogContent className="flex h-[92vh] w-[96vw] max-w-[1560px] flex-col gap-0 overflow-clip p-0 sm:max-w-[1560px]">
        <DialogHeader className="shrink-0 border-b px-6 py-4">
          <DialogTitle className="flex items-center gap-2">
            <ListTree className="h-5 w-5 text-primary" />
            菜单和键盘 · {bot ? bot.name : "新机器人"}
          </DialogTitle>
          <DialogDescription>
            机器人功能统一配置：自动响应加群申请（加群验证）/ 门禁解锁 / 功能开关（消息内嵌按钮 ⇄
            自定义键盘互斥 + 指令菜单）/ 真实群组；右侧仿真屏随配置实时预览（数据驱动）。
            保存仅落库配置，上线/更新运行实例请到「仿真APP」页面部署。
          </DialogDescription>
        </DialogHeader>
        <form action={saveBotFeatureConfigAction} className="flex min-h-0 flex-1 flex-col">
          <input type="hidden" name="id" value={bot ? String(bot.id) : ""} />
          <input
            type="hidden"
            name="menu_config"
            value={JSON.stringify({ content: menu.content, root: menu.root })}
          />
          <input type="hidden" name="kb_mode" value={feature.uiMode === "none" ? "" : feature.uiMode} />
          <input type="hidden" name="custom_keyboard" value={kbPayload} />
          <input type="hidden" name="privacyMode" value={privacyMode ? "1" : "0"} />
          <input type="hidden" name="commandIds" value={JSON.stringify(selectedCommandIds)} />
          <input type="hidden" name="menu_enabled" value={inlineOn ? "1" : "0"} />
          <input type="hidden" name="keyboard_enabled" value={keyboardOn ? "1" : "0"} />
          <input type="hidden" name="commands_enabled" value={feature.commandsEnabled ? "1" : "0"} />
          <input type="hidden" name="gate_menu_required" value={feature.gateMenuRequired ? "1" : "0"} />
          <input type="hidden" name="gate_keyboard_required" value={feature.gateKeyboardRequired ? "1" : "0"} />
          <input type="hidden" name="gate_commands_required" value={feature.gateCommandsRequired ? "1" : "0"} />
          <input type="hidden" name="gate_commands_relock" value={feature.gateCommandsRelock ? "1" : "0"} />
          <input type="hidden" name="join_verify_enabled" value={feature.joinVerifyEnabled ? "1" : "0"} />
          <input type="hidden" name="command_private_reply" value={commandPrivateReply ? "1" : "0"} />
          <input type="hidden" name="command_lock_user" value={commandLockUser ? "1" : "0"} />
          <input type="hidden" name="welcome_text" value={welcomeText} />
          <input type="hidden" name="texts_json" value={JSON.stringify(botTexts)} />
          <input type="hidden" name="texts_i18n_json" value={JSON.stringify(botTextsI18n)} />
          <input type="hidden" name="gate_enabled" value={feature.gateEnabled ? "1" : "0"} />
          <input type="hidden" name="checkin_enabled" value={feature.checkinEnabled ? "1" : "0"} />
          <input type="hidden" name="keywords_enabled" value={feature.keywordsEnabled ? "1" : "0"} />
          <input type="hidden" name="moderation_enabled" value={feature.moderationEnabled ? "1" : "0"} />
          <input type="hidden" name="ad_bot_enabled" value={feature.adBotEnabled ? "1" : "0"} />
          <input type="hidden" name="ad_campaign_ids" value={JSON.stringify(feature.adCampaignIds)} />

          <div ref={editorScrollRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-3 sm:px-6 sm:py-4">
            <div className="mb-3 lg:hidden">
              <EditorMobileSwitch
                value={mobilePane}
                onChange={(pane) => {
                  setMobilePane(pane);
                  editorScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
              />
            </div>
            <div className="grid min-h-0 grid-cols-1 gap-4 lg:grid-cols-[1fr_430px]">
              {/* —— 左侧配置区 —— */}
              <div className={`min-w-0 space-y-4 ${mobilePane === "config" ? "block" : "hidden"} lg:block`}>
                <DesignerBasicInfo bot={bot} suffix={suffix} defaultName="机器人" />

                {/* 🧭 真实群组 */}
                <div id="groups-config" className="scroll-mt-16 rounded-xl border bg-card p-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-semibold">🧭 机器人所在真实群组</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSimNodeId("root");
                        sim.resetSimChat();
                      }}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-primary/50 bg-primary/10 px-3 text-sm font-medium text-primary hover:bg-primary/20"
                      title="右侧仿真屏恢复到申请加群的初始状态"
                    >
                      📲 申请加群
                    </button>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    仿真屏群名为机器人已部署的真实群组（下方面板数据）；点「申请加群」恢复申请加群初始状态 ——
                    点击「申请加入群组」后机器人自动通过（真实端 chat_join_request 自动审批）并跳转私聊。
                  </p>
                  <div className="mt-2">
                    {bot ? (
                      <TgApiBotGroupsPanel botId={String(bot.id)} />
                    ) : (
                      <p className="rounded-md border border-dashed bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                        🧭 机器人所在真实群组：保存后再次打开本弹窗即可查看与同步（真实调用 Bot API 发现）。
                      </p>
                    )}
                  </div>
                </div>

                <nav aria-label="功能配置快速导航" className="sticky top-0 z-20 -mx-1 flex gap-1 overflow-x-auto rounded-xl border bg-background/95 p-1 shadow-sm backdrop-blur">
                  {[
                    ["#welcome-config", "欢迎消息"],
                    ["#texts-config", "默认文案"],
                    ["#join-verify-config", "加群验证"],
                    ["#gate-config", "门禁解锁"],
                    ["#groupops-config", "群管家"],
                    ["#interface-config", "菜单与键盘"],
                    ["#groups-config", "真实群组"],
                  ].map(([href, label]) => (
                    <a
                      key={href}
                      href={href}
                      onClick={(event) => {
                        // 锚点默认行为会滚动祖先链上所有滚动容器（含弹窗卡片 overflow:clip/hidden），
                        // 导致弹窗头部/导航被裁掉（卡片自身被滚出视口）。改为手动只滚内层配置区。
                        event.preventDefault();
                        const target = document.getElementById(href.slice(1));
                        const scroller = editorScrollRef.current;
                        if (!target || !scroller) return;
                        const top =
                          target.getBoundingClientRect().top -
                          scroller.getBoundingClientRect().top +
                          scroller.scrollTop -
                          56;
                        scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
                      }}
                      className="shrink-0 rounded-lg px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      {label}
                    </a>
                  ))}
                </nav>

                <section id="welcome-config" className="scroll-mt-16 rounded-xl border bg-card p-4 space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold">💬 /start 欢迎消息（可自定义）</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      这里编辑用户首次打开机器人看到的整段介绍。留空使用 TGuard 默认文案；支持换行与变量 {"{{bot_name}}"}、{"{{bot_username}}"}。菜单按钮仍由下方菜单配置控制。
                    </p>
                  </div>
                  <I18nTextField
                    idPrefix="welcome-text"
                    label="/start 欢迎消息"
                    rows={8}
                    value={makeI18nTextValue(welcomeText, {
                      en: botTextsI18n.en?.start_welcome ?? BOT_TEXT_DEF_MAP.start_welcome.en,
                    })}
                    onChange={(next) => {
                      setWelcomeText(next.zh);
                      setBotTextsI18n((prev) => ({
                        ...prev,
                        en: { ...prev.en, start_welcome: next.i18n.en ?? "" },
                      }));
                    }}
                  />
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>纯文本安全发送，不需要转义 Markdown 特殊字符。英文及其他语言留空 = 该语言用户不收到欢迎文本。</span>
                    <span>{welcomeText.length}/3500</span>
                  </div>
                </section>

                {/* 📝 默认文案配置中心（v3.0.2）：机器人发送的所有默认消息文案都可编辑。
                    v3.0.3：默认收起（区块过长曾把配置页撑出数屏高度），点击标题栏展开/收起。 */}
                <section id="texts-config" className="scroll-mt-16 rounded-xl border bg-card">
                  <button
                    type="button"
                    onClick={() => setTextsOpen((prev) => !prev)}
                    aria-expanded={textsOpen}
                    className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">📝 机器人默认文案（全部可自定义）</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        内置指令与提示的默认文案都在这里编辑，文本框默认填入当前生效文案；清空保存 = 该条消息不发送。
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                      {textsOpen ? "收起" : "展开"}
                      <ChevronDown
                        className={`h-4 w-4 transition-transform ${textsOpen ? "rotate-180" : ""}`}
                        aria-hidden
                      />
                    </span>
                  </button>
                  {textsOpen ? (
                    <div className="space-y-2 border-t px-4 py-3">
                      {BOT_TEXT_GROUPS.map((group) => {
                        const defs = BOT_TEXT_DEFS.filter(
                          (def) => def.key !== "start_welcome" && (def.group ?? "core") === group.id,
                        );
                        if (defs.length === 0) return null;
                        return (
                          <details key={group.id} className="rounded-lg border bg-muted/20">
                            <summary className="cursor-pointer px-3 py-2 text-[13px] font-semibold">
                              {group.title}
                              <span className="ml-2 text-xs font-normal text-muted-foreground">{group.description}</span>
                            </summary>
                            <div className="space-y-3 border-t px-3 py-3">
                              {defs.map((def) => (
                                <I18nTextField
                                  key={def.key}
                                  idPrefix={`bot-text-${def.key}`}
                                  label={def.label}
                                  description={def.description}
                                  rows={def.key === "help_text" ? 8 : 2}
                                  knownLocales={Object.keys(botTextsI18n)}
                                  value={makeI18nTextValue(
                                    botTexts[def.key] ?? "",
                                    {
                                      en: botTextsI18n.en?.[def.key] ?? "",
                                      ...Object.fromEntries(
                                        Object.entries(botTextsI18n)
                                          .filter(([locale, entries]) => locale !== "en" && def.key in entries)
                                          .map(([locale, entries]) => [locale, entries[def.key]]),
                                      ),
                                    },
                                  )}
                                  onChange={(next) => {
                                    setBotTexts((prev) => ({ ...prev, [def.key]: next.zh }));
                                    setBotTextsI18n((prev) => {
                                      const updated: Record<string, Record<string, string>> = { ...prev };
                                      for (const locale of Object.keys(updated)) {
                                        if (locale === "en") {
                                          updated.en = { ...updated.en, [def.key]: next.i18n.en ?? "" };
                                        } else if (locale in next.i18n) {
                                          updated[locale] = { ...updated[locale], [def.key]: next.i18n[locale] };
                                        } else if (def.key in updated[locale]) {
                                          const rest = { ...updated[locale] };
                                          delete rest[def.key];
                                          updated[locale] = rest;
                                        }
                                      }
                                      for (const [locale, text] of Object.entries(next.i18n)) {
                                        if (locale === "en") continue;
                                        updated[locale] = { ...(updated[locale] ?? {}), [def.key]: text };
                                      }
                                      return updated;
                                    });
                                  }}
                                />
                              ))}
                            </div>
                          </details>
                        );
                      })}
                    </div>
                  ) : null}
                </section>

                {/* 🚪 加群验证 */}
                <div id="join-verify-config" className="scroll-mt-16">
                <ConfigPanel
                  title="🚪 自动响应加群申请（加群验证）"
                  description="开启后，该机器人可被群组指定为自动审核机器人。每个群组独立选择申请处理方式与绑定验证方式；此处仅配置机器人能力及全局验证参数。"
                  checked={feature.joinVerifyEnabled}
                  onCheckedChange={(checked) => patch({ joinVerifyEnabled: checked })}
                >
                  <div className="space-y-4">
                    <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                      这里仅开启/关闭该机器人的自动响应能力。具体群组选择本机器人后，再在「仿真APP → 群组信息」中分别设置申请处理方式与绑定验证方式；不同群组可以使用不同策略。
                    </p>
                    {/* v3.0.4 群内验证提示自定义：使用「消息内嵌按钮」中配置的消息与按钮 */}
                    <p className="rounded-md border border-primary/30 bg-primary/5 p-3 text-xs leading-relaxed text-foreground/80">
                      💡 <b>群内验证提示自定义</b>：在下方「菜单与键盘 → 消息内嵌按钮」中配置的消息与按钮，
                      将作为<b>群内验证提示</b>自动发送（替代默认欢迎文案）。要求按钮中至少包含一个
                      「外部验证 API」按钮：开启按钮的<b>💬 使用私聊回复</b>后，点击按钮机器人私聊发提示、
                      用户在私聊输入验证码；开启<b>🔒 锁定用户回复</b>后仅点击者本人的验证有效。
                      未配置时使用默认验证提示。
                    </p>
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-sm font-medium" htmlFor={`jv-timeout-${suffix}`}>
                          验证超时（秒，留空用默认）
                        </label>
                        <input
                          id={`jv-timeout-${suffix}`}
                          name="join_verify_timeout"
                          type="number"
                          min="1"
                          defaultValue={joinVerifyOverride?.timeout_seconds ?? ""}
                          placeholder="300"
                          className={designerInputClass()}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-sm font-medium" htmlFor={`jv-attempts-${suffix}`}>
                          最大尝试次数（留空用默认）
                        </label>
                        <input
                          id={`jv-attempts-${suffix}`}
                          name="join_verify_attempts"
                          type="number"
                          min="1"
                          defaultValue={joinVerifyOverride?.max_attempts ?? ""}
                          placeholder="3"
                          className={designerInputClass()}
                        />
                      </div>
                    </div>
                  </div>
                </ConfigPanel>
                </div>

                {/* 🔐 门禁解锁 */}
                <div id="gate-config" className="scroll-mt-16">
                <ConfigPanel
                  title="🔐 门禁解锁（会话级，全局共享）"
                  description="挂在内嵌按钮/自定义键盘按钮/指令上的前置验证：未解锁用户点击后先完成验证，解锁一次对该机器人所有门禁入口永久生效。"
                  checked={feature.gateEnabled}
                  onCheckedChange={(checked) => patch({ gateEnabled: checked })}
                >
                  <TgApiGatePanel
                    idScope={`gate-${suffix}`}
                    methods={methods}
                    verificationMethodId={
                      featureGate?.verificationMethodId
                        ? Number(featureGate.verificationMethodId)
                        : undefined
                    }
                  />
                </ConfigPanel>
                </div>

                {/* 🧰 群管家套件（v3.0.6）：签到积分 / 关键词自动回复 / 违规词防护（bots.config.checkin/keywords/moderation） */}
                <div id="groupops-config" className="scroll-mt-16 space-y-3">
                  <p className="text-sm font-semibold">🧰 群管家套件（按面板逐个开启）</p>
                  <ConfigPanel
                    title="📊 签到积分（/checkin /points /rank + 裸词「签到/积分/排行」）"
                    description="开启后成员在群内每日签到得积分，连续签到叠加奖励分；/addpoints 管理员调分。指令需在「指令菜单」勾选注册。"
                    checked={feature.checkinEnabled}
                    onCheckedChange={(checked) => patch({ checkinEnabled: checked })}
                  >
                    <div className="grid gap-3 md:grid-cols-3">
                      <div className="space-y-1">
                        <label className="text-sm font-medium" htmlFor={`checkin-base-${suffix}`}>
                          每日基础积分
                        </label>
                        <input
                          id={`checkin-base-${suffix}`}
                          name="checkin_base_points"
                          type="number"
                          min="1"
                          defaultValue={groupOps.checkin.basePoints}
                          className={designerInputClass()}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-sm font-medium" htmlFor={`checkin-streak-${suffix}`}>
                          连续奖励（每天额外 +）
                        </label>
                        <input
                          id={`checkin-streak-${suffix}`}
                          name="checkin_streak_bonus"
                          type="number"
                          min="0"
                          defaultValue={groupOps.checkin.streakBonus}
                          className={designerInputClass()}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-sm font-medium" htmlFor={`checkin-max-${suffix}`}>
                          连续奖励封顶
                        </label>
                        <input
                          id={`checkin-max-${suffix}`}
                          name="checkin_max_streak_bonus"
                          type="number"
                          min="0"
                          defaultValue={groupOps.checkin.maxStreakBonus}
                          className={designerInputClass()}
                        />
                      </div>
                    </div>
                  </ConfigPanel>
                  <ConfigPanel
                    title="💬 关键词自动回复（/addkw /delkw /listkw）"
                    description="开启后群管理员可在群内维护「关键词 → 回复」规则（exact/contains/regex 三种匹配，本群规则优先于机器人全局规则）。"
                    checked={feature.keywordsEnabled}
                    onCheckedChange={(checked) => patch({ keywordsEnabled: checked })}
                  >
                    <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                      规则全部在群内用指令维护（/addkw [exact|contains|regex] 关键词 | 回复文本），此处仅控制总开关；回复文本支持 {"{{name}}"}、{"{{id}}"}、{"{{chat}}"} 变量。
                    </p>
                  </ConfigPanel>
                  <ConfigPanel
                    title="🛡️ 违规词防护（/addbad /delbad /listbad）"
                    description="开启后成员消息命中违规词库时按下方动作处置；平台管理员与 Telegram 群管理员豁免；缺「删除消息」权限时自动降级为仅警告。"
                    checked={feature.moderationEnabled}
                    onCheckedChange={(checked) => patch({ moderationEnabled: checked })}
                  >
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-4">
                        <span className="text-sm font-medium">命中动作</span>
                        {(
                          [
                            ["delete", "仅删除消息"],
                            ["warn", "仅群内警告"],
                            ["both", "删除 + 警告"],
                          ] as const
                        ).map(([value, label]) => (
                          <label key={value} className="flex cursor-pointer items-center gap-1.5 text-sm">
                            <input
                              type="radio"
                              name="moderation_action"
                              value={value}
                              defaultChecked={groupOps.moderation.action === value}
                              className="h-4 w-4"
                            />
                            {label}
                          </label>
                        ))}
                      </div>
                      <label className="block">
                        <span className="mb-1 block text-sm font-medium">警告文案（留空用默认）</span>
                        <textarea
                          name="moderation_warn_text"
                          rows={2}
                          maxLength={500}
                          defaultValue={groupOps.moderation.warnText ?? ""}
                          placeholder="⚠️ 请遵守群规，违规内容已移除。"
                          className={`${designerInputClass()} min-h-12 resize-y`}
                          aria-label="违规词警告文案"
                        />
                      </label>
                    </div>
                  </ConfigPanel>
                </div>

                {/* 📣 广告配置（v4.0.3）：机器人功能配置只负责机器人本身 —— 开启后选择
                    多条广告并排序，该机器人成为广告机器人，把所选广告按顺序发布到
                    其登记的全部群组/频道；多个广告机器人可关联同一条广告 */}
                <div id="adbot-config" className="scroll-mt-16 space-y-3">
                  <p className="text-sm font-semibold">📣 广告配置</p>
                  <ConfigPanel
                    title="📣 广告配置（把所选的多条广告按顺序发布到本机器人登记的群组/频道）"
                    description="开启后本机器人成为广告机器人：手动或按各广告自己的定时计划，把下方勾选的广告（按发布顺序）发布到本机器人登记（机器人管理员）的全部群组/频道；多个广告机器人可关联同一条广告。"
                    checked={feature.adBotEnabled}
                    onCheckedChange={(checked) => patch({ adBotEnabled: checked })}
                  >
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <span className="text-sm font-medium">
                          选择广告（{campaigns.length} 条可选，可多选）
                        </span>
                        {campaigns.length === 0 ? (
                          <p className="text-xs text-amber-600">
                            还没有广告：请先到「机器人 → 广告配置」页新建广告配置。
                          </p>
                        ) : (
                          <div className="max-h-44 space-y-0.5 overflow-y-auto rounded-md border p-1.5">
                            {campaigns.map((campaign) => {
                              const checked = feature.adCampaignIds.includes(campaign.id);
                              return (
                                <label
                                  key={campaign.id}
                                  className={`flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/50 ${
                                    checked ? "bg-primary/5" : ""
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={!feature.adBotEnabled}
                                    onChange={() => toggleAdCampaign(campaign.id)}
                                    className="mt-0.5 h-4 w-4"
                                  />
                                  <span className="min-w-0">
                                    <span className="block truncate font-medium">{campaign.title}</span>
                                    <span className="block text-[11px] text-muted-foreground">
                                      {campaign.contentType === "media" ? "媒体+说明文案" : "纯文字"}
                                      {campaign.pin ? " · 置顶" : ""}
                                      {campaign.allianceName ? ` · 🤝 ${campaign.allianceName}` : ""}
                                    </span>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {feature.adCampaignIds.length > 0 ? (
                        <div className="space-y-1">
                          <span className="text-sm font-medium">
                            发布顺序（{feature.adCampaignIds.length} 条；↑↓ 调整，同时到期的定时广告按此顺序发布）
                          </span>
                          <ol className="space-y-1">
                            {feature.adCampaignIds.map((id, index) => {
                              const campaign = campaigns.find((item) => item.id === id);
                              if (!campaign) return null;
                              return (
                                <li
                                  key={id}
                                  className="flex items-center gap-2 rounded-md border bg-muted/30 px-2 py-1.5 text-sm"
                                >
                                  <span className="w-5 shrink-0 text-center text-xs text-muted-foreground">
                                    {index + 1}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate">{campaign.title}</span>
                                  <button
                                    type="button"
                                    aria-label="上移"
                                    disabled={index === 0}
                                    onClick={() => moveAdCampaign(index, -1)}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded border hover:bg-accent disabled:opacity-40"
                                  >
                                    <ArrowUp className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="下移"
                                    disabled={index === feature.adCampaignIds.length - 1}
                                    onClick={() => moveAdCampaign(index, 1)}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded border hover:bg-accent disabled:opacity-40"
                                  >
                                    <ArrowDown className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="移除"
                                    onClick={() => removeAdCampaign(id)}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded border text-red-600 hover:bg-red-50"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </li>
                              );
                            })}
                          </ol>
                        </div>
                      ) : feature.adBotEnabled ? (
                        <p className="text-xs text-muted-foreground">
                          开关已开启但还未选择广告：勾选上方广告后，本机器人开始按顺序发布所选广告。
                        </p>
                      ) : null}

                      <div className="space-y-1 text-xs text-muted-foreground">
                        <p>
                          广告内容/置顶/发布时段与价格/佣金联盟都在「广告配置」页维护；
                          机器人管理的功能配置只负责机器人本身的功能，此处仅选择关联哪些广告及其发布顺序。
                        </p>
                        <a
                          href="/admin/ads"
                          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                        >
                          去广告配置管理 →
                        </a>
                      </div>
                    </div>
                  </ConfigPanel>
                </div>

                {/* 🧩 功能开关 + 平铺配置模块 */}
                <div id="interface-config" className="scroll-mt-16 space-y-3 rounded-xl border bg-card p-4">
                  <div>
                    <p className="text-sm font-semibold">🧩 功能开关（显式开启才生效）</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      消息内嵌按钮与自定义键盘互斥（check 单选，可都取消）；指令菜单独立勾选。
                      关闭后配置保留不清空，重新开启原样回显；全新机器人默认全部关闭。
                    </p>
                  </div>
                  <div className="grid gap-2 md:grid-cols-3">
                    <label
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm ${
                        inlineOn ? "border-primary/50 bg-primary/5" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={inlineOn}
                        onChange={() => patch({ uiMode: inlineOn ? "none" : "inline" })}
                        className="h-4 w-4"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium">💬 消息内嵌按钮</span>
                        <span className="block text-[11px] text-muted-foreground">初始消息底部 InlineKeyboard</span>
                      </span>
                    </label>
                    <label
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm ${
                        keyboardOn ? "border-sky-500/50 bg-sky-500/5" : ""
                      } ${!bot ? "opacity-60" : ""}`}
                    >
                      <input
                        type="checkbox"
                        checked={keyboardOn}
                        onChange={() => patch({ uiMode: keyboardOn ? "none" : "keyboard" })}
                        disabled={!bot}
                        className="h-4 w-4"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium">⌨️ 自定义键盘</span>
                        <span className="block text-[11px] text-muted-foreground">ReplyKeyboard 对话流程</span>
                      </span>
                    </label>
                    <label
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm ${
                        feature.commandsEnabled ? "border-emerald-500/50 bg-emerald-500/5" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={feature.commandsEnabled}
                        onChange={(event) => patch({ commandsEnabled: event.target.checked })}
                        className="h-4 w-4"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium">📋 指令菜单</span>
                        <span className="block text-[11px] text-muted-foreground">独立勾选，可与上面共存</span>
                      </span>
                    </label>
                  </div>

                  {/* 平铺：消息内嵌按钮配置（与「消息内嵌按钮」弹窗同一编辑器；配置 → 仿真屏实时同步） */}
                  {inlineOn ? (
                    <div className="space-y-2 rounded-xl border border-primary/30 bg-muted/10 p-3">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-semibold">💬 消息内嵌按钮配置（右侧仿真屏实时预览）</p>
                        <div className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5">
                          <span className="text-xs font-medium">🔒 门禁解锁（本面板全部按钮点击先验证）</span>
                          <Switch
                            checked={feature.gateMenuRequired}
                            onCheckedChange={(checked) => patch({ gateMenuRequired: checked })}
                            aria-label="内嵌按钮门禁解锁"
                          />
                        </div>
                      </div>
                      <MenuDesignerFields
                        key={bot?.id ?? "new"}
                        config={menu}
                        onChange={setMenu}
                        isTgApi={false}
                        tgapiActionSource="legacy"
                        builtinCommands={builtinCommands}
                        customCommands={customCommands}
                        verificationMethods={verificationOptions}
                        storageKind="local"
                        botName={botDisplayName}
                        botUsername={bot?.username ?? null}
                        hideSimulator
                      />
                    </div>
                  ) : null}

                  {/* 平铺：自定义键盘配置（载荷 → 仿真屏底部 ReplyKeyboard 实时同步） */}
                  {keyboardOn ? (
                    <div className="space-y-2 rounded-xl border border-sky-500/30 bg-muted/10 p-3">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-semibold">⌨️ 自定义键盘配置（右侧仿真屏底部实时预览）</p>
                        <div className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5">
                          <span className="text-xs font-medium">🔒 门禁解锁（本面板全部按钮点击先验证）</span>
                          <Switch
                            checked={feature.gateKeyboardRequired}
                            onCheckedChange={(checked) => patch({ gateKeyboardRequired: checked })}
                            aria-label="自定义键盘门禁解锁"
                          />
                        </div>
                      </div>
                      {bot ? (
                        <CustomKeyboardDesigner
                          key={`kb-${bot.id}`}
                          botId={String(bot.id)}
                          botName={botDisplayName}
                          initialConfig={keyboardConfig}
                          isTgApi={false}
                          embedded
                          builtinCommands={builtinCommands}
                          customCommands={customCommands}
                          verificationMethods={verificationOptions}
                          onConfigChange={handleKbConfigChange}
                        />
                      ) : (
                        <p className="rounded-md border border-dashed bg-muted/20 px-3 py-6 text-center text-sm text-muted-foreground">
                          ⌨️ 自定义键盘：先保存机器人（填写名称与 Token 后点「保存机器人」），再次打开本弹窗即可配置。
                        </p>
                      )}
                    </div>
                  ) : null}

                  {/* 平铺：指令菜单配置 */}
                  {feature.commandsEnabled ? (
                    <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-muted/10 p-3">
                        <p className="text-sm font-semibold">📋 指令菜单配置（指令注册唯一来源，部署后同步 Telegram）</p>
                      <GateUnlockSwitches
                        unlock={feature.gateCommandsRequired}
                        relock={feature.gateCommandsRelock}
                        onChange={({ unlock, relock }) =>
                          patch({ gateCommandsRequired: unlock, gateCommandsRelock: relock })
                        }
                        ariaPrefix="指令菜单："
                      />
                      <CommandMenuConfigFields
                        privacyMode={privacyMode}
                        onPrivacyModeChange={setPrivacyMode}
                        privateReply={commandPrivateReply}
                        lockUser={commandLockUser}
                        onPrivateReplyChange={setCommandPrivateReply}
                        onLockUserChange={setCommandLockUser}
                        selected={selectedCommandIds}
                        onToggle={(id) =>
                          setSelectedCommandIds((prev) =>
                            prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
                          )
                        }
                        library={library}
                      />
                    </div>
                  ) : null}
                </div>


              </div>

              {/* —— 右侧仿真屏（固定容器，数据驱动）：配置 state → props 即时呈现 —— */}
              <div className={`min-w-0 lg:sticky lg:top-0 lg:self-start ${mobilePane === "preview" ? "block" : "hidden"} lg:block`}>
                <div key={sim.resetKey}>
                  <TgSimulator
                    ref={simRef}
                    config={simulatorConfig}
                    botName={botDisplayName}
                    botUsername={bot?.username ?? ""}
                    startWelcomeText={welcomeText}
                    groupTitle={realGroupTitle}
                    memberCount={realGroups.groups.length > 0 ? "已部署的真实群组" : ""}
                    nodeId={simNodeId}
                    onNodeNavigate={setSimNodeId}
                    systemNote={
                      sim.simView === "group"
                        ? "仿真群组 · 点击下方「申请加入群组」开始仿真"
                        : inlineOn || keyboardOn
                          ? undefined
                          : "未开启消息内嵌按钮 / 自定义键盘：机器人 /start 仅回复纯文本欢迎语"
                    }
                    view={sim.simView}
                    joinPhase={sim.joinPhase}
                    onRequestJoin={sim.requestJoin}
                    showMenuInPrivate={inlineOn}
                    replyKeyboard={keyboardOn ? currentKb : undefined}
                    onReplyButtonClick={handleSimReplyClick}
                    commands={feature.commandsEnabled ? configuredCommands : undefined}
                    adPreview={adPreview}
                  />
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                    仿真屏为配置实时预览：
                    {inlineOn ? `内嵌按钮 ${menuStats.buttons} 个 · ${menuStats.submenus} 个子菜单` : "内嵌按钮未开启"}
                    {inlineOn && keyboardOn ? "；" : keyboardOn ? "；" : ""}
                    {keyboardOn ? `自定义键盘 ${keyboardButtonCount} 个按钮（私聊输入框下方）` : "自定义键盘未开启"}
                    。开关只切换生效配置，仿真屏随之更新；保存并到「仿真APP」部署后对真实用户生效。
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted/30 px-6 py-3">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="inline-flex h-10 items-center rounded-md border px-4 text-sm font-medium hover:bg-accent"
            >
              取消
            </button>
            <SubmitButton
              className="inline-flex h-10 items-center rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              pendingLabel="保存中…"
            >
              保存机器人
            </SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
