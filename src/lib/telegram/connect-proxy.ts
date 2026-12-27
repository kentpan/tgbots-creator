/**
 * 标准 HTTP CONNECT 正向代理 fetch 实现（仅 Node 部署形态）。
 *
 * 背景：上一版用 undici ProxyAgent 实现 CONNECT 隧道，但 undici 模块图
 * （lib/web/fetch/request.js → dispatcher-weakref.js）在模块求值时引用全局
 * WeakRef —— Cloudflare workerd 没有该全局对象，导致所有模块图包含本层的
 * 路由（settings 页/机器人 webhook 等）加载即 500（2026-12-27 线上事故）。
 * 且 undici ProxyAgent 依赖 net/tls socket，workerd 本就无法使用。
 *
 * 本模块改用 Node 内置模块（node:http/node:https/node:tls）手写 CONNECT
 * 隧道：零第三方依赖；必须由调用方动态 import（惰性 chunk），保证 workerd
 * 产物永不求值；每次请求新建隧道+TLS 会话，用完即毁（Bot API 调用频率低，
 * 无需连接池）。
 *
 * 鉴权只发给代理本身（Proxy-Authorization），绝不透传给 Telegram 上游。
 * 超时/中止由调用方传入的 init.signal（分级超时 + 调用方 signal 合并）统一控制。
 */
import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import tls from "node:tls";

export interface ConnectProxyFetchArgs {
  /** 标准正向代理根地址（http/https，不含 userinfo） */
  proxyUrl: string;
  /** Proxy-Authorization 头值（如 "Basic xxx"/"Bearer xxx"）；null = 不鉴权 */
  proxyAuthHeaderValue: string | null;
  /** 上游完整 URL（https://api.telegram.org/bot.../...） */
  targetUrl: string;
  /** fetch init（method/headers/body/signal；signal 必传，否则请求不可中止） */
  init?: RequestInit;
}

/** workerd(Cloudflare) 无 WeakRef —— 与 undici 崩溃点一致，以此区分运行时 */
function assertNodeRuntime(): void {
  if (typeof WeakRef === "undefined") {
    throw new Error("标准 CONNECT 正向代理仅支持 Node 部署形态; Cloudflare 运行时请改用带路径的 URL 前缀转发代理");
  }
}

interface ParsedTarget {
  host: string;
  port: number;
  servername: string;
  requestPath: string;
  isTls: boolean;
}

function parseTarget(targetUrl: string): ParsedTarget {
  const url = new URL(targetUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`CONNECT 代理目标协议不支持: ${url.protocol}`);
  }
  const isTls = url.protocol === "https:";
  return {
    host: url.hostname,
    port: Number(url.port) || (isTls ? 443 : 80),
    servername: url.hostname,
    requestPath: `${url.pathname}${url.search}`,
    isTls,
  };
}

/** 建立 CONNECT 隧道；成功后返回与代理之间的裸 socket（代理为 https 时已是代理侧 TLS 会话） */
function establishTunnel(
  proxy: URL,
  target: ParsedTarget,
  proxyAuthHeaderValue: string | null,
  signal: AbortSignal | null,
): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const proxyIsTls = proxy.protocol === "https:";
    const proxyPort = Number(proxy.port) || (proxyIsTls ? 443 : 80);
    const req = (proxyIsTls ? https : http).request({
      host: proxy.hostname,
      port: proxyPort,
      method: "CONNECT",
      path: `${target.host}:${target.port}`,
      headers: proxyAuthHeaderValue ? { "proxy-authorization": proxyAuthHeaderValue } : {},
      ...(proxyIsTls ? { servername: proxy.hostname } : {}),
    });
    const abort = (): void => {
      req.destroy();
      reject(signal?.reason ?? new Error("CONNECT 隧道建立被中止"));
    };
    if (signal) {
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
    }
    req.once("connect", (res, socket) => {
      if (signal) signal.removeEventListener("abort", abort);
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`代理拒绝 CONNECT 隧道（HTTP ${res.statusCode}）`));
        return;
      }
      socket.setTimeout(0); // 交由调用方 signal 控制整体超时，.socket 默认超时不生效
      resolve(socket);
    });
    req.once("error", (error) => {
      if (signal) signal.removeEventListener("abort", abort);
      reject(error);
    });
    req.end();
  });
}

/** HTTP/1.1 报文解析状态 */
interface RawHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/**
 * 在隧道 socket 上发送 HTTP/1.1 请求并完整读取响应。
 * 目标为 https 时先在隧道上发起 TLS 握手（默认校验目标证书）。
 */
function sendRequestOverSocket(
  socket: Socket,
  target: ParsedTarget,
  init: RequestInit | undefined,
  bodyBuffer: Buffer | null,
  signal: AbortSignal | null,
): Promise<RawHttpResponse> {
  return new Promise<RawHttpResponse>((resolve, reject) => {
    let conn: Socket;
    if (target.isTls) {
      conn = tls.connect({ socket, servername: target.servername });
      conn.once("error", tlsError => reject(tlsError));
    } else {
      conn = socket;
    }

    const headers = new Headers(init?.headers ?? undefined);
    const headerLines: string[] = [
      `${init?.method ?? "GET"} ${target.requestPath} HTTP/1.1`,
      `Host: ${target.host}${target.isTls && target.port !== 443 ? `:${target.port}` : ""}`,
      "Connection: close",
      "Accept-Encoding: identity",
    ];
    headers.forEach((value, key) => {
      if (key.toLowerCase() === "host" || key.toLowerCase() === "connection") return;
      headerLines.push(`${key}: ${value}`);
    });
    if (bodyBuffer) headerLines.push(`Content-Length: ${bodyBuffer.length}`);
    headerLines.push("", "");

    const chunks: Buffer[] = [];
    let buffer = Buffer.alloc(0);
    let headerEnd = -1;
    let contentLength = -1;
    let chunked = false;
    let finished = false;

    const cleanup = (): void => {
      conn.removeListener("data", onData);
      conn.removeListener("error", onError);
      conn.removeListener("close", onClose);
      if (signal) signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      conn.destroy();
      reject(signal?.reason ?? new Error("CONNECT 代理请求被中止"));
    };
    const onError = (error: Error): void => {
      if (finished) return;
      cleanup();
      reject(error);
    };
    const finalize = (result: RawHttpResponse): void => {
      if (finished) return;
      finished = true;
      cleanup();
      conn.destroy();
      resolve(result);
    };
    const onClose = (): void => {
      if (finished) return;
      // Connection: close 且无 content-length/chunked 时，断开即响应结束
      if (headerEnd >= 0 && contentLength < 0 && !chunked) {
        finalize({ status, headers: responseHeaders, body: Buffer.concat(chunks) });
        return;
      }
      onError(new Error("代理隧道连接异常断开"));
    };

    let status = 0;
    let responseHeaders: Record<string, string> = {};

    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      if (headerEnd < 0) {
        const idx = buffer.indexOf("\r\n\r\n");
        if (idx < 0) return;
        const headerBlock = buffer.subarray(0, idx).toString("utf8");
        headerEnd = idx + 4;
        const lines = headerBlock.split("\r\n");
        status = Number(lines[0]?.split(" ")[1]) || 0;
        for (const line of lines.slice(1)) {
          const sep = line.indexOf(":");
          if (sep < 0) continue;
          const key = line.slice(0, sep).trim().toLowerCase();
          const value = line.slice(sep + 1).trim();
          responseHeaders[key] = key in responseHeaders ? `${responseHeaders[key]}, ${value}` : value;
        }
        contentLength = responseHeaders["content-length"] ? Number(responseHeaders["content-length"]) : -1;
        chunked = (responseHeaders["transfer-encoding"] ?? "").includes("chunked");
        chunks.push(buffer.subarray(headerEnd));
        buffer = Buffer.alloc(0);
      } else {
        chunks.push(buffer);
        buffer = Buffer.alloc(0);
      }

      if (chunked) {
        // 重新聚合已收 body 解析 chunked（报文量级为 Bot API JSON，全量解析成本可忽略）
        const body = Buffer.concat(chunks);
        const decoded = decodeChunked(body);
        if (decoded === null) return; // 分块未收完，继续等
        finalize({
          status,
          headers: responseHeaders,
          body: decoded.body.subarray(0, decoded.completeLength),
        });
        return;
      }
      const body = Buffer.concat(chunks);
      if (contentLength >= 0 && body.length >= contentLength) {
        finalize({ status, headers: responseHeaders, body: body.subarray(0, contentLength) });
        return;
      }
      if (headerEnd >= 0 && contentLength < 0 && !chunked && status !== 0) {
        finalize({ status, headers: responseHeaders, body });
      }
    };

    if (signal) {
      if (signal.aborted) {
        reject(signal.reason ?? new Error("CONNECT 代理请求被中止"));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    conn.on("data", onData);
    conn.on("error", onError);
    conn.on("close", onClose);
    conn.write(`${headerLines.join("\r\n")}\r\n`);
    if (bodyBuffer) conn.write(bodyBuffer);
  });
}

/** chunked 解码：返回累计解码 Buffer 与「收完」标记下的完整长度；未收完返回 null */
function decodeChunked(body: Buffer): { body: Buffer; completeLength: number } | null {
  let offset = 0;
  const out: Buffer[] = [];
  for (;;) {
    const lineEnd = body.indexOf("\r\n", offset);
    if (lineEnd < 0) return null;
    const size = parseInt(body.subarray(offset, lineEnd).toString("utf8").split(";")[0], 16);
    if (!Number.isFinite(size)) throw new Error("代理响应 chunked 格式非法");
    if (size === 0) return { body, completeLength: Buffer.concat(out).length };
    const dataStart = lineEnd + 2;
    if (body.length < dataStart + size + 2) return null;
    out.push(body.subarray(dataStart, dataStart + size));
    offset = dataStart + size + 2;
  }
}

/** 通过标准 CONNECT 正向代理对上游发起一次 fetch 等价请求 */
export async function connectProxyFetch(args: ConnectProxyFetchArgs): Promise<Response> {
  assertNodeRuntime();
  const { proxyUrl, proxyAuthHeaderValue, targetUrl, init } = args;
  const proxy = new URL(proxyUrl);
  if (proxy.protocol !== "http:" && proxy.protocol !== "https:") {
    throw new Error(`CONNECT 代理协议不支持: ${proxy.protocol}`);
  }
  const target = parseTarget(targetUrl);
  const signal = (init?.signal as AbortSignal | null | undefined) ?? null;

  // body 统一收进 buffer（string/Uint8Array/ReadableStream 通吃；Bot API 报文量级小）
  let bodyBuffer: Buffer | null = null;
  if (init?.body != null) {
    bodyBuffer = Buffer.from(await new Response(init.body as BodyInit).arrayBuffer());
    if (signal?.aborted) throw signal.reason ?? new Error("请求已被中止");
  }

  const socket = await establishTunnel(proxy, target, proxyAuthHeaderValue, signal);
  try {
    const raw = await sendRequestOverSocket(socket, target, init, bodyBuffer, signal);
    const responseHeaders = new Headers(raw.headers);
    const bodyForResponse: BodyInit | null =
      raw.body.length > 0
        ? raw.body.buffer.slice(raw.body.byteOffset, raw.body.byteOffset + raw.body.byteLength) as ArrayBuffer
        : null;
    return new Response(bodyForResponse, {
      status: raw.status,
      headers: responseHeaders,
    });
  } finally {
    socket.destroy();
  }
}
