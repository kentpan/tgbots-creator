"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Keyboard, Menu as MenuIcon, Mic, Paperclip, Pin, Search, SendHorizontal, Smile, MoreVertical } from "lucide-react";
import {
  renderMenuTemplate,
  type BotMenuConfig,
  type MenuButton,
  type MenuMediaItem,
  type MenuMessageContent,
  type MenuNode,
  type MenuTemplateVars,
} from "@/services/menu-config";
import { renderBotTextVars } from "@/services/bot-messages";
import { SUPPORT_TEXT_DEFAULTS } from "@/services/support-texts";
import type {
  CustomKeyboardButton,
  CustomKeyboardConfig,
} from "@/services/custom-keyboard";

interface SimMessage {
  id: number;
  from: "bot" | "user" | "system";
  sender: string;
  content: MenuMessageContent;
  loading?: boolean;
  /** 系统消息色调：error 时以红色胶囊展示（如申请加入失败原因） */
  tone?: "info" | "error";
  /** 消息创建时的客户端时间（HH:mm）；创建后固定，避免重渲染时变化 */
  time: string;
  /** v4.0.8 该条机器人消息底部附带的内嵌按钮（「发送一条消息」附加的消息内嵌按钮） */
  inlineButtons?: MenuNode;
  /** v4.0.8 附带内嵌按钮内的子菜单导航历史（同一消息内切换，对应真实端 ctx.menu.nav/back） */
  inlineHistory?: MenuNode[];
}

const NAME_COLORS = ["#e17076", "#faa774", "#a695e7", "#7bc862", "#6ec9cb", "#65aadd", "#ee7aae"];

/**
 * v4.0.8 客服支持 / 用户反馈仿真：真实端发送客服支持消息并附「提交工单」「我的工单」
 * 两个内嵌按钮（文案取产品默认值；工单提交/列表在真实端完成，仿真屏仅提示语义）。
 */
export const SIM_SUPPORT_BUTTONS: MenuNode = {
  rows: [
    {
      id: "sim-support-submit",
      buttons: [
        {
          id: "sim-support-submit-btn",
          text: SUPPORT_TEXT_DEFAULTS.submitLabel,
          action: { type: "reply", text: "（真实端：进入提交工单流程 —— 键盘只保留「取消」按钮，发送一条消息即提交工单）" },
        },
      ],
    },
    {
      id: "sim-support-list",
      buttons: [
        {
          id: "sim-support-list-btn",
          text: SUPPORT_TEXT_DEFAULTS.ticketsLabel,
          action: { type: "reply", text: "（真实端：显示你提交过的工单列表，可查看详情 / 补充说明 / 关闭工单）" },
        },
      ],
    },
  ],
};

export function simulateSupportWelcomeText(title: string): string {
  return `${title || SUPPORT_TEXT_DEFAULTS.title}\n\n${SUPPORT_TEXT_DEFAULTS.welcome}`;
}

function nameColor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % 997;
  return NAME_COLORS[hash % NAME_COLORS.length];
}

function nowTime(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

// —— 水合安全时钟（useSyncExternalStore）——
// SSR 阶段返回空字符串快照，客户端水合完成后切换为本地时间快照，
// 从根本上避免服务端/客户端时区不一致导致的 Hydration 错误（React 官方推荐模式）。
let clockCache: { minute: number; value: string } = { minute: -1, value: "" };

function subscribeClock(onStoreChange: () => void): () => void {
  const timer = window.setInterval(onStoreChange, 15000);
  return () => window.clearInterval(timer);
}

function getClockSnapshot(): string {
  const now = new Date();
  const minute = now.getHours() * 60 + now.getMinutes();
  if (clockCache.minute !== minute) {
    clockCache = { minute, value: nowTime() };
  }
  return clockCache.value;
}

function getServerClockSnapshot(): string {
  return "";
}

const WALLPAPER_STYLE: React.CSSProperties = {
  backgroundColor: "#94bd8a",
  backgroundImage: [
    "radial-gradient(circle at 12% 18%, transparent 0 9px, rgba(255,255,255,0.20) 9px 12px, transparent 12px)",
    "radial-gradient(circle at 68% 8%, transparent 0 6px, rgba(255,255,255,0.16) 6px 8px, transparent 8px)",
    "radial-gradient(circle at 84% 32%, transparent 0 11px, rgba(255,255,255,0.18) 11px 14px, transparent 14px)",
    "radial-gradient(circle at 30% 42%, transparent 0 7px, rgba(255,255,255,0.15) 7px 9px, transparent 9px)",
    "radial-gradient(circle at 55% 58%, transparent 0 12px, rgba(255,255,255,0.14) 12px 15px, transparent 15px)",
    "radial-gradient(circle at 88% 72%, transparent 0 8px, rgba(255,255,255,0.18) 8px 10px, transparent 10px)",
    "radial-gradient(circle at 18% 78%, transparent 0 10px, rgba(255,255,255,0.16) 10px 13px, transparent 13px)",
    "radial-gradient(circle at 45% 90%, transparent 0 7px, rgba(255,255,255,0.15) 7px 9px, transparent 9px)",
    "radial-gradient(circle at 8% 55%, transparent 0 6px, rgba(255,255,255,0.14) 6px 8px, transparent 8px)",
    "linear-gradient(155deg, #a5c996 0%, #8fb886 45%, #97bf8b 100%)",
  ].join(","),
}

function MediaBlock({
  content,
  albumGrid = true,
}: {
  content: MenuMessageContent;
  albumGrid?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (content.type === "photo" && content.mediaUrl) {
    return (
      <div className="space-y-1.5">
        {!failed ? (
          <img
            src={content.mediaUrl}
            alt="图片消息"
            className="max-h-64 w-full rounded-lg object-cover"
            onError={() => setFailed(true)}
          />
        ) : (
          <div className="flex h-36 items-center justify-center rounded-lg bg-black/10 text-sm text-black/50">
            图片无法加载（地址不可用）
          </div>
        )}
        {content.text ? (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[#0f0f0f]">{content.text}</p>
        ) : null}
      </div>
    );
  }
  if (content.type === "video" && content.mediaUrl) {
    return (
      <div className="space-y-1.5">
        <video
          src={content.mediaUrl}
          controls
          playsInline
          muted
          className="max-h-64 w-full rounded-lg bg-black"
        />
        {content.text ? (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[#0f0f0f]">{content.text}</p>
        ) : null}
      </div>
    );
  }
  if (content.type === "media_group" && content.items.length > 0) {
    const items: MenuMediaItem[] = content.items;
    const single = items.length === 1;
    return (
      <div className="space-y-1.5">
        <div
          className={`grid overflow-hidden rounded-lg ${
            single || !albumGrid ? "grid-cols-1" : "grid-cols-2 gap-[2px]"
          }`}
        >
          {items.map((item, index) =>
            item.type === "video" ? (
              <video
                key={index}
                src={item.url}
                controls
                playsInline
                muted
                className="h-40 w-full bg-black object-cover"
              />
            ) : (
                  <img key={index} src={item.url} alt="相册图片" className="h-40 w-full object-cover" />
            ),
          )}
        </div>
        {content.text ? (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[#0f0f0f]">{content.text}</p>
        ) : null}
      </div>
    );
  }
  return null;
}

function MenuKeyboard({
  node,
  pressedId,
  onButtonClick,
}: {
  node: MenuNode;
  pressedId: string | null;
  onButtonClick: (button: MenuButton) => void;
}) {
  if (node.rows.length === 0) return null;
  return (
    <div className="mt-[2px] w-full space-y-[2px]">
      {node.rows.map((row, rowIndex) => (
        <div key={row.id || rowIndex} className="flex gap-[2px]">
          {row.buttons.map((button) => (
            <button
              key={button.id || button.text}
              type="button"
              onClick={() => onButtonClick(button)}
              className={`min-w-0 flex-1 truncate rounded-lg px-2 py-2.5 text-center text-sm text-[#1c1e21] transition-colors ${
                pressedId === button.id
                  ? "bg-black/25"
                  : "bg-[#e8ebe3]/55 hover:bg-[#eef1e9]/70 active:bg-black/15"
              }`}
              style={{ backdropFilter: "blur(3px)", WebkitBackdropFilter: "blur(3px)" }}
              title={button.text}
            >
              {button.text}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** v4.0.2 广告预览消息：telegramHtml 与真实发布同一管道产出 */
export interface AdPreviewMessage {
  title: string;
  /** 发布用的 Telegram HTML（services/rich-html.ts 转换产物） */
  telegramHtml: string;
  media: { type: "photo" | "video"; url: string }[];
  pin: boolean;
  /** v4.0.4 内嵌按钮行列（消息底部蓝色按钮；空 = 无按钮；发布时经 reply_markup 携带） */
  buttons?: { text: string }[][];
}

/** v4.0.4 广告内嵌按钮预览：与 Telegram 内嵌键盘同款分行蓝色按钮 */
function AdInlineButtons({ buttons }: { buttons: AdPreviewMessage["buttons"] }) {
  if (!buttons || buttons.length === 0) return null;
  return (
    <div className="mt-1 w-full space-y-[2px]">
      {buttons.map((row, rowIndex) => (
        <div key={rowIndex} className="flex gap-[3px]">
          {row.map((button, buttonIndex) => (
            <button
              key={`${rowIndex}-${buttonIndex}`}
              type="button"
              className="min-w-0 flex-1 truncate rounded-lg bg-[#3390ec]/12 px-2 py-2 text-center text-sm font-medium text-[#3390ec] transition-colors hover:bg-[#3390ec]/20 active:bg-[#3390ec]/25"
              title={button.text}
            >
              {button.text}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** 广告媒体宫格：1 件全宽；2 件两列；3 件及以上三列（与 Telegram 相册一致） */
function AdMediaGrid({ media }: { media: AdPreviewMessage["media"] }) {
  if (media.length === 0) return null;
  const cols = media.length === 1 ? "grid-cols-1" : media.length === 2 ? "grid-cols-2" : "grid-cols-3";
  return (
    <div className={`grid gap-[2px] overflow-hidden rounded-lg ${cols}`}>
      {media.map((item, index) =>
        item.type === "video" ? (
          <video
            key={index}
            src={item.url}
            controls
            playsInline
            muted
            className={media.length === 1 ? "max-h-64 w-full bg-black object-cover" : "h-28 w-full bg-black object-cover"}
          />
        ) : (
          <img
            key={index}
            src={item.url}
            alt={`广告媒体 ${index + 1}`}
            className={media.length === 1 ? "max-h-64 w-full object-cover" : "h-28 w-full object-cover"}
          />
        ),
      )}
    </div>
  );
}

/**
 * TgSimulator 属性（v2.1.16）：机器人管理页「消息内嵌按钮」弹窗与
 * TGAPI申请 弹窗共用同一仿真屏；TGAPI 扩展 props（showMenuInPrivate /
 * onTgApiFunc）全部可选，不传时行为与既有版本完全一致。
 */
export interface TgSimulatorProps {
  config: BotMenuConfig;
  botName: string;
  groupTitle?: string;
  nodeId: string;
  onNodeNavigate: (nodeId: string) => void;
  /** 顶部提示条文案（默认：菜单预览提示） */
  systemNote?: string;
  /** 普通机器人 /start 欢迎文案预览；为空时沿用菜单配置正文。支持 {{bot_name}}/{{bot_username}}/{{chat_title}} 变量（预览即插值，与运行时一致）。 */
  startWelcomeText?: string;
  /** v3.0.3 变量插值用：机器人用户名（不含 @） */
  botUsername?: string;
  /** 覆盖菜单模板变量（如真实的 chat_id / user_id），供机器人测试页传入仿真群组上下文 */
  templateVars?: Partial<MenuTemplateVars>;
  /** 外部注入的机器人消息（如加群验证提示），由父组件控制生命周期 */
  promptMessage?: { id: number; text: string; hint?: string } | null;
  /** 用户发送文本消息的处理器（如提交验证码）；未提供时保持本地回显行为。joined=true 时追加「已加入群组」系统提示 */
  onUserSend?: (text: string) => Promise<{ ok: boolean; text: string; joined?: boolean }>;
  /** 副标题（群组成员数等）；空字符串 = 不渲染该行（TGAPI 弹窗无真实成员数时避免假数据） */
  memberCount?: string;
  /** 加群仿真阶段（与真实 Telegram 加群一致）：idle=尚未加入（底部显示「申请加入群组」按钮），awaiting_code/joined=显示输入框。不传则始终显示输入框（菜单预览模式） */
  joinPhase?: "idle" | "awaiting_code" | "joined";
  /** 点击「申请加入群组」按钮时触发（父组件创建加群申请会话）；返回消息在聊天流中以系统胶囊展示 */
  onRequestJoin?: () => Promise<{ ok: boolean; message: string }>;
  /** 当前聊天视图：group=群组聊天（真实加群界面），private=与机器人的私聊（验证码在此输入，隐私模式，群里看不到）。由父组件控制切换 */
  view?: "group" | "private";
  /** 可选：点击顶部「‹」返回按钮（iOS push 导航返回上一级，由外壳组件传入） */
  onBack?: () => void;
  /** 可选：点击左上角头像 / 右侧三个点 → 打开群组设置（iOS push 导航，由外壳组件传入） */
  onOpenSettings?: () => void;
  /** v2.1.16 TGAPI 弹窗：私聊视图也渲染菜单消息+内嵌按钮键盘（机器人初始消息在私聊中） */
  showMenuInPrivate?: boolean;
  /** v2.1.16 TGAPI 弹窗：TGAPI 内置功能按钮点击交给宿主执行真实流程仿真 */
  onTgApiFunc?: (button: MenuButton) => void | Promise<void>;
  /** v2.2.0 自定义键盘（ReplyKeyboard）：传入后在输入框下方渲染底部键盘（样式=KeyboardButton.style）；
   *  v2.3 面板默认收起，经输入框右侧 ⌨️ 图标切换展开/收起 */
  replyKeyboard?: CustomKeyboardConfig;
  /** v2.3 已配置的指令菜单（宿主在「指令菜单」开关开启且已勾选指令时传入，按部署后真实注册顺序）：
   *  传入后输入框左侧显示「菜单」按钮，点击向上滑出指令列表（/name 描述，点按发送该指令） */
  commands?: { name: string; description: string }[];
  /** v2.2.0 自定义键盘按钮点击交给宿主（未传时回显按钮文本） */
  onReplyButtonClick?: (button: CustomKeyboardButton) => void | Promise<void>;
  /** v2.2.1 静默发送：宿主自行追加全部机器人消息（对话流程仿真），不再插入 loading 气泡 */
  silentUserSend?: boolean;
  /**
   * v4.0.3 广告配置预览：传入后按配置顺序在消息流顶部渲染每条所选广告的
   * 消息气泡，内容与发布到群组/频道完全一致（同一条 Telegram HTML 管道 +
   * 相同媒体宫格 + 联盟头）。
   */
  adPreview?: AdPreviewMessage[] | null;
}

/**
 * TgSimulator 命令式句柄：TGAPI 弹窗等宿主驱动仿真流程时向消息流追加
 * 机器人/系统消息或清空流；机器人管理页不传 ref，行为零变化。
 */
export interface TgSimulatorHandle {
  /** 向指定消息流追加一条消息（group=群组聊天，dm=与机器人的私聊）；返回消息 id（供 patchMessage 编辑，对应真实端 editMessageText） */
  appendMessage: (
    target: "group" | "dm",
    message: {
      from: "bot" | "user" | "system";
      text: string;
      tone?: "info" | "error";
      /** v4.0.8 机器人消息底部附带的内嵌按钮（宿主按按钮配置传入，随消息渲染） */
      inlineButtons?: MenuNode;
    },
  ) => number;
  /** 编辑指定消息（对应真实端 editMessageText：登录进度消息 → 结果消息） */
  patchMessage: (
    target: "group" | "dm",
    id: number,
    patch: { text?: string; tone?: "info" | "error" },
  ) => void;
  /** 清空指定消息流（/start 重发等"重新开始"仿真语义） */
  clearStream: (target: "group" | "dm") => void;
  /** 删除指定消息（对应真实端 deleteMessage：按钮「清除上一条消息」开关） */
  removeMessage: (target: "group" | "dm", id: number) => void;
}

export const TgSimulator = forwardRef<TgSimulatorHandle, TgSimulatorProps>(function TgSimulator({
  config,
  botName,
  groupTitle = "测试群组",
  nodeId,
  onNodeNavigate,
  systemNote,
  startWelcomeText,
  botUsername,
  templateVars,
  promptMessage,
  onUserSend,
  memberCount = "12 位成员",
  joinPhase,
  onRequestJoin,
  view = "group",
  onBack,
  onOpenSettings,
  showMenuInPrivate = false,
  onTgApiFunc,
  replyKeyboard,
  onReplyButtonClick,
  silentUserSend = false,
  commands,
  adPreview = null,
}, ref) {
  const history = useRef<string[]>([]);
  const [messages, setMessages] = useState<SimMessage[]>([]);
  // 与机器人的私聊消息流（验证码在此输入，与群组消息完全隔离）
  const [dmMessages, setDmMessages] = useState<SimMessage[]>([]);
  const [input, setInput] = useState("");
  const [pressed, setPressed] = useState<string | null>(null);
  // v2.3 输入区扩展：指令菜单滑屏（左侧「菜单」按钮 / 右侧「/」图标）与自定义键盘面板（⌨️ 图标）
  const [cmdMenuOpen, setCmdMenuOpen] = useState(false);
  const [kbPanelOpen, setKbPanelOpen] = useState(false);
  const commandsConfigured = Boolean(commands && commands.length > 0);
  const keyboardConfigured = Boolean(replyKeyboard && replyKeyboard.root.rows.length > 0);
  const [requestingJoin, setRequestingJoin] = useState(false);
  const nextId = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const menuMessageRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // 命令式句柄（v2.1.16）：宿主（TGAPI 弹窗仿真流程）驱动消息流追加/清空
  useImperativeHandle(
    ref,
    (): TgSimulatorHandle => ({
      appendMessage: (target, message) => {
        const entry: SimMessage = {
          id: nextId.current++,
          from: message.from,
          sender: message.from === "user" ? "我" : message.from === "system" ? "system" : botName,
          content: { type: "text", text: message.text, mediaUrl: "", items: [] },
          ...(message.tone ? { tone: message.tone } : {}),
          ...(message.inlineButtons && message.inlineButtons.rows.length > 0
            ? { inlineButtons: message.inlineButtons }
            : {}),
          time: nowTime(),
        };
        if (target === "dm") setDmMessages((prev) => [...prev, entry]);
        else setMessages((prev) => [...prev, entry]);
        return entry.id;
      },
      patchMessage: (target, id, patch) => {
        const setter = target === "dm" ? setDmMessages : setMessages;
        setter((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  ...(patch.text !== undefined
                    ? { content: { type: "text" as const, text: patch.text, mediaUrl: "", items: [] } }
                    : {}),
                  ...(patch.tone !== undefined ? { tone: patch.tone } : {}),
                }
              : item,
          ),
        );
      },
      clearStream: (target) => {
        if (target === "dm") setDmMessages([]);
        else setMessages([]);
      },
      removeMessage: (target, id) => {
        const setter = target === "dm" ? setDmMessages : setMessages;
        setter((prev) => prev.filter((item) => item.id !== id));
      },
    }),
    [botName],
  );
  // SSR 期间为空字符串，水合完成后显示本地时间 → 消除服务端/客户端时区不一致的水合错误
  const clock = useSyncExternalStore(subscribeClock, getClockSnapshot, getServerClockSnapshot);

  const currentNode = useMemo<MenuNode>(() => {
    if (nodeId === "root") return config.root;
    let node: MenuNode | undefined;
    const walk = (current: MenuNode): void => {
      for (const row of current.rows) {
        for (const button of row.buttons) {
          if (button.id === nodeId && button.submenu) {
            node = button.submenu;
            return;
          }
          if (button.submenu) walk(button.submenu);
        }
      }
    };
    walk(config.root);
    return node ?? config.root;
  }, [config, nodeId]);

  const vars: MenuTemplateVars = {
    chat_id: "-1001998877661",
    user_id: "777000",
    username: "preview_user",
    first_name: "预览",
    last_name: "用户",
    chat_title: groupTitle,
    message_id: "1024",
    ...(templateVars ?? {}),
  };
  const [sending, setSending] = useState(false);
  const isPrivate = view === "private";

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, dmMessages, view, nodeId]);

  /** 向指定消息流追加消息（group=群组聊天，dm=与机器人的私聊） */
  const appendStream = (target: "group" | "dm", message: Omit<SimMessage, "id" | "time">): void => {
    const entry = { ...message, id: nextId.current++, time: nowTime() };
    if (target === "dm") setDmMessages((prev) => [...prev, entry]);
    else setMessages((prev) => [...prev, entry]);
  };

  /** 追加到当前视图的消息流（私聊验证码与群组消息完全隔离） */
  const appendMessage = (message: Omit<SimMessage, "id" | "time">): void => {
    appendStream(isPrivate ? "dm" : "group", message);
  };

  const patchStream = (target: "group" | "dm", id: number, patch: Partial<SimMessage>): void => {
    const setter = target === "dm" ? setDmMessages : setMessages;
    setter((prev) => prev.map((message) => (message.id === id ? { ...message, ...patch } : message)));
  };

  // 进入私聊视图：以系统胶囊说明隐私语义（验证码仅机器人可见，群里看不到）
  useEffect(() => {
    if (view !== "private") return;
    const entry: SimMessage = {
      id: nextId.current++,
      from: "system",
      sender: "system",
      content: {
        type: "text",
        text: "已切换到与机器人的私聊（隐私模式：验证码仅机器人可见，不会出现在群里）",
        mediaUrl: "",
        items: [],
      },
      time: nowTime(),
    };
    setDmMessages((prev) => [...prev, entry]);
  }, [view]);

  /** 自定义键盘按钮点击（v2.2.0）：宿主驱动真实流程仿真；未传宿主时回显按钮文本 */
  const handleReplyButtonClick = async (button: CustomKeyboardButton): Promise<void> => {
    if (pressed) return;
    setPressed(button.id);
    setTimeout(() => setPressed(null), 250);
    if (onReplyButtonClick) {
      await onReplyButtonClick(button);
      return;
    }
    appendMessage({
      from: "user",
      sender: "我",
      content: { type: "text", text: button.text, mediaUrl: "", items: [] },
    });
    appendMessage({
      from: "bot",
      sender: botName,
      content: { type: "text", text: `（未接入真实流程：点击「${button.text}」）`, mediaUrl: "", items: [] },
    });
  };

  const handleButtonClick = async (button: MenuButton, host?: { messageId: number }): Promise<void> => {
    if (pressed) return;
    setPressed(button.id);
    setTimeout(() => setPressed(null), 250);

    const action = button.action;
    if (action.clearPreviousMessage === true) {
      appendMessage({
        from: "system",
        sender: "system",
        content: {
          type: "text",
          text: "🧹 真实端将先删除上一条机器人消息（deleteMessage）再执行本按钮动作",
          mediaUrl: "",
          items: [],
        },
      });
    }
    if (
      !host &&
      action.backAfterAction !== false &&
      nodeId !== "root" &&
      action.type !== "submenu" &&
      action.type !== "back"
    ) {
      appendMessage({
        from: "system",
        sender: "system",
        content: {
          type: "text",
          text: "↩ 真实端动作完成后原消息内嵌按钮将直接切回上一级菜单（不发送新消息）",
          mediaUrl: "",
          items: [],
        },
      });
    }
    if (action.type === "submenu") {
      if (!button.submenu) return;
      if (host) {
        // v4.0.8 附带内嵌按钮内的子菜单：在同一消息内切换按钮（对应真实端 ctx.menu.nav）
        const current = (isPrivate ? dmMessages : messages).find((item) => item.id === host.messageId);
        patchStream(isPrivate ? "dm" : "group", host.messageId, {
          inlineHistory: [...(current?.inlineHistory ?? []), current?.inlineButtons].filter(
            (node): node is MenuNode => Boolean(node),
          ),
          inlineButtons: button.submenu,
        });
        return;
      }
      history.current.push(nodeId);
      onNodeNavigate(button.id);
      return;
    }
    if (action.type === "back") {
      if (host) {
        const current = (isPrivate ? dmMessages : messages).find((item) => item.id === host.messageId);
        const navHistory = [...(current?.inlineHistory ?? [])];
        const previous = navHistory.pop();
        if (!previous) return;
        patchStream(isPrivate ? "dm" : "group", host.messageId, {
          inlineHistory: navHistory,
          inlineButtons: previous,
        });
        return;
      }
      const target = history.current.pop() ?? "root";
      onNodeNavigate(target);
      return;
    }
    if (action.type === "url" || action.type === "web_app") {
      if (action.url) window.open(action.url, "_blank", "noopener");
      return;
    }
    if (action.type === "switch_inline" || action.type === "switch_inline_current") {
      setInput(action.switch_query ?? "");
      return;
    }
    if (action.type === "reply") {
      const text = action.content?.text || action.text || "";
      const content: MenuMessageContent =
        action.content && (action.content.type !== "text" || text)
          ? { ...action.content, text: renderMenuTemplate(text, vars) }
          : { type: "text", text: renderMenuTemplate(text, vars) || "（未配置回复内容）", mediaUrl: "", items: [] };
      appendMessage({
        from: "bot",
        sender: botName,
        content,
        // v4.0.8 该条消息附带的消息内嵌按钮（仅附在这条消息底部）
        ...(action.inlineButtons && action.inlineButtons.rows.length > 0
          ? { inlineButtons: action.inlineButtons }
          : {}),
      });
      return;
    }
    if (action.type === "support") {
      // v4.0.8 客服支持 / 用户反馈：真实端发送客服支持消息 + 「提交工单」「我的工单」内嵌按钮
      appendMessage({
        from: "bot",
        sender: botName,
        content: { type: "text", text: simulateSupportWelcomeText(button.text), mediaUrl: "", items: [] },
        inlineButtons: SIM_SUPPORT_BUTTONS,
      });
      return;
    }
    if (action.type === "command") {
      // v2.1.10 仿真预览：执行指令按钮 —— 真实机器人将按指令名调用指令处理器
      const name = (action.target ?? "").trim().replace(/^\//, "");
      appendMessage({
        from: "bot",
        sender: botName,
        content: {
          type: "text",
          text: name
            ? `⌨️ /${name}\n\n（真实机器人将真实执行 /${name} 指令：内置指令或指令管理中启用的自定义指令）`
            : "⚠️ 该按钮还没有绑定指令：请在按钮配置中选择要执行的指令",
          mediaUrl: "",
          items: [],
        },
      });
      return;
    }
    if (action.type === "verify") {
      // v2.1.12 仿真预览：外部验证 API 按钮 —— 真实 Telegram 中点击后 force-reply
      // 要求在输入框回复验证码，按绑定的验证方法真实核验（仿真屏无法输入真实验证码）
      const methodId = action.verify?.method_id?.trim() ?? "";
      const prompt = action.verify?.prompt_text?.trim() || "🔐 请回复本消息并输入验证码完成验证";
      appendMessage({
        from: "bot",
        sender: botName,
        content: {
          type: "text",
          text: methodId
            ? `${prompt}\n\n（外部验证 API 按钮：真实 Telegram 中点击后将在输入框要求回复验证码，按绑定的验证方法真实核验）`
            : "⚠️ 该按钮还没有绑定验证方法：请在按钮配置中选择绑定的验证方法",
          mediaUrl: "",
          items: [],
        },
      });
      return;
    }
    if (action.type === "tgapi_func") {
      // v2.1.16：TGAPI 功能按钮 —— 宿主（TGAPI 弹窗）执行真实流程仿真；
      // 未传 onTgApiFunc 时保持占位提示（不出现死路）
      if (onTgApiFunc) {
        void onTgApiFunc(button);
        return;
      }
      appendMessage({
        from: "bot",
        sender: botName,
        content: {
          type: "text",
          text: "（TGAPI 功能按钮：真实机器人将执行对应指令流程）",
          mediaUrl: "",
          items: [],
        },
      });
      return;
    }
  };

  const sendText = async (rawText: string): Promise<void> => {
    const text = rawText.trim();
    if (!text || sending) return;
    const stream: "group" | "dm" = isPrivate ? "dm" : "group";
    appendStream(stream, {
      from: "user",
      sender: "我",
      content: { type: "text", text, mediaUrl: "", items: [] },
    });
    setInput("");
    if (!onUserSend) return;
    // appendStream 立即分配 id：loading 消息将拿到当前 nextId
    const loadingId = nextId.current;
    setSending(true);
    if (!silentUserSend) {
      appendStream(stream, {
        from: "bot",
        sender: botName,
        content: { type: "text", text: "", mediaUrl: "", items: [] },
        loading: true,
      });
    }
    try {
      const result = await onUserSend(text);
      if (silentUserSend) return;
      patchStream(stream, loadingId, {
        loading: false,
        content: {
          type: "text",
          text: result.ok ? result.text : `⚠️ ${result.text}`,
          mediaUrl: "",
          items: [],
        },
      });
      if (result.ok && result.joined) {
        // 验证通过：回到群组视图后展示入群系统提示（验证码与验证对话只存在于私聊）
        appendStream("group", {
          from: "system",
          sender: "system",
          content: { type: "text", text: "验证通过，你已加入群组", mediaUrl: "", items: [] },
        });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      patchStream(stream, loadingId, {
        loading: false,
        content: { type: "text", text: `⚠️ ${detail}`, mediaUrl: "", items: [] },
      });
    } finally {
      setSending(false);
    }
  };

  /** 点击「申请加入群组」：结果以系统胶囊消息展示（失败红色，成功由机器人提示消息接续） */
  const handleJoinClick = async (): Promise<void> => {
    if (!onRequestJoin || requestingJoin) return;
    setRequestingJoin(true);
    try {
      const result = await onRequestJoin();
      if (!result.ok) {
        appendMessage({
          from: "system",
          sender: "system",
          content: { type: "text", text: `⚠️ ${result.message}`, mediaUrl: "", items: [] },
          tone: "error",
        });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      appendMessage({
        from: "system",
        sender: "system",
        content: { type: "text", text: `⚠️ ${detail}`, mediaUrl: "", items: [] },
        tone: "error",
      });
    } finally {
      setRequestingJoin(false);
    }
  };

  const totalButtons = currentNode.rows.reduce((sum, row) => sum + row.buttons.length, 0);
  const isRoot = nodeId === "root";

  return (
    <div className="flex h-full min-h-[560px] flex-col overflow-hidden rounded-[2rem] border-8 border-[#0c0d10] shadow-2xl">
      <div
        className="flex items-center gap-3 px-4 py-3"
        style={{ background: "linear-gradient(180deg, rgba(90,130,95,0.35), rgba(90,130,95,0.08))", backdropFilter: "blur(2px)" }}
      >
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            aria-label="返回群组列表"
            className="-ml-1 cursor-pointer px-1 text-lg leading-none text-white/90 transition-colors hover:text-white"
          >
            ‹
          </button>
        ) : (
          <span className="text-sm text-white/90">‹</span>
        )}
        {isPrivate ? (
          <>
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white/80 text-base font-bold text-[#3390ec]">
              {botName.slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.35)]">
                {botName}
              </p>
              <p className="text-sm text-white/85 [text-shadow:0_1px_2px_rgba(0,0,0,0.3)]">机器人 · 私聊（验证码仅双方可见）</p>
            </div>
          </>
        ) : (
          <>
            {onOpenSettings ? (
              <button
                type="button"
                onClick={onOpenSettings}
                aria-label="打开群组设置"
                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-white/80 text-sm font-bold text-[#4a7a52] transition-transform active:scale-95"
              >
                {groupTitle.slice(0, 1)}
              </button>
            ) : (
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white/80 text-sm font-bold text-[#4a7a52]">
                {groupTitle.slice(0, 1)}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.35)]">
                {groupTitle}
              </p>
              {memberCount ? (
                <p className="text-sm text-white/85 [text-shadow:0_1px_2px_rgba(0,0,0,0.3)]">{memberCount}</p>
              ) : null}
            </div>
          </>
        )}
        {onOpenSettings ? (
          <>
            <Search className="h-4 w-4 text-white/90" />
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="打开群组设置"
              className="cursor-pointer text-white/90 transition-colors hover:text-white"
            >
              <MoreVertical className="h-4 w-4" />
            </button>
          </>
        ) : (
          <>
            <Search className="h-4 w-4 text-white/90" />
            <MoreVertical className="h-4 w-4 text-white/90" />
          </>
        )}
      </div>

      {!isPrivate ? (
        <button
          type="button"
          onClick={() => menuMessageRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })}
          className="flex items-center gap-2 border-b border-black/5 bg-white/80 px-4 py-2 text-left backdrop-blur-sm"
        >
          <Pin className="h-4 w-4 shrink-0 rotate-45 text-[#3390ec]" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-[#3390ec]">置顶消息</p>
            <p className="truncate text-sm text-[#3b4a54]">
              {config.content.text || "（菜单消息）"} · {isRoot ? "主菜单" : "子菜单"}（{totalButtons} 个按钮）
            </p>
          </div>
        </button>
      ) : null}

      <div ref={scrollRef} style={WALLPAPER_STYLE} className="flex-1 space-y-2 overflow-y-auto px-3 py-4">
        <div className="flex justify-center py-1">
          <span className="rounded-full bg-black/25 px-3 py-1 text-sm text-white">
            {systemNote ?? "机器人已就绪，下方为消息内嵌按钮实时预览"}
          </span>
        </div>

        {/* v4.0.3 广告配置预览：开启广告配置并选择多条广告后，按发布顺序渲染每条
            广告消息气泡（与真实发布同一条 Telegram HTML 管道 + 相同媒体宫格） */}
        {adPreview && adPreview.length > 0
          ? adPreview.map((message, index) => (
              <div key={`ad-preview-${index}`} className="flex max-w-[86%] flex-col items-start">
                <div className="w-full rounded-2xl rounded-bl-md bg-white px-3 py-2 shadow-sm">
                  <p className="mb-0.5 text-sm font-semibold" style={{ color: nameColor(botName) }}>
                    {botName}
                  </p>
                  {message.media.length > 0 ? (
                    <div className="space-y-1.5">
                      <AdMediaGrid media={message.media} />
                      {message.telegramHtml ? (
                        <div className="tg-html break-words text-sm leading-relaxed text-[#0f0f0f]" dangerouslySetInnerHTML={{ __html: message.telegramHtml }} />
                      ) : null}
                    </div>
                  ) : (
                    <div className="tg-html break-words text-sm leading-relaxed text-[#0f0f0f]" dangerouslySetInnerHTML={{ __html: message.telegramHtml || "（无内容）" }} />
                  )}
                  <AdInlineButtons buttons={message.buttons} />
                </div>
                <p className="mt-0.5 text-sm text-white/95 [text-shadow:0_1px_2px_rgba(0,0,0,0.35)]">
                  {clock}
                  <span className="ml-2 rounded-full bg-black/25 px-2 py-0.5 text-xs">
                    📣 广告 {index + 1}/{adPreview.length}{message.pin ? " · 发布后置顶" : ""}
                  </span>
                </p>
              </div>
            ))
          : null}

        {/* v2.0.5：验证提示消息在私聊视图（私聊验证）与群聊视图（群内验证消息）均渲染 ——
            群内验证模式下真实行为就是机器人在群内发送该消息 */}
        {promptMessage ? (
          <div className="flex max-w-[86%] flex-col items-start">
            <div className="w-full rounded-2xl rounded-bl-md border-l-4 border-[#3390ec] bg-white px-3 py-2 shadow-sm">
              <p className="mb-0.5 text-sm font-semibold" style={{ color: nameColor(botName) }}>
                {botName}
              </p>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[#0f0f0f]">
                {promptMessage.text}
              </p>
              {promptMessage.hint ? (
                <p className="mt-1 rounded-md bg-[#3390ec]/10 px-2 py-1 text-sm font-medium text-[#3390ec]">
                  ↩︎ {promptMessage.hint}
                </p>
              ) : null}
            </div>
            <p className="mt-0.5 text-sm text-[#3b4a54]/70">{clock}</p>
          </div>
        ) : null}

        {/* v2.1.16：showMenuInPrivate 时私聊视图也渲染菜单消息+键盘
           （TGAPI 仿真：机器人初始消息+内嵌按钮在私聊中，随左侧配置实时同步） */}
        {!isPrivate || showMenuInPrivate ? (
          <div className="flex max-w-[86%] flex-col items-start">
            <div
              ref={menuMessageRef}
              className="w-full rounded-2xl rounded-bl-md bg-white px-3 py-2 shadow-sm"
            >
              <p className="mb-0.5 text-sm font-semibold" style={{ color: nameColor(botName) }}>
                {botName}
              </p>
              {startWelcomeText?.trim() ? (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[#0f0f0f]">
                  {renderBotTextVars(startWelcomeText, {
                    botName,
                    botUsername,
                    chatTitle: groupTitle,
                  })}
                </p>
              ) : config.content.type === "text" ? (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[#0f0f0f]">
                  {config.content.text}
                </p>
              ) : (
                <MediaBlock content={config.content} />
              )}
            </div>
            <MenuKeyboard node={currentNode} pressedId={pressed} onButtonClick={handleButtonClick} />
            <p className="mt-0.5 text-right text-sm text-white/95 [text-shadow:0_1px_2px_rgba(0,0,0,0.35)]">
              {clock}
            </p>
          </div>
        ) : null}

        {(isPrivate ? dmMessages : messages).map((message) => {
          if (message.from === "system") {
            return (
              <div key={message.id} className="flex justify-center py-1">
                <span
                  className={`rounded-full px-3 py-1 text-center text-xs leading-relaxed ${
                    message.tone === "error" ? "bg-red-900/70 text-white" : "bg-black/25 text-white"
                  }`}
                >
                  {message.content.text}
                </span>
              </div>
            );
          }
          const outgoing = message.from === "user";
          const hasMedia = message.content.type !== "text";
          return (
            <div key={message.id} className={`flex max-w-[86%] flex-col ${outgoing ? "items-end" : "items-start"}`}>
              <div
                className={`w-full px-3 py-2 shadow-sm ${
                  outgoing ? "rounded-2xl rounded-br-md bg-[#effdde]" : "rounded-2xl rounded-bl-md bg-white"
                }`}
              >
                {!outgoing ? (
                  <p className="mb-0.5 text-sm font-semibold" style={{ color: nameColor(message.sender) }}>
                    {message.sender}
                  </p>
                ) : null}
                {message.loading ? (
                  <span className="inline-flex items-center gap-1 py-1 text-[#a0adb8]">
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#a0adb8] [animation-delay:0ms]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#a0adb8] [animation-delay:120ms]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#a0adb8] [animation-delay:240ms]" />
                  </span>
                ) : hasMedia ? (
                  <MediaBlock content={message.content} />
                ) : (
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[#0f0f0f]">
                    {message.content.text}
                  </p>
                )}
              </div>
              {/* v4.0.8 该条消息附带的消息内嵌按钮（「发送一条消息」附加；子菜单在同一消息内切换） */}
              {!outgoing && message.inlineButtons && message.inlineButtons.rows.length > 0 ? (
                <MenuKeyboard
                  node={message.inlineButtons}
                  pressedId={pressed}
                  onButtonClick={(button) => void handleButtonClick(button, { messageId: message.id })}
                />
              ) : null}
              <p
                className={`mt-0.5 text-right text-sm ${
                  outgoing ? "text-[#4f8a55]" : "text-[#3b4a54]/70"
                }`}
              >
                {message.time}
                {outgoing ? " ✓✓" : ""}
              </p>
            </div>
          );
        })}
      </div>

      {!isPrivate && joinPhase === "idle" ? (
        <div className="px-3 py-3" style={WALLPAPER_STYLE}>
          <button
            type="button"
            onClick={() => void handleJoinClick()}
            disabled={!onRequestJoin || requestingJoin}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#3390ec] py-3 text-[15px] font-medium text-white shadow-sm transition-colors hover:bg-[#2b7cc9] active:bg-[#2470b8] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {requestingJoin ? (
              <>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                正在申请加入…
              </>
            ) : (
              "申请加入群组"
            )}
          </button>
        </div>
      ) : (
        <div style={WALLPAPER_STYLE}>
          {/* v2.3 指令菜单滑屏（向上滑出）：左侧「菜单」按钮 / 右侧「/」图标均可开合；
              点按指令行 = 发送该指令（真实端等价于用户发送 /name 触发对应 handler） */}
          <div
            aria-hidden={!cmdMenuOpen}
            className={`overflow-hidden transition-all duration-200 ease-out ${
              cmdMenuOpen && commandsConfigured ? "max-h-72 opacity-100" : "max-h-0 opacity-0"
            }`}
          >
            <div className="mx-2 mb-1 rounded-xl border border-black/10 bg-white shadow-md">
              <p className="px-3 pt-2 text-[11px] font-medium text-[#a0adb8]">指令菜单</p>
              <div className="max-h-60 overflow-y-auto py-1">
                {(commands ?? []).map((command) => (
                  <button
                    key={command.name}
                    type="button"
                    onClick={() => {
                      setCmdMenuOpen(false);
                      void sendText(`/${command.name}`);
                    }}
                    className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-black/[0.04]"
                  >
                    <span className="shrink-0 text-sm font-medium text-[#3390ec]">/{command.name}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-[#3b4a54]" title={command.description}>
                      {command.description}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* v2.2.1 输入框：左侧「菜单」按钮（已配置指令时显示）+ 输入框内右侧固定的「/」与「⌨️」图标 */}
          <div className="flex items-center gap-2 px-3 py-2.5">
          {commandsConfigured ? (
            <button
              type="button"
              onClick={() => setCmdMenuOpen((prev) => !prev)}
              aria-label="指令菜单"
              title={cmdMenuOpen ? "收起指令菜单" : "展开指令菜单"}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full shadow-sm transition-colors ${
                cmdMenuOpen ? "bg-[#3390ec] text-white" : "bg-white text-[#3390ec]"
              }`}
            >
              <MenuIcon className="h-4 w-4" />
            </button>
          ) : null}
          <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full bg-white px-3 py-2 shadow-sm">
            <Smile className="h-5 w-5 shrink-0 text-[#a0adb8]" />
            <input
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                // v2.2.1：仿真屏嵌入设计器 <form> 内，Enter 必须阻止隐式表单提交
                if (event.key === "Enter") {
                  event.preventDefault();
                  void sendText(input);
                }
              }}
              placeholder={
                replyKeyboard && replyKeyboard.root.rows.length > 0 && replyKeyboard.options.inputPlaceholder.trim()
                  ? replyKeyboard.options.inputPlaceholder.trim()
                  : joinPhase === "awaiting_code"
                    ? sending
                      ? "验证中..."
                      : "输入验证码，点击右侧发送按钮..."
                    : onUserSend
                      ? sending
                        ? "发送中..."
                        : "输入消息，Enter 发送..."
                      : "写消息..."
              }
              className="min-w-0 flex-1 bg-transparent text-sm text-[#0f0f0f] outline-none placeholder:text-[#a0adb8]"
            />
            <Paperclip className="h-4 w-4 shrink-0 text-[#a0adb8]" />
            {/* 「/」图标：固定显示；已配置指令时点击开合指令菜单滑屏，未配置时置灰 */}
            <button
              type="button"
              onClick={() => commandsConfigured && setCmdMenuOpen((prev) => !prev)}
              disabled={!commandsConfigured}
              aria-label="斜杠指令"
              title={commandsConfigured ? (cmdMenuOpen ? "收起指令菜单" : "指令菜单") : "未配置指令菜单"}
              className={`flex h-6 w-7 shrink-0 items-center justify-center rounded-md border text-sm font-semibold transition-colors ${
                commandsConfigured
                  ? cmdMenuOpen
                    ? "border-[#3390ec] bg-[#3390ec] text-white"
                    : "border-[#c4d3de] bg-white text-[#3390ec]"
                  : "border-[#e2e8ed] bg-white text-[#c4cfda]"
              }`}
            >
              /
            </button>
            {/* 「⌨️」图标：启用并配置自定义键盘后显示（「/」右侧并排）；默认置灰（面板收起），
                点击在输入框下方滑动展开/收起自定义键盘 */}
            {keyboardConfigured ? (
              <button
                type="button"
                onClick={() => setKbPanelOpen((prev) => !prev)}
                aria-label="自定义键盘"
                title={kbPanelOpen ? "收起自定义键盘" : "展开自定义键盘"}
                className={`flex h-6 w-7 shrink-0 items-center justify-center rounded-md border transition-colors ${
                  kbPanelOpen
                    ? "border-[#3390ec] bg-[#3390ec] text-white"
                    : "border-[#c4d3de] bg-white text-[#8fa3b0]"
                }`}
              >
                <Keyboard className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => void sendText(input)}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full shadow-sm transition-colors ${
              input.trim() ? "bg-[#3390ec] text-white" : "bg-white text-[#a0adb8]"
            }`}
            aria-label="发送"
          >
            {input.trim() || joinPhase === "awaiting_code" ? (
              <SendHorizontal className="h-4 w-4" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </button>
          </div>
          {/* v2.2.1 自定义键盘（ReplyKeyboard）：底部键盘面板（样式=KeyboardButton.style）；
              v2.3 默认收起，经输入框内「⌨️」图标切换，滑动展开/收起 */}
          <div
            aria-hidden={!kbPanelOpen}
            className={`overflow-hidden transition-all duration-200 ease-out ${
              kbPanelOpen && keyboardConfigured ? "max-h-72 opacity-100" : "max-h-0 opacity-0"
            }`}
          >
          {replyKeyboard && replyKeyboard.root.rows.length > 0 ? (
            <div className="border-t border-black/10 px-2 pb-1 pt-2">
              {replyKeyboard.root.rows.map((row, rowIndex) => (
                <div key={row.id || rowIndex} className="mb-[3px] flex gap-[3px]">
                  {row.buttons.map((button) => {
                    const isPrimary = button.style === "primary";
                    const isDanger = button.style === "danger";
                    const isSuccess = button.style === "success";
                    return (
                      <button
                        key={button.id || button.text}
                        type="button"
                        onClick={() => void handleReplyButtonClick(button)}
                        className={`min-w-0 flex-1 truncate rounded-lg px-2 py-2.5 text-center text-sm font-medium transition-colors ${
                          isPrimary
                            ? "bg-[#54a9eb] text-white hover:bg-[#4a9bdd]"
                            : isDanger
                              ? "bg-[#ec5e5e] text-white hover:bg-[#dd4f4f]"
                              : isSuccess
                                ? "bg-[#63cf64] text-white hover:bg-[#55c057]"
                                : "bg-white/90 text-[#1c1e21] hover:bg-white"
                        } ${pressed === button.id ? "brightness-90" : ""}`}
                        title={button.text}
                      >
                        {button.text}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : null}
          </div>
        </div>
      )}
    </div>
  );
});
