/**
 * 富文本 HTML → Telegram HTML 转换（v4.0.2 广告配置内容管道）。
 *
 * wangeditor5 产出的是通用 HTML（h1-h5/strong/em/u/s/code/pre/blockquote/ul/ol/
 * table/a/img/span 颜色等），Telegram Bot API 的 HTML 模式只支持有限标签：
 * b/strong、i/em、u/ins、s/strike/del、code、pre、a、blockquote、tg-spoiler。
 * 本模块把广告编辑器 HTML 规范化为 Telegram 可发送的 HTML 子集：
 *   h1-h5 → <b>；颜色/背景 span → 剥壳保文本；ul li → • 行；ol li → 序号行；
 *   table → 每行「单元格 | 单元格」文本行；img → 图片地址链接行；hr → 分隔线行；
 *   pre 代码块内文本原样保留换行/缩进（与 Telegram <pre> 渲染一致）；
 *   文本实体（&lt;/&gt;/&nbsp;/&amp; 等）先解码再按需转义，避免二次转义乱码；
 *   v4.0.4 链接卡片（div[data-w-e-type=link-card]，编辑器「插入链接」弹窗
 *   群组/频道/BOT tab 插入）→ 「类型 emoji + 加粗标题 / meta / action 蓝色链接」
 *   三行，卡片内部标记跳过（标题与链接发布后在 Telegram 可见可点击）。
 * maxTextLength 按可见文本长度截断（Telegram 限制按解析后的文本字符计：
 * 纯文字消息 4096 / 媒体说明 1024），超限时追加省略号并补齐闭合标签。
 * 同时提供纯文本抽取（列表页摘要/长度校验）。
 */

/** HTML 文本实体转义 */
function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** wangeditor/手写 HTML 常用命名实体（数字实体由 decodeHtmlEntities 按码点解码） */
const NAMED_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  apos: "'",
  nbsp: "\u00a0",
  reg: "®",
  copy: "©",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  "#x2f": "/",
};

/**
 * 文本 token 实体解码：wangeditor 序列化会产出 &lt;/&gt;/&nbsp;/&reg; 等，
 * 手写 HTML 源码也可能包含实体；不解码会在输出时被二次转义成可见乱码
 * （如 &amp;lt;）。&amp; 最后解码，避免 &amp;lt; 被二次解码成 <。
 * 未知实体保持原样（输出转义后按字面显示，与浏览器行为一致）。
 */
function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#[Xx][0-9A-Fa-f]+);/g, (raw) => {
      const name = raw.slice(1, -1);
      if (name === "amp") return raw;
      const named = NAMED_ENTITIES[name.toLowerCase()];
      if (named !== undefined) return named;
      const decimal = /^#(\d+)$/.exec(name);
      if (decimal) {
        const code = Number(decimal[1]);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
      }
      const hex = /^#[Xx]([0-9A-Fa-f]+)$/.exec(name);
      if (hex) {
        const code = parseInt(hex[1], 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
      }
      return raw;
    })
    .replace(/&amp;/g, "&");
}

/** 属性值引号转义（href 序列化用） */
function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** 属性值实体还原（读取 href 时） */
function unescapeAttr(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

interface Token {
  kind: "text" | "tag";
  data: string;
  closing: boolean;
  selfClosing: boolean;
}

/** 轻量 tokenizer：把 HTML 切成文本/标签两类 token（wangeditor 产出为良构 HTML） */
function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  const length = html.length;
  while (index < length) {
    const open = html.indexOf("<", index);
    if (open === -1) {
      tokens.push({ kind: "text", data: html.slice(index), closing: false, selfClosing: false });
      break;
    }
    if (open > index) {
      tokens.push({ kind: "text", data: html.slice(index, open), closing: false, selfClosing: false });
    }
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open);
      index = close === -1 ? length : close + 3;
      continue;
    }
    const close = html.indexOf(">", open);
    if (close === -1) {
      tokens.push({ kind: "text", data: html.slice(open), closing: false, selfClosing: false });
      break;
    }
    let raw = html.slice(open + 1, close).trim();
    let closing = false;
    if (raw.startsWith("/")) {
      closing = true;
      raw = raw.slice(1).trim();
    }
    const selfClosing = raw.endsWith("/");
    if (selfClosing) raw = raw.slice(0, -1).trim();
    tokens.push({ kind: "tag", data: raw, closing, selfClosing });
    index = close + 1;
  }
  return tokens;
}

function tagName(raw: string): string {
  const match = raw.match(/^([A-Za-z][A-Za-z0-9:-]*)/);
  return match ? match[1].toLowerCase() : "";
}

function attrOf(raw: string, name: string): string | null {
  const pattern = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = raw.match(pattern);
  if (!match) return null;
  return unescapeAttr(match[2] ?? match[3] ?? match[4] ?? "");
}

const BLOCK_TAGS = new Set([
  "p", "div", "section", "article", "h1", "h2", "h3", "h4", "h5", "blockquote",
  "pre", "ul", "ol", "li", "table", "tr", "td", "th", "hr", "br", "figure", "figcaption",
]);

/** wangeditor 标签 → Telegram 标签映射（未映射标签剥壳保文本） */
const TELEGRAM_TAG: Record<string, string> = {
  b: "b",
  strong: "b",
  i: "i",
  em: "i",
  u: "u",
  ins: "u",
  s: "s",
  strike: "s",
  del: "s",
  h1: "b",
  h2: "b",
  h3: "b",
  h4: "b",
  h5: "b",
  code: "code",
  pre: "pre",
  blockquote: "blockquote",
  a: "a",
};

/**
 * 映射到 Telegram 后仍需独立成行的块级源标签：标题（h1-h5 → <b>）、
 * 引用与代码块 —— open/close 均补换行，保证与相邻段落分行显示。
 */
function isMappedBlockTag(name: string): boolean {
  return name === "blockquote" || name === "pre" || /^h[1-5]$/.test(name);
}

/**
 * v4.0.4 链接卡片（富文本编辑器「插入链接」弹窗 群组/频道/BOT tab 插入的
 * div[data-w-e-type=link-card]）在 Telegram 消息中的降级形态：
 * 第一行「类型 emoji + 加粗标题」、第二行 meta 说明、第三行蓝色 action 链接
 * （如 加入群组/加入频道/打开机器人），与发布/预览同一条管道。
 */
const LINK_CARD_EMOJI: Record<string, string> = {
  group: "👥",
  channel: "📢",
  bot: "🤖",
};

class TelegramHtmlBuilder {
  private parts: string[] = [];
  /** 打开的 Telegram 标签栈（输出需要闭合） */
  private stack: string[] = [];
  /** 列表上下文栈：ul/ol 嵌套计数 */
  private listStack: { ordered: boolean; index: number }[] = [];
  /** 表格行缓存：tr 内 td/th 文本拼行 */
  private tableCellBuffer: string[] | null = null;
  private lastWasBreak = true;
  /** 可见文本长度（近似 Telegram 解析后文本字符数；含未转义前的字符计数） */
  private textLength = 0;
  private truncated = false;
  /** v4.0.4 链接卡片内部嵌套 div 深度：卡片整体已单独渲染，内部标记全部跳过 */
  private skipDivDepth: number | null = null;

  constructor(private readonly maxTextLength: number | null) {}

  private append(value: string, visibleLength = 0): void {
    if (this.truncated) return;
    if (this.maxTextLength !== null && this.textLength + visibleLength > this.maxTextLength) {
      this.parts.push("…");
      this.truncated = true;
      return;
    }
    this.parts.push(value);
    this.textLength += visibleLength;
    if (value.trim().length > 0) this.lastWasBreak = false;
  }

  private lineBreak(): void {
    if (this.truncated) return;
    const tail = this.parts[this.parts.length - 1] ?? "";
    if (!this.lastWasBreak && !tail.endsWith("\n")) {
      this.parts.push("\n");
      this.lastWasBreak = true;
    }
  }

  /** 是否处于块级代码上下文（<pre> 内文本须原样保留换行与缩进） */
  private inCodeBlock(): boolean {
    return this.stack.includes("pre");
  }

  /** 文本 token */
  text(data: string): void {
    if (this.truncated) return;
    if (this.skipDivDepth !== null) return;
    const decoded = decodeHtmlEntities(data);
    if (this.inCodeBlock()) {
      // 代码块内容原样保留换行/缩进（Telegram <pre> 按原样渲染多行代码）；
      // \r\n 由 wangeditor 源码回写产生，统一规范为 \n（CR 字符在 Telegram 显示异常）
      const raw = decoded.replace(/\r\n?/g, "\n");
      if (raw.length === 0) return;
      this.append(escapeText(raw), raw.length);
      return;
    }
    const value = decoded.replace(/\s+/g, " ");
    if (!value.trim() && value !== " ") return;
    this.append(escapeText(value), value.length);
  }

  /** v4.0.4 链接卡片 → 标题/meta/蓝色 action 链接三行（卡片内部标记由 skipDivDepth 跳过） */
  private renderLinkCard(raw: string): void {
    const kind = attrOf(raw, "data-kind") ?? "";
    const title = decodeHtmlEntities(attrOf(raw, "data-title") ?? "").replace(/\s+/g, " ").trim();
    const url = attrOf(raw, "data-url") ?? "";
    const meta = decodeHtmlEntities(attrOf(raw, "data-meta") ?? "").replace(/\s+/g, " ").trim();
    const action = decodeHtmlEntities(attrOf(raw, "data-action") ?? "").trim();
    const emoji = LINK_CARD_EMOJI[kind] ?? "🔗";
    this.lineBreak();
    if (title) {
      this.append(`${emoji} <b>${escapeText(title)}</b>`, emoji.length + 1 + title.length);
    }
    if (meta) {
      this.lineBreak();
      this.append(escapeText(meta), meta.length);
    }
    if (url && /^(https?:\/\/|tg:\/\/)/i.test(url)) {
      this.lineBreak();
      const label = action || title || url;
      this.append(`<a href="${escapeAttr(url)}">${escapeText(label)}</a>`, label.length);
    } else if (action) {
      this.lineBreak();
      this.append(escapeText(action), action.length);
    }
    this.lineBreak();
  }

  /** 开始标签 */
  open(raw: string, name: string): void {
    if (this.truncated) return;
    // v4.0.4 链接卡片内部标记跳过（内部 div 嵌套计数，遇到配对闭合后恢复）
    if (this.skipDivDepth !== null) {
      if (name === "div") this.skipDivDepth += 1;
      return;
    }
    if (name === "div" && attrOf(raw, "data-w-e-type") === "link-card") {
      this.renderLinkCard(raw);
      this.skipDivDepth = 1;
      return;
    }
    if (name === "ul" || name === "ol") {
      this.lineBreak();
      this.listStack.push({ ordered: name === "ol", index: 0 });
      return;
    }
    if (name === "li") {
      const context = this.listStack[this.listStack.length - 1];
      this.lineBreak();
      if (context) {
        context.index += 1;
        const prefix = context.ordered ? `${context.index}. ` : "• ";
        this.append(escapeText(prefix), prefix.length);
      }
      return;
    }
    if (name === "table" || name === "thead" || name === "tbody") {
      this.lineBreak();
      return;
    }
    if (name === "tr") {
      this.tableCellBuffer = [];
      return;
    }
    if (name === "td" || name === "th") {
      if (this.tableCellBuffer && this.tableCellBuffer.length > 0) this.tableCellBuffer.push(" | ");
      return;
    }
    if (name === "hr") {
      this.lineBreak();
      this.append("———————————");
      this.lineBreak();
      return;
    }
    if (name === "br") {
      this.lineBreak();
      return;
    }
    if (name === "img") {
      const src = attrOf(raw, "src") ?? "";
      const alt = attrOf(raw, "alt") ?? "";
      if (src) {
        this.lineBreak();
        this.append(`<a href="${escapeAttr(src)}">🖼 ${escapeText(alt || src)}</a>`);
        this.lineBreak();
      }
      return;
    }
    if (name === "a") {
      const href = attrOf(raw, "href") ?? "";
      if (/^(https?:\/\/|tg:\/\/)/i.test(href)) {
        this.stack.push("a");
        if (name === "a") this.append(`<a href="${escapeAttr(href)}">`);
        return;
      }
      return;
    }
    const mapped = TELEGRAM_TAG[name];
    if (mapped) {
      if (isMappedBlockTag(name)) this.lineBreak();
      this.stack.push(mapped);
      this.append(`<${mapped}>`);
      return;
    }
    if (BLOCK_TAGS.has(name)) this.lineBreak();
    // span（颜色/背景）等未映射标签 → 剥壳保内容
  }

  /** 结束标签 */
  close(name: string): void {
    if (this.truncated) return;
    // v4.0.4 链接卡片内部标记跳过：配对闭合到卡片 div 时恢复解析
    if (this.skipDivDepth !== null) {
      if (name === "div") {
        this.skipDivDepth -= 1;
        if (this.skipDivDepth <= 0) this.skipDivDepth = null;
      }
      return;
    }
    if (name === "ul" || name === "ol") {
      this.listStack.pop();
      this.lineBreak();
      return;
    }
    if (name === "li") {
      this.lineBreak();
      return;
    }
    if (name === "table" || name === "thead" || name === "tbody") {
      this.lineBreak();
      return;
    }
    if (name === "tr") {
      const cells = this.tableCellBuffer;
      this.tableCellBuffer = null;
      if (cells && cells.length > 0) {
        this.append(escapeText(cells.join("").replace(/^\s*\|\s*/, "")), cells.join("").length);
        this.lineBreak();
      }
      return;
    }
    if (name === "td" || name === "th") return;
    const mapped = TELEGRAM_TAG[name];
    if (mapped) {
      const openIndex = this.stack.lastIndexOf(mapped);
      if (openIndex >= 0) {
        // 乱序容错：闭到该层（丢弃内部未配对标签）
        while (this.stack.length > openIndex) {
          this.append(`</${this.stack.pop()}>`);
        }
        if (isMappedBlockTag(name)) this.lineBreak();
      }
      return;
    }
    if (BLOCK_TAGS.has(name)) this.lineBreak();
  }

  finish(): string {
    if (!this.truncated) {
      while (this.stack.length > 0) this.append(`</${this.stack.pop()}>`);
    } else {
      // 截断路径：只闭合仍打开的标签，保证输出可解析
      for (const tag of [...this.stack].reverse()) {
        this.parts.push(`</${tag}>`);
      }
      this.stack = [];
    }
    // 不做 \n{3,} 压缩：段落侧 lineBreak 受 lastWasBreak 守卫不可能产出连续
    // 3+ 换行，该规约只会误伤代码块内被原样保留的连续空行
    return this.parts.join("").trim();
  }
}

/**
 * wangeditor HTML → Telegram HTML。
 * maxTextLength：按可见文本长度截断（null = 不限制）；解析失败时安全降级为转义纯文本。
 */
export function richHtmlToTelegramHtml(html: string, maxTextLength: number | null = null): string {
  const source = String(html ?? "");
  if (!source.trim()) return "";
  try {
    const builder = new TelegramHtmlBuilder(maxTextLength);
    for (const token of tokenize(source)) {
      if (token.kind !== "tag") {
        builder.text(token.data);
        continue;
      }
      const name = tagName(token.data);
      if (!name) continue;
      if (token.closing || token.selfClosing) builder.close(name);
      else builder.open(token.data, name);
    }
    return builder.finish();
  } catch (error) {
    console.error("[rich-html] Telegram HTML 转换失败，降级为纯文本：", error);
    return escapeText(richHtmlToPlainText(source)).slice(0, maxTextLength ?? 4000);
  }
}

/** wangeditor HTML → 纯文本（列表摘要 / 长度统计；剥除全部标签还原实体） */
export function richHtmlToPlainText(html: string): string {
  const source = String(html ?? "");
  if (!source.trim()) return "";
  const builder = new TelegramHtmlBuilder(null);
  for (const token of tokenize(source)) {
    if (token.kind !== "tag") {
      builder.text(token.data);
      continue;
    }
    const name = tagName(token.data);
    if (!name) continue;
    if (token.closing || token.selfClosing) builder.close(name);
    else builder.open(token.data, name);
  }
  return builder
    .finish()
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .trim();
}
