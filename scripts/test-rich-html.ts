/**
 * rich-html.ts 转换管道验证（图1 富文本公告 / 图2 置顶代码块两种样式）
 * 用例覆盖：代码块多行保真、文本实体解码、段落空白折叠、双转义防护、截断闭合、
 * v4.0.4 链接卡片三行降级与内嵌按钮语法解析。
 */
import {
  richHtmlToTelegramHtml,
  richHtmlToPlainText,
} from "../src/services/rich-html";
import {
  parseAdButtonsText,
  adButtonsToText,
  buildAdCampaignInput,
} from "../src/services/ad-campaigns";

let failures = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} · ${name}`);
  if (!ok) {
    console.log("  expected:", JSON.stringify(expected));
    console.log("  actual  :", JSON.stringify(actual));
  }
}

// —— 图1 样式：富文本公告（标题/加粗/链接/引用/多段落）——
const fig1 = [
  "<h1>为成员提供稳定的模型接口服务</h1>",
  "<p>上线时间、模型列表及注册方法将在 <b>1A2X.com 论坛</b> 独家发布。</p>",
  "<p>特别鸣谢赞助商 <a href=\"https://alphavps.com\">AlphaVPS</a> 提供服务器基础设施赞助；欢迎新赞助商 <b>波姆 AI</b>（<a href=\"https://dash.bomu.io/register?aff=2MXKCYC4WK2P\">注册链接</a>）。</p>",
  "<p><em>—— DNSHE 运营团队</em></p>",
].join("");
const fig1Html = richHtmlToTelegramHtml(fig1);
console.log("图1 输出：\n" + fig1Html + "\n");
check("图1: 标题转 <b>", fig1Html.startsWith("<b>为成员提供稳定的模型接口服务</b>"), true);
check("图1: 链接保留 href", fig1Html.includes('<a href="https://dash.bomu.io/register?aff=2MXKCYC4WK2P">注册链接</a>'), true);
check("图1: 段落间单换行", fig1Html.includes("独家发布。\n特别鸣谢"), true);
check("图1: 无残留 <p>/<h1>", fig1Html.includes("<p>") || fig1Html.includes("<h1>"), false);

// —— 图2 样式：置顶消息（说明文字 + JSON 代码块，wangeditor 真实输出形态）——
const fig2 =
  "<p>因收到 deSEC 通知，节点域名已更换，有需要的开发者可以自行更新配置至新地址！</p>" +
  '<pre><code class="language-json">{\n  "ip": "162.19.227.28",\n  "port": 2053,\n  "tls_port": 8443,\n  "location": "德国法兰克福",\n  "iata": "FRA",\n  "region": "欧洲"\n}</code></pre>' +
  "<p>配置方法：<b>替换旧地址后重启服务</b>即可。</p>";
const fig2Html = richHtmlToTelegramHtml(fig2);
console.log("图2 输出：\n" + fig2Html + "\n");
check(
  "图2: 代码块多行原样保留",
  fig2Html.includes(
    "<pre><code>{\n  \"ip\": \"162.19.227.28\",\n  \"port\": 2053,\n  \"tls_port\": 8443,\n  \"location\": \"德国法兰克福\",\n  \"iata\": \"FRA\",\n  \"region\": \"欧洲\"\n}</code></pre>",
  ),
  true,
);
check("图2: 前后段落与代码块分隔", fig2Html.includes("新地址！\n<pre>"), true);

// —— 标题块级映射（h1-h5 → <b>，且独立成行）——
const headingHtml = richHtmlToTelegramHtml("<h2>频道公告</h2><p>正文内容</p>");
check("标题: h2 转 <b> 且独立成行", headingHtml, "<b>频道公告</b>\n正文内容");

// —— 代码块连续空行不被压缩（v4.0.2 的 \\n{3,} 规约移除验证）——
const blankLineHtml = richHtmlToTelegramHtml("<pre><code>a\n\n\n\nb</code></pre>");
check("代码块: 连续空行保留", blankLineHtml, "<pre><code>a\n\n\n\nb</code></pre>");

// —— CRLF 规范（wangeditor 源码回写产生的 \r\n）——
const crlfHtml = richHtmlToTelegramHtml("<pre><code>{\r\n  \"ip\": \"1.2.3.4\"\r\n}</code></pre>");
check("代码块: CRLF 规范为 LF", crlfHtml, "<pre><code>{\n  \"ip\": \"1.2.3.4\"\n}</code></pre>");

// —— 实体解码（wangeditor 序列化产物 + 手写源码）——
check("实体: &lt; 解码为 <", richHtmlToTelegramHtml("<p>a &lt; b</p>"), "a &lt; b");
check("实体: &gt; 解码为 >", richHtmlToTelegramHtml("<p>a &gt; b</p>"), "a &gt; b");
check("实体: &amp; 解码为 &", richHtmlToTelegramHtml("<p>a &amp; b</p>"), "a &amp; b");
check("实体: &reg; 解码为 ®", richHtmlToTelegramHtml("<p>X&reg;</p>"), "X®");
check("实体: &nbsp; 双空格不产生乱码", richHtmlToTelegramHtml("<p>a &nbsp;b</p>"), "a b");
check("实体: &amp;lt; 防二次解码", richHtmlToTelegramHtml("<p>&amp;lt;</p>"), "&amp;lt;");
check("实体: 未知实体字面显示", richHtmlToTelegramHtml("<p>&foobar;</p>"), "&amp;foobar;");
check("实体: 数字实体 &#60;", richHtmlToTelegramHtml("<p>a&#60;b</p>"), "a&lt;b");
check("实体: 十六进制实体 &#x3D;", richHtmlToTelegramHtml("<p>1&#x3D;1</p>"), "1=1");
check("实体: 代码块内 &lt; 保留语义", richHtmlToTelegramHtml("<pre><code>a &lt; b &amp;&amp; c &gt; d</code></pre>"), "<pre><code>a &lt; b &amp;&amp; c &gt; d</code></pre>");

// —— 段落空白仍折叠（回归）——
check("段落: 换行折叠为空格", richHtmlToTelegramHtml("<p>你好\n世界</p>"), "你好 世界");
check("段落: 多空格折叠", richHtmlToTelegramHtml("<p>a    b</p>"), "a b");

// —— 截断与闭合（回归）——
const truncated = richHtmlToTelegramHtml("<p>0123456789</p><pre><code>abcdefghij</code></pre>", 15);
check("截断: 按可见文本计数并闭合标签", truncated.endsWith("…</code></pre>"), true);
check("截断: 长度受控", richHtmlToPlainText("<p>0123456789</p>").length, 10);

// —— 纯文本抽取（长度校验 / 列表摘要）——
check("纯文本: 代码块换行保留计入长度", richHtmlToPlainText("<pre><code>a\nb</code></pre>"), "a\nb");
check("纯文本: 实体还原", richHtmlToPlainText("<p>a &lt; b</p>"), "a < b");

// —— 超长内容不截断路径（4096 预算，与发布管道一致）——
const longCode = "<pre><code>" + "x\n".repeat(3000) + "</code></pre>";
const longHtml = richHtmlToTelegramHtml(longCode, 4096);
check("长内容: 截断输出仍可解析（闭合完整）", longHtml.endsWith("…</code></pre>"), true);

// —— v4.0.4 链接卡片（link-card → Telegram 三行降级，编辑器序列化真实形态）——
const groupCard =
  '<div class="link-card link-card-group" data-w-e-type="link-card" data-kind="group" data-title="福利搜中文搜索" data-url="https://t.me/fulisouchina" data-meta="Telegram 群组" data-action="加入群组"><a class="link-card-inner" href="https://t.me/fulisouchina" target="_blank" rel="nofollow noopener noreferrer"><span class="lc-icon">👥</span><span class="lc-body"><span class="lc-title">福利搜中文搜索</span><span class="lc-meta">Telegram 群组</span></span><span class="lc-btn">加入群组</span></a></div>';
const cardHtml = richHtmlToTelegramHtml(groupCard);
console.log("卡片输出：\n" + cardHtml + "\n");
check(
  "卡片: 群组三行降级 + 内部标记全部跳过",
  cardHtml,
  '👥 <b>福利搜中文搜索</b>\nTelegram 群组\n<a href="https://t.me/fulisouchina">加入群组</a>',
);
check(
  "卡片: 与前后段落分行",
  richHtmlToTelegramHtml("<p>前</p>" + groupCard + "<p>后</p>"),
  '前\n👥 <b>福利搜中文搜索</b>\nTelegram 群组\n<a href="https://t.me/fulisouchina">加入群组</a>\n后',
);
const botCard =
  '<div class="link-card link-card-bot" data-w-e-type="link-card" data-kind="bot" data-title="" data-url="https://t.me/TG78_bot" data-meta="Telegram 机器人" data-action="打开机器人"><a class="link-card-inner" href="https://t.me/TG78_bot"><span class="lc-icon">🤖</span></a></div>';
check(
  "卡片: 空标题时 meta + action 链接仍输出",
  richHtmlToTelegramHtml(botCard),
  'Telegram 机器人\n<a href="https://t.me/TG78_bot">打开机器人</a>',
);
check(
  "卡片: 纯文本抽取（列表摘要）",
  richHtmlToPlainText(groupCard),
  "👥 福利搜中文搜索\nTelegram 群组\n加入群组",
);
const truncatedCard = richHtmlToTelegramHtml(groupCard, 12);
check("卡片: 计入可见长度预算（12 字截断）", truncatedCard.endsWith("…") || truncatedCard.includes("…"), true);
check("卡片: 标题含实体时正确转义", richHtmlToTelegramHtml('<div data-w-e-type="link-card" data-kind="channel" data-title="A&amp;B 频道" data-url="https://t.me/ab" data-meta="" data-action=""></div>'), "📢 <b>A&amp;B 频道</b>\n<a href=\"https://t.me/ab\">A&amp;B 频道</a>");

// —— v4.0.4 内嵌按钮语法解析（parseAdButtonsText / buildAdCampaignInput）——
const buttonsParsed = parseAdButtonsText("VIEW BOT | https://t.me/TG78_bot\n加入游戏 | https://example.com/game ;; 为Ta助力 | https://example.com/vote");
check("按钮: 两行三按钮解析", buttonsParsed.error, null);
check("按钮: 行数", buttonsParsed.rows.length, 2);
check("按钮: 第二行两个按钮", buttonsParsed.rows[1].length, 2);
check("按钮: 第二行按钮文字", buttonsParsed.rows[1][1].text, "为Ta助力");
check("按钮: 语法文本回填 round-trip", adButtonsToText(buttonsParsed.rows).includes(" ;; "), true);
check("按钮: @username 归一 t.me", parseAdButtonsText("打开 | @TG78_bot").rows[0][0].url, "https://t.me/TG78_bot");
check("按钮: 裸域名补 https", parseAdButtonsText("打开 | example.com").rows[0][0].url, "https://example.com");
check("按钮: tg:// 原样保留", parseAdButtonsText("分享 | tg://msg_url?url=x").rows[0][0].url, "tg://msg_url?url=x");
check("按钮: 缺少分隔符报错", parseAdButtonsText("只有文字没有链接").error !== null, true);
check("按钮: 超过每行上限报错", parseAdButtonsText("a|https://a ;; b|https://b ;; c|https://c ;; d|https://d ;; e|https://e").error !== null, true);
check("按钮: 空文本 = 无按钮", parseAdButtonsText("  \n ").rows.length, 0);
const albumRejected = buildAdCampaignInput({
  title: "t", contentType: "media", contentHtml: "<p>x</p>", mediaJson: JSON.stringify([
    { type: "photo", key: "ad-media/a.jpg", name: "a.jpg", size: 1 },
    { type: "photo", key: "ad-media/b.jpg", name: "b.jpg", size: 1 },
  ]), pin: false, buttonsText: "VIEW BOT | https://t.me/x",
  scheduleMode: "manual", scheduledAtRaw: "", intervalMinutesRaw: "", enabled: true,
  startAtRaw: "", endAtRaw: "", priceRaw: "", allianceEnabled: false, allianceIdRaw: "",
});
check("按钮: 相册 + 按钮互斥拦截", albumRejected.error !== null, true);
const singleMediaOk = buildAdCampaignInput({
  title: "t", contentType: "media", contentHtml: "<p>x</p>", mediaJson: JSON.stringify([
    { type: "photo", key: "ad-media/a.jpg", name: "a.jpg", size: 1 },
  ]), pin: true, buttonsText: "VIEW BOT | https://t.me/x",
  scheduleMode: "manual", scheduledAtRaw: "", intervalMinutesRaw: "", enabled: true,
  startAtRaw: "", endAtRaw: "", priceRaw: "", allianceEnabled: false, allianceIdRaw: "",
});
check("按钮: 单件媒体 + 按钮放行", singleMediaOk.error, null);
check("按钮: 单件媒体保存按钮行列", singleMediaOk.input?.buttons[0][0].text, "VIEW BOT");

console.log(failures === 0 ? "\n全部通过" : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
