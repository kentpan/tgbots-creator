"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { IDomEditor, IEditorConfig, IToolbarConfig, IButtonMenu } from "@wangeditor/editor";
import "@wangeditor/editor/dist/css/style.css";

/**
 * RichEditor — wangeditor5 富文本编辑器（React 版）
 *
 * 移植自 mfzl 项目文章管理的 RichEditor.vue（@wangeditor/editor 5.1.23）：
 * - 工具栏：标题/加粗/斜体/下划线/删除线、颜色、列表、对齐、引用、
 *   代码块、表格、插入图片、「HTML 源码」「Markdown 源码」自定义扩展按钮；
 * - 按需求移除 mfzl 的「插入支付」「插入卡密购买」两个 toolbar（pay-entry 扩展不移植）；
 * - v4.0.4「插入链接」弹窗（替换原生 insertLink，参考 mfzl insertLinkPan）：
 *   URL 链接 / 群组 / 频道 / BOT 四个 tab；资源 tab 支持 卡片样式 / 简单链接
 *   两种插入模式 —— 卡片 = link-card void 块级元素（mfzl 同款 renderElems/
 *   elemsToHtml/parseElemsHtml/editorPlugin isVoid 四件套，序列化为单行
 *   div[data-w-e-type=link-card]），在内容中显示为卡片链接样式；发布到
 *   Telegram 时经 rich-html 管道降级为「类型 emoji + 标题 / 说明 / action 蓝色链接」；
 * - v4.0.4「Markdown 源码」切换按钮（HTML 源码按钮之后）：HTML ↔ Markdown
 *   双向转换（turndown + GFM 插件 / marked），直接编辑 markdown 源码，
 *   切回可视化时把编辑过的内容写回编辑器；链接卡片以单行 HTML 块原样
 *   保留在 markdown 中（round-trip 不丢失）；
 * - 「HTML 源码」切换按钮：Boot.registerModule 幂等注册（同 mfzl），源码模式为
 *   深色代码层 + 透明 textarea 叠加直接编辑（mfzl 同款交互，去 Prism 高亮依赖）；
 * - SSR 安全：@wangeditor/editor 顶层 import 触碰浏览器全局，全部走客户端动态 import，
 *   类型 import(type-only) 不产生运行时代码；CSS 走静态 import（仅样式无 JS 执行）。
 */

// ---------- 源码模式类型（可视化 / HTML 源码 / Markdown 源码三态互斥） ----------
type SourceKind = "" | "html" | "md";

// ---------- 模块级「HTML/Markdown 源码」扩展按钮注册（幂等，防多实例重复注册） ----------
let sourceMenuRegistered = false;
let sourceMenuRegistering: Promise<void> | null = null;
/** 当前挂载实例注入的「切换源码模式」回调（扩展按钮 exec 调用） */
let sourceToggleBridge: (() => void) | null = null;
let markdownToggleBridge: (() => void) | null = null;
/** 当前是否处于源码模式（扩展按钮 isActive 读取） */
let sourceActiveFlag = false;
let markdownActiveFlag = false;

async function ensureSourceMenusModule(): Promise<void> {
  if (sourceMenuRegistered) return;
  if (sourceMenuRegistering) return sourceMenuRegistering;
  sourceMenuRegistering = (async () => {
    const { Boot } = await import("@wangeditor/editor");
    class ViewHtmlSourceMenu implements IButtonMenu {
      readonly tag = "button";
      // 源码切换不依赖选区；不设 alwaysEnable 时 editor 失焦（选区为空）会被工具栏统一置灰
      readonly alwaysEnable = true;
      get title(): string {
        return "HTML 源码";
      }
      get iconSvg(): string {
        return '<svg viewBox="0 0 24 24"><path d="M9.4 16.6 4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0 4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z"></path></svg>';
      }
      getValue(): string | boolean {
        return false;
      }
      isActive(): boolean {
        return sourceActiveFlag;
      }
      isDisabled(): boolean {
        return false;
      }
      exec(): void {
        sourceToggleBridge?.();
      }
    }
    class ViewMarkdownSourceMenu implements IButtonMenu {
      readonly tag = "button";
      readonly alwaysEnable = true;
      get title(): string {
        return "Markdown 源码";
      }
      get iconSvg(): string {
        return '<svg viewBox="0 0 24 24"><path d="M20.56 18H3.44C2.65 18 2 17.37 2 16.59V7.41C2 6.63 2.65 6 3.44 6h17.12c.79 0 1.44.63 1.44 1.41v9.18c0 .78-.65 1.41-1.44 1.41zM6.81 15.19v-3.66l1.92 2.36 1.92-2.36v3.66h1.93V8.81h-1.93l-1.92 2.44-1.92-2.44H4.89v6.38h1.92zm11.85-3.19h-1.92V8.81h-1.93V12H12.9l2.88 3.28L18.66 12z"></path></svg>';
      }
      getValue(): string | boolean {
        return false;
      }
      isActive(): boolean {
        return markdownActiveFlag;
      }
      isDisabled(): boolean {
        return false;
      }
      exec(): void {
        markdownToggleBridge?.();
      }
    }
    for (const menu of [
      { key: "viewHtmlSource", factory: () => new ViewHtmlSourceMenu() },
      { key: "viewMarkdownSource", factory: () => new ViewMarkdownSourceMenu() },
    ]) {
      try {
        Boot.registerModule({ menus: [menu] });
      } catch (error) {
        // 幂等注册：同 key 重复注册抛 "Duplicated key"，同语义视为已注册成功
        const msg = error instanceof Error ? error.message : String(error);
        if (!/duplicated key/i.test(msg)) throw error;
      }
    }
    sourceMenuRegistered = true;
  })();
  try {
    await sourceMenuRegistering;
  } finally {
    sourceMenuRegistering = null;
  }
}

// ---------- 模块级「插入链接」扩展按钮注册（幂等） ----------
let linkMenuRegistered = false;
let linkMenuRegistering: Promise<void> | null = null;
/** 当前挂载实例注入的「打开插入链接弹窗」回调（扩展按钮 exec 调用） */
let linkOpenBridge: (() => void) | null = null;

async function ensureLinkMenuModule(): Promise<void> {
  if (linkMenuRegistered) return;
  if (linkMenuRegistering) return linkMenuRegistering;
  linkMenuRegistering = (async () => {
    const { Boot } = await import("@wangeditor/editor");
    class InsertLinkPanMenu implements IButtonMenu {
      readonly tag = "button";
      readonly alwaysEnable = true; // 链接弹窗不依赖选区（无选区时插入新文本链接）
      get title(): string {
        return "插入链接";
      }
      get iconSvg(): string {
        return '<svg viewBox="0 0 24 24"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"></path></svg>';
      }
      getValue(): string | boolean {
        return false;
      }
      isActive(): boolean {
        return false;
      }
      isDisabled(): boolean {
        return false;
      }
      exec(): void {
        linkOpenBridge?.();
      }
    }
    try {
      Boot.registerModule({ menus: [{ key: "insertLinkPan", factory: () => new InsertLinkPanMenu() }] });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!/duplicated key/i.test(msg)) throw error;
    }
    linkMenuRegistered = true;
  })();
  try {
    await linkMenuRegistering;
  } finally {
    linkMenuRegistering = null;
  }
}

// ---------- v4.0.4 链接卡片（link-card void 块级元素，mfzl 同款四件套） ----------
type LinkCardKind = "group" | "channel" | "bot";

interface LinkCardData {
  kind: LinkCardKind;
  title: string;
  url: string;
  meta: string;
  action: string;
}

/** 卡片类型常量：编辑器画布图标 / meta 说明行 / action 按钮文案 / 输入占位 */
const LINK_CARD_PRESETS: Record<LinkCardKind, { icon: string; meta: string; action: string; placeholder: string }> = {
  group: { icon: "👥", meta: "Telegram 群组", action: "加入群组", placeholder: "@yourgroup 或 https://t.me/yourgroup" },
  channel: { icon: "📢", meta: "Telegram 频道", action: "加入频道", placeholder: "@yourchannel 或 https://t.me/yourchannel" },
  bot: { icon: "🤖", meta: "Telegram 机器人", action: "打开机器人", placeholder: "@yourbot 或 https://t.me/yourbot" },
};

/** 属性值转义（data-* 与 href 序列化用，mfzl 同规则） */
function escapeCardAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 卡片文本内容转义（title/meta/action 进 HTML 内容） */
function escapeCardText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * 卡片对外 HTML（存库 + 发布管道 + setHtml 回填解析三端统一结构）。
 * 单行输出（多行 HTML 块会被 markdown 转换截断，单行保证块级透传完整）。
 */
function linkCardOuterHtml(d: LinkCardData): string {
  const preset = LINK_CARD_PRESETS[d.kind] ?? LINK_CARD_PRESETS.group;
  const attrs = `class="link-card link-card-${escapeCardAttr(d.kind)}" data-w-e-type="link-card" data-kind="${escapeCardAttr(d.kind)}" data-title="${escapeCardAttr(d.title)}" data-url="${escapeCardAttr(d.url)}" data-meta="${escapeCardAttr(d.meta)}" data-action="${escapeCardAttr(d.action)}"`;
  const inner = `<span class="lc-icon">${preset.icon}</span><span class="lc-body"><span class="lc-title">${escapeCardText(d.title)}</span>${d.meta ? `<span class="lc-meta">${escapeCardText(d.meta)}</span>` : ""}</span><span class="lc-btn">${escapeCardText(d.action)}</span>`;
  const body = d.url
    ? `<a class="link-card-inner" href="${escapeCardAttr(d.url)}" target="_blank" rel="nofollow noopener noreferrer">${inner}</a>`
    : `<div class="link-card-inner">${inner}</div>`;
  return `<div ${attrs}>${body}</div>`;
}

let linkCardModuleRegistered = false;
let linkCardModuleRegistering: Promise<void> | null = null;

async function ensureLinkCardModule(): Promise<void> {
  if (linkCardModuleRegistered) return;
  if (linkCardModuleRegistering) return linkCardModuleRegistering;
  linkCardModuleRegistering = (async () => {
    const [wang, snabbdom] = await Promise.all([import("@wangeditor/editor"), import("snabbdom")]);
    const h = snabbdom.h;
    const { Boot } = wang;

    function renderLinkCard(elem: Record<string, unknown>) {
      const kind = String(elem.kind || "group") as LinkCardKind;
      const preset = LINK_CARD_PRESETS[kind] ?? LINK_CARD_PRESETS.group;
      const title = String(elem.title || "");
      const meta = String(elem.meta || "");
      const action = String(elem.action || preset.action);
      return h(
        "div",
        {
          props: { contentEditable: false },
          attrs: { class: `link-card link-card-${kind}`, "data-w-e-type": "link-card" },
        },
        [
          h("div", { attrs: { class: "link-card-inner" } }, [
            h("span", { attrs: { class: "lc-icon" } }, [preset.icon]),
            h("span", { attrs: { class: "lc-body" } }, [
              h("span", { attrs: { class: "lc-title" } }, [title]),
              meta ? h("span", { attrs: { class: "lc-meta" } }, [meta]) : null,
            ].filter(Boolean)),
            h("span", { attrs: { class: "lc-btn" } }, [action]),
          ]),
        ],
      );
    }

    function linkCardToHtml(elem: Record<string, unknown>): string {
      const kind = String(elem.kind || "group") as LinkCardKind;
      const preset = LINK_CARD_PRESETS[kind] ?? LINK_CARD_PRESETS.group;
      return linkCardOuterHtml({
        kind,
        title: String(elem.title || ""),
        url: String(elem.url || ""),
        meta: String(elem.meta || preset.meta),
        action: String(elem.action || preset.action),
      });
    }

    function parseLinkCardHtml(element: Element) {
      const kindRaw = String(element.getAttribute("data-kind") || "group");
      const kind: LinkCardKind = kindRaw === "channel" || kindRaw === "bot" ? kindRaw : "group";
      const preset = LINK_CARD_PRESETS[kind];
      return {
        type: "link-card",
        kind,
        title: String(element.getAttribute("data-title") || ""),
        url: String(element.getAttribute("data-url") || ""),
        meta: String(element.getAttribute("data-meta") || preset.meta),
        action: String(element.getAttribute("data-action") || preset.action),
        children: [{ text: "" }],
      };
    }

    function withLinkCard<T extends { isVoid: (elem: Record<string, unknown>) => boolean }>(editor: T): T {
      const { isVoid } = editor;
      (editor as unknown as { isVoid: (elem: Record<string, unknown>) => boolean }).isVoid = (elem) =>
        String(elem?.type || "") === "link-card" ? true : isVoid(elem);
      return editor;
    }

    try {
      Boot.registerModule({
        renderElems: [{ type: "link-card", renderElem: renderLinkCard as never }],
        elemsToHtml: [{ type: "link-card", elemToHtml: linkCardToHtml as never }],
        parseElemsHtml: [
          { selector: 'div[data-w-e-type="link-card"]', parseElemHtml: parseLinkCardHtml as never },
        ],
        editorPlugin: withLinkCard as never,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!/duplicated key/i.test(msg)) throw error;
    }
    linkCardModuleRegistered = true;
  })();
  try {
    await linkCardModuleRegistering;
  } finally {
    linkCardModuleRegistering = null;
  }
}

// ---------- v4.0.4 HTML ↔ Markdown 转换（turndown+GFM / marked，客户端动态加载） ----------

/** wangeditor HTML → Markdown；链接卡片以单行 HTML 块原样保留（round-trip 不丢失） */
async function htmlToMarkdown(html: string): Promise<string> {
  const TurndownService = (await import("turndown")).default;
  const { gfm } = await import("turndown-plugin-gfm");
  const service = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  gfm(service);
  service.addRule("wangLinkCard", {
    filter: (node) =>
      node.nodeName === "DIV" && node.getAttribute("data-w-e-type") === "link-card",
    replacement: (_content: string, node: Node) => `\n\n${(node as HTMLElement).outerHTML}\n\n`,
  });
  return service.turndown(html || "<p><br></p>");
}

/** Markdown → wangeditor HTML；breaks=true 保留段内单换行（<br> round-trip 保真） */
async function markdownToHtml(markdown: string): Promise<string> {
  const { marked } = await import("marked");
  const html = await marked.parse(markdown, { async: true, gfm: true, breaks: true });
  return String(html || "");
}

// ---------- 插入链接弹窗状态 ----------
type LinkTab = "url" | "group" | "channel" | "bot";

interface LinkModalState {
  open: boolean;
  tab: LinkTab;
  text: string;
  url: string;
  newWindow: boolean;
  insertMode: "card" | "link";
  cardTitle: string;
  cardUrl: string;
  error: string;
}

const LINK_TABS: { key: LinkTab; label: string }[] = [
  { key: "url", label: "URL 链接" },
  { key: "group", label: "群组" },
  { key: "channel", label: "频道" },
  { key: "bot", label: "BOT" },
];

/** 群组/频道/BOT 链接归一化：@name / t.me/… / http(s) 链接 → https://t.me/… 或原链接 */
function normalizeTelegramLink(raw: string): string | null {
  let url = raw.trim();
  if (!url) return null;
  if (url.startsWith("@")) return `https://t.me/${url.slice(1).replace(/^@/, "")}`;
  if (/^t\.me\//i.test(url)) return `https://${url}`;
  if (/^https?:\/\/t\.me\//i.test(url)) return url;
  if (/^https?:\/\//i.test(url)) return url;
  return null;
}

const TOOLBAR_KEYS: Partial<IToolbarConfig> = {
  toolbarKeys: [
    "headerSelect",
    "|",
    "bold",
    "italic",
    "underline",
    "through",
    "|",
    "color",
    "bgColor",
    "|",
    "bulletedList",
    "numberedList",
    "|",
    "justifyLeft",
    "justifyCenter",
    "justifyRight",
    "|",
    "insertLinkPan",
    "blockquote",
    "codeBlock",
    "insertTable",
    "|",
    "insertImage",
    "|",
    "viewHtmlSource",
    "viewMarkdownSource",
  ],
};

export function RichEditor({
  value,
  onChange,
  placeholder = "请输入内容…",
  height = 300,
}: {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  height?: number;
}) {
  const toolbarBoxRef = useRef<HTMLDivElement>(null);
  const editorBoxRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<IDomEditor | null>(null);
  const onChangeRef = useRef(onChange);
  const lastEmitted = useRef(value);
  const sourceKindRef = useRef<SourceKind>("");
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sourceKind, setSourceKind] = useState<SourceKind>("");
  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const [linkModal, setLinkModal] = useState<LinkModalState>({
    open: false,
    tab: "url",
    text: "",
    url: "",
    newWindow: true,
    insertMode: "card",
    cardTitle: "",
    cardUrl: "",
    error: "",
  });
  const [converting, setConverting] = useState(false);

  // 最新 onChange 始终可达（编辑器 change 回调与源码写回共用），渲染期不写 ref
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  /** 把编辑器内容写回（可视化/源码三态共用）：更新 lastEmitted、回调宿主、同步编辑器 */
  const commitHtml = useCallback((html: string): void => {
    lastEmitted.current = html;
    onChangeRef.current(html);
    const editor = editorRef.current;
    if (editor && !editor.isDestroyed) {
      try {
        editor.setHtml(html || "<p><br></p>");
      } catch (error) {
        console.error("[RichEditor] 源码写回编辑器失败：", error);
      }
    }
  }, []);

  /** 应用 Markdown 源码草稿 → 可视化（markdown → HTML 转换并提交） */
  const applyMarkdownDraft = useCallback(async (): Promise<string> => {
    const markdown = draftRef.current;
    const html = await markdownToHtml(markdown);
    commitHtml(html);
    return html;
  }, [commitHtml]);

  /** 进入/退出 HTML 源码模式（扩展按钮 exec 经 sourceToggleBridge 调用） */
  const toggleSourceMode = useCallback((): void => {
    if (sourceKindRef.current !== "html") {
      // 从 Markdown 源码切入：先应用 markdown 草稿，再携带 HTML 进入源码模式
      void (async () => {
        setConverting(true);
        try {
          let htmlBase = lastEmitted.current;
          if (sourceKindRef.current === "md") {
            htmlBase = await applyMarkdownDraft();
            markdownActiveFlag = false;
          }
          draftRef.current = htmlBase;
          setDraft(htmlBase);
          sourceKindRef.current = "html";
          sourceActiveFlag = true;
          setSourceKind("html");
        } catch (error) {
          console.error("[RichEditor] 进入 HTML 源码模式失败：", error);
        } finally {
          setConverting(false);
        }
      })();
      return;
    }
    // 退出 HTML 源码：源码写回 + editor.setHtml 同步（setHtml 原生触发 change → 工具栏刷新）
    const next = draftRef.current;
    sourceKindRef.current = "";
    sourceActiveFlag = false;
    setSourceKind("");
    commitHtml(next);
  }, [applyMarkdownDraft, commitHtml]);

  /** 进入/退出 Markdown 源码模式（扩展按钮 exec 经 markdownToggleBridge 调用） */
  const toggleMarkdownSource = useCallback((): void => {
    void (async () => {
      setConverting(true);
      try {
        if (sourceKindRef.current === "md") {
          // 退出 Markdown 源码：markdown → HTML，写回编辑器并回调宿主
          await applyMarkdownDraft();
          sourceKindRef.current = "";
          markdownActiveFlag = false;
          setSourceKind("");
          return;
        }
        // 从 HTML 源码切入：先应用 HTML 草稿（等同退出 HTML 源码），再转 markdown
        let htmlBase = lastEmitted.current;
        if (sourceKindRef.current === "html") {
          htmlBase = draftRef.current;
          sourceKindRef.current = "";
          sourceActiveFlag = false;
          setSourceKind("");
          commitHtml(htmlBase);
        }
        const markdown = await htmlToMarkdown(htmlBase);
        draftRef.current = markdown;
        setDraft(markdown);
        sourceKindRef.current = "md";
        markdownActiveFlag = true;
        setSourceKind("md");
      } catch (error) {
        console.error("[RichEditor] Markdown 源码切换失败：", error);
      } finally {
        setConverting(false);
      }
    })();
  }, [applyMarkdownDraft, commitHtml]);

  // 源码切换桥：挂载期间指向本实例，卸载撤下（防悬空引用）
  useEffect(() => {
    sourceToggleBridge = toggleSourceMode;
    markdownToggleBridge = toggleMarkdownSource;
    return () => {
      if (sourceToggleBridge === toggleSourceMode) sourceToggleBridge = null;
      if (markdownToggleBridge === toggleMarkdownSource) markdownToggleBridge = null;
      sourceActiveFlag = false;
      markdownActiveFlag = false;
    };
  }, [toggleSourceMode, toggleMarkdownSource]);

  // 外部 value 变化（弹窗打开回填）：与编辑器当前内容不同步时回填（跳过自身 onChange 回声）
  useEffect(() => {
    if (!ready || sourceKindRef.current !== "") return;
    if (value === lastEmitted.current) return;
    lastEmitted.current = value;
    const editor = editorRef.current;
    if (editor && !editor.isDestroyed) {
      try {
        editor.setHtml(value || "<p><br></p>");
      } catch (error) {
        console.error("[RichEditor] 外部内容回填失败：", error);
      }
    }
  }, [ready, value]);

  // ---------- 插入链接弹窗 ----------
  const openLinkModal = useCallback((): void => {
    const editor = editorRef.current;
    if (sourceKindRef.current !== "") return; // 源码模式下不可插入富文本节点
    setLinkModal({
      open: true,
      tab: "url",
      text: editor && !editor.isDestroyed ? editor.getSelectionText() : "",
      url: "",
      newWindow: true,
      insertMode: "card",
      cardTitle: "",
      cardUrl: "",
      error: "",
    });
  }, []);

  useEffect(() => {
    linkOpenBridge = openLinkModal;
    return () => {
      if (linkOpenBridge === openLinkModal) linkOpenBridge = null;
    };
  }, [openLinkModal]);

  /** 插入普通链接节点（与官方 insertLink 一致的三分支语义，mfzl 同款实现） */
  const insertLinkNode = useCallback((url: string, finalText: string, target: string): boolean => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return false;
    try {
      editor.restoreSelection();
      // wangeditor 节点结构与 slate Node 类型不完全重合（type/children 字面量），
      // 按参数目标类型断言传入（mfzl 同款节点数据）
      const linkNode = {
        type: "link",
        url,
        target,
        children: [{ text: finalText }],
      } as unknown as Parameters<IDomEditor["insertNode"]>[0];
      const sel = editor.selection;
      const collapsed =
        !sel ||
        (sel.anchor.path.join(",") === sel.focus.path.join(",") &&
          sel.anchor.offset === sel.focus.offset);
      if (collapsed) {
        // 光标折叠：先插入空格把光标推出可能存在的相邻 link，再插入链接并补空格移出尾部
        editor.insertText(" ");
        editor.insertNode(linkNode);
        editor.insertFragment([{ text: " " }]);
      } else {
        editor.deleteFragment();
        editor.insertNode(linkNode);
      }
      return true;
    } catch (error) {
      console.error("[RichEditor] 插入链接失败：", error);
      return false;
    }
  }, []);

  /** 插入链接卡片 void 节点（插入后补一个空段落，光标落到卡片下方继续写作，mfzl 同款） */
  const insertLinkCardNode = useCallback(async (data: LinkCardData): Promise<boolean> => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return false;
    try {
      const { SlateTransforms } = await import("@wangeditor/editor");
      editor.restoreSelection();
      SlateTransforms.insertNodes(editor, {
        type: "link-card",
        ...data,
        children: [{ text: "" }],
      } as never);
      SlateTransforms.insertNodes(editor, { type: "paragraph", children: [{ text: "" }] } as never);
      return true;
    } catch (error) {
      console.error("[RichEditor] 插入链接卡片失败：", error);
      return false;
    }
  }, []);

  const confirmLinkModal = useCallback((): void => {
    const state = linkModal;
    void (async () => {
      if (state.tab === "url") {
        let url = state.url.trim();
        if (!url) {
          setLinkModal((prev) => ({ ...prev, error: "请填写链接地址" }));
          return;
        }
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
        const target = state.newWindow ? "_blank" : "";
        const editor = editorRef.current;
        const selectionText =
          editor && !editor.isDestroyed ? (editor.getSelectionText() || "").trim() : "";
        const finalText = state.text.trim() || selectionText || url;
        if (!insertLinkNode(url, finalText, target)) {
          setLinkModal((prev) => ({ ...prev, error: "插入失败，请重试" }));
          return;
        }
        setLinkModal((prev) => ({ ...prev, open: false, error: "" }));
        return;
      }
      // 群组/频道/BOT tab
      const kind = state.tab as LinkCardKind;
      const normalized = normalizeTelegramLink(state.cardUrl);
      if (!normalized) {
        setLinkModal((prev) => ({
          ...prev,
          error: "链接地址不合法：请输入 @username、t.me/… 链接或完整 https:// 地址",
        }));
        return;
      }
      const preset = LINK_CARD_PRESETS[kind];
      if (state.insertMode === "link") {
        const finalText = state.cardTitle.trim() || normalized;
        if (!insertLinkNode(normalized, finalText, "_blank")) {
          setLinkModal((prev) => ({ ...prev, error: "插入失败，请重试" }));
          return;
        }
        setLinkModal((prev) => ({ ...prev, open: false, error: "" }));
        return;
      }
      const title = state.cardTitle.trim() || normalized.replace(/^https:\/\/t\.me\//i, "");
      const inserted = await insertLinkCardNode({
        kind,
        title,
        url: normalized,
        meta: preset.meta,
        action: preset.action,
      });
      if (!inserted) {
        setLinkModal((prev) => ({ ...prev, error: "插入失败，请重试" }));
        return;
      }
      setLinkModal((prev) => ({ ...prev, open: false, error: "" }));
    })();
  }, [insertLinkCardNode, insertLinkNode, linkModal]);

  // 编辑器生命周期：动态加载 → createToolbar/createEditor → 卸载 destroy
  useEffect(() => {
    let disposed = false;
    let created: IDomEditor | null = null;
    void (async () => {
      try {
        await ensureSourceMenusModule();
        await ensureLinkMenuModule();
        await ensureLinkCardModule();
        const wang = await import("@wangeditor/editor");
        if (disposed || !editorBoxRef.current || !toolbarBoxRef.current) return;
        const editorConfig: Partial<IEditorConfig> = {
          placeholder,
          autoFocus: false,
          scroll: true,
          MENU_CONF: {},
          onChange(current: IDomEditor) {
            if (sourceKindRef.current !== "" || disposed) return;
            const html = current.getHtml();
            lastEmitted.current = html;
            onChangeRef.current(html);
          },
        };
        created = wang.createEditor({
          selector: editorBoxRef.current,
          html: lastEmitted.current || "<p><br></p>",
          config: editorConfig as IEditorConfig,
          mode: "default",
        });
        editorRef.current = created;
        wang.createToolbar({
          editor: created,
          selector: toolbarBoxRef.current,
          mode: "default",
          config: TOOLBAR_KEYS as IToolbarConfig,
        });
        if (!disposed) setReady(true);
      } catch (error) {
        console.error("[RichEditor] 编辑器加载失败：", error);
        if (!disposed) setFailed(true);
      }
    })();
    return () => {
      disposed = true;
      const editor = editorRef.current;
      editorRef.current = null;
      setReady(false);
      if (editor && !editor.isDestroyed) {
        try {
          editor.destroy();
        } catch {
          // DOM 已随组件卸载时 destroy 可能已执行
        }
      }
    };
    // placeholder 变化不重建编辑器（弹窗内恒定）
  }, []);

  const sourceLabel =
    sourceKind === "md"
      ? "Markdown 源码 · 可直接编辑，点工具栏「Markdown 源码」按钮切回可视化生效"
      : "HTML 源码 · 可直接编辑，点工具栏「HTML 源码」按钮切回可视化生效";

  return (
    <div className="rich-editor overflow-hidden rounded-md border border-input bg-white text-left">
      <div ref={toolbarBoxRef} className="border-b border-input" />
      <div className="relative" style={{ height }}>
        {/* 可视化编辑区：源码模式下隐藏（不卸载，工具栏依赖 editor 实例常驻） */}
        <div
          ref={editorBoxRef}
          style={{ display: sourceKind === "" ? undefined : "none", height }}
          className="overflow-y-auto"
        />
        {sourceKind !== "" ? (
          <div className="absolute inset-0 flex flex-col overflow-hidden bg-[#0b1120]">
            <textarea
              value={draft}
              spellCheck={false}
              aria-label={sourceKind === "md" ? "Markdown 源码编辑" : "HTML 源码编辑"}
              className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-xs leading-relaxed text-[#c9d1d9] outline-none"
              onChange={(event) => {
                draftRef.current = event.target.value;
                setDraft(event.target.value);
              }}
            />
            <div className="flex shrink-0 items-center justify-between border-t border-gray-700/40 px-3 py-1.5 text-xs text-gray-400">
              <span>{sourceLabel}</span>
              <span>{converting ? "转换中…" : `${draft.length} 字符`}</span>
            </div>
          </div>
        ) : null}
      </div>
      {!ready && !failed ? (
        <div className="border-t border-input px-3 py-2 text-xs text-muted-foreground">富文本编辑器加载中…</div>
      ) : null}
      {failed ? (
        <div className="border-t border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600">
          富文本编辑器加载失败，请刷新页面重试
        </div>
      ) : null}

      {/* v4.0.4 插入链接弹窗：URL 链接 / 群组 / 频道 / BOT 四 tab（mfzl insertLinkPan 同款交互）。
          fixed 定位到视口且保留在组件树内（宿主 FormDialog 是 Radix Dialog，Portal 到 body
          会脱离其 focus trap 导致输入框无法聚焦）；fixed 元素不受本容器 overflow-hidden 裁剪 */}
      {linkModal.open ? (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="插入链接"
        >
          <div className="w-full max-w-md rounded-lg bg-white p-4 shadow-xl">
            <div className="mb-3 text-sm font-semibold">插入链接</div>
            <div className="mb-3 flex items-center gap-1 rounded-md bg-muted p-1">
              {LINK_TABS.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setLinkModal((prev) => ({ ...prev, tab: tab.key, error: "" }))}
                  className={`flex-1 rounded px-2 py-1.5 text-xs transition-colors ${
                    linkModal.tab === tab.key
                      ? "bg-white font-medium text-primary shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {linkModal.tab === "url" ? (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-muted-foreground">链接文本（选中文本时可留空）</span>
                  <input
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                    value={linkModal.text}
                    placeholder="显示的文字"
                    onChange={(event) => setLinkModal((prev) => ({ ...prev, text: event.target.value }))}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-muted-foreground">链接地址</span>
                  <input
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                    value={linkModal.url}
                    placeholder="https://…"
                    onChange={(event) => setLinkModal((prev) => ({ ...prev, url: event.target.value }))}
                  />
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={linkModal.newWindow}
                    onChange={(event) => setLinkModal((prev) => ({ ...prev, newWindow: event.target.checked }))}
                  />
                  新窗口打开
                </label>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">插入模式</span>
                  <div className="flex items-center gap-1 rounded-md bg-muted p-1">
                    <button
                      type="button"
                      onClick={() => setLinkModal((prev) => ({ ...prev, insertMode: "card", error: "" }))}
                      className={`rounded px-3 py-1 text-xs ${
                        linkModal.insertMode === "card"
                          ? "bg-white font-medium text-primary shadow-sm"
                          : "text-muted-foreground"
                      }`}
                    >
                      卡片样式
                    </button>
                    <button
                      type="button"
                      onClick={() => setLinkModal((prev) => ({ ...prev, insertMode: "link", error: "" }))}
                      className={`rounded px-3 py-1 text-xs ${
                        linkModal.insertMode === "link"
                          ? "bg-white font-medium text-primary shadow-sm"
                          : "text-muted-foreground"
                      }`}
                    >
                      简单链接
                    </button>
                  </div>
                </div>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    {linkModal.tab === "group" ? "群组" : linkModal.tab === "channel" ? "频道" : "BOT"} 链接地址
                  </span>
                  <input
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                    value={linkModal.cardUrl}
                    placeholder={LINK_CARD_PRESETS[linkModal.tab as LinkCardKind].placeholder}
                    onChange={(event) => setLinkModal((prev) => ({ ...prev, cardUrl: event.target.value }))}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    显示标题（{linkModal.insertMode === "card" ? "卡片标题" : "链接文本"}，可留空）
                  </span>
                  <input
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                    value={linkModal.cardTitle}
                    placeholder={linkModal.insertMode === "card" ? "例如：我们的官方交流群" : "默认显示链接地址"}
                    onChange={(event) => setLinkModal((prev) => ({ ...prev, cardTitle: event.target.value }))}
                  />
                </label>
                {linkModal.insertMode === "card" ? (
                  <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                    卡片样式在内容中显示为 {LINK_CARD_PRESETS[linkModal.tab as LinkCardKind].icon} 图标卡片
                    （标题 + 说明 + {LINK_CARD_PRESETS[linkModal.tab as LinkCardKind].action}按钮）；
                    发布到 Telegram 时为「标题 / 说明 / {LINK_CARD_PRESETS[linkModal.tab as LinkCardKind].action}」蓝色链接。
                  </p>
                ) : null}
              </div>
            )}

            {linkModal.error ? <p className="mt-3 text-xs text-red-600">{linkModal.error}</p> : null}

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="h-9 rounded-md border border-input px-4 text-sm hover:bg-accent"
                onClick={() => setLinkModal((prev) => ({ ...prev, open: false, error: "" }))}
              >
                取消
              </button>
              <button
                type="button"
                className="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                onClick={confirmLinkModal}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
