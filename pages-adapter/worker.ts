/**
 * pages-adapter/worker.ts — TGuard 自研 Pages 高级模式适配层入口。
 *
 * 直接采用生产验证工作流(upload/next-deploy.yml, gem-td 同源)的适配层范式:
 *   ① 绑定同步注入 —— D1/KV/R2 绑定必须经入口 fetch(request, env, ctx) 注入
 *      globalThis(TGuard 约定通道: DATABASE / KV / BUCKET, 见
 *      src/database/client.ts resolveD1FromGlobals 与 bindings.ts),
 *      因为 OpenNext 产物直出时 instrumentation 阶段的
 *      getCloudflareContext 拿不到 ALS 上下文(gem-td v8.9.2 实测),
 *      不注入则服务端初始化期读库会降级到 node:sqlite 临时库。
 *      注入先于 OpenNext handler 首次调用 —— Next 服务端(含 instrumentation)
 *      在首次 fetch 内初始化, 届时 globalThis 已就绪。
 *   ② 其余请求原样转交 OpenNext handler(worker.js 内置路由:
 *      静态资源经 env.ASSETS 兜底, 动态路由走 Next 服务端)。
 *
 * v4.0.4 广告定时器 Edge 驱动（Cloudflare Pages 无 Cron Triggers、workerd 无常驻
 * 进程，Node 的 30s setInterval 调度器在 Edge 不启动）:
 *   - fetch 请求伴跑（零配置）: 每个请求后台(waitUntil)经 D1 单条 upsert 原子认领
 *     30 秒窗口(app_settings.ads.edge_tick_at, WHERE 保证跨 isolate 只有一个赢家) →
 *     自调用 POST /api/cron/ads(携带 app_settings.ads_cron_token) → 与 Node 调度器
 *     同一条到期扫描管道 runDueAdCampaigns。Pages/Workers 双部署类型均生效;
 *     PROXY_MODE 透传形态(边缘代理到 Node 上游)与 /_next/ 静态资源、回调路径
 *     自身一律跳过（真实调度由上游 Node 调度器承担，避免双库双发）。
 *   - scheduled（仅 workers 部署类型, CI 生成的 wrangler.toml 带 Cron Triggers）:
 *     Cron 到点以 app_settings.api.base_url 为基址调用同一回调接口 ——
 *     无站点流量也能准点发布（Pages 形态无 Cron 能力，靠请求伴跑 + 可选外部定时器）。
 *   - 回调接口鉴权与到期扫描实现见 src/app/api/cron/ads/route.ts 与
 *     src/services/ad-cron.ts；外部定时器（cron-job.org 等）可用 Bearer API Key 调用。
 *
 * 部署形态:
 *   - deployType=pages:  经 scripts/build-pages-adapter.mjs 以 esbuild 打包为
 *     dist-pages/_worker.js(Pages 高级模式入口, 相对导入 .open-next/worker.js
 *     全树进 bundle, .open-next 位于部署目录之外不泄漏为静态资源)。
 *   - deployType=workers: wrangler deploy 直接以本文件为 main
 *     (wrangler.toml 由 CI 动态生成, 含 [triggers] crons), 行为与 Pages 形态完全同一管线。
 *
 * 本文件不参与 tsc/next 类型检查(导入对象为构建期生成 JS, 见 tsconfig exclude),
 * 由 wrangler/esbuild 管线编译。
 */

interface WorkerEnv {
  DATABASE?: unknown;
  KV?: unknown;
  BUCKET?: unknown;
  PROXY_MODE?: unknown;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  [key: string]: unknown;
}

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface ScheduledEvent {
  /** 原生 ScheduledEvent 字段（cron / scheduledTime 等）暂不使用，预留类型 */
  cron?: string;
}

interface OpenNextWorker {
  fetch(
    request: Request,
    env: WorkerEnv,
    ctx: WorkerExecutionContext,
  ): Promise<Response> | Response;
}

/** 广告定时回调路径（src/app/api/cron/ads/route.ts）与伴跑节流窗口（与 Node 调度器同频） */
const AD_TICK_PATH = "/api/cron/ads";
const AD_TICK_WINDOW_MS = 30_000;

/** D1 最小操作面（仅本适配层使用的 first/run 两个方法） */
interface AdapterD1Database {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first(): Promise<unknown>;
      run(): Promise<{ meta?: { changes?: number } }>;
    };
  };
}

function asD1(value: unknown): AdapterD1Database | null {
  if (typeof value === "object" && value !== null && typeof (value as AdapterD1Database).prepare === "function") {
    return value as AdapterD1Database;
  }
  return null;
}

/** PROXY_MODE 透传形态判定（与 src/middleware.ts 同语义：非空且非 false/0 = 启用） */
function proxyModeEnabled(env: WorkerEnv): boolean {
  const raw = String(env.PROXY_MODE ?? "").trim();
  return raw !== "" && raw.toLowerCase() !== "false" && raw !== "0";
}

/** 读取 app_settings 单键（适配层不 import 应用模块，直接走 D1 原生 API） */
async function readAppSetting(db: AdapterD1Database, key: string): Promise<string> {
  const row = (await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(key).first()) as
    | { value?: unknown }
    | null;
  return row === null ? "" : String(row.value ?? "");
}

/**
 * 原子认领 30 秒扫描窗口：单条 upsert，WHERE 比较 D1 内旧值 —— 跨 isolate 并发
 * 只有一个请求拿到本次扫描权（SQLite 单语句原子性），失败（0 行变更）= 窗口已被占用。
 */
async function claimAdTickWindow(db: AdapterD1Database, nowMs: number): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO app_settings ("key","value","updated_time")
       VALUES ('ads.edge_tick_at', ?1, CURRENT_TIMESTAMP)
       ON CONFLICT("key") DO UPDATE SET "value" = ?1, "updated_time" = CURRENT_TIMESTAMP
       WHERE CAST(app_settings."value" AS INTEGER) < ?2`,
    )
    .bind(String(nowMs), nowMs - AD_TICK_WINDOW_MS)
    .run();
  return Number(result?.meta?.changes ?? 0) === 1;
}

/** 调用定时回调接口（回调端完成鉴权与到期扫描，此处只负责触发与结果记录） */
function fireAdTick(baseUrl: string, token: string, ctx: WorkerExecutionContext, source: string): void {
  const headers: Record<string, string> = token ? { "x-ads-cron-token": token } : {};
  const url = `${baseUrl.replace(/\/+$/, "")}${AD_TICK_PATH}`;
  ctx.waitUntil(
    fetch(url, { method: "POST", headers })
      .then(async (response) => {
        const body = (await response.text()).slice(0, 200);
        console.log(`[ad-tick:${source}] 定时回调完成：HTTP ${response.status} ${body}`);
      })
      .catch((error: unknown) => {
        console.error(`[ad-tick:${source}] 定时回调请求失败：`, error);
      }),
  );
}

import opennextWorker from "../.open-next/worker.js";

const handler = opennextWorker as OpenNextWorker;

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: WorkerExecutionContext,
  ): Promise<Response> {
    // 幂等注入(不覆盖既有值): workerd isolate 内 env 绑定对象稳定,
    // 首次注入后全局可用; isolate 重建时 globalThis 清空, 重新注入。
    const globals = globalThis as unknown as Record<string, unknown>;
    if (env.DATABASE && globals.DATABASE === undefined) globals.DATABASE = env.DATABASE;
    if (env.KV && globals.KV === undefined) globals.KV = env.KV;
    if (env.BUCKET && globals.BUCKET === undefined) globals.BUCKET = env.BUCKET;

    // v4.0.4 广告定时器请求伴跑：后台节流认领（2 次 D1 读 + 至多 1 次 D1 写），
    // 不阻塞响应；认领成功后自调用回调接口执行到期扫描。
    ctx.waitUntil(maybeTickAds(request, env, ctx));

    return handler.fetch(request, env, ctx);
  },

  /**
   * Cron Triggers 入口（仅 workers 部署类型；CI 生成的 wrangler.toml 携带
   * [triggers] crons，Pages 形态无此能力）。同样先原子认领 30s 窗口（避免与请求
   * 伴跑双发），以 app_settings.api.base_url 为基址调用回调接口。
   */
  async scheduled(
    _event: ScheduledEvent,
    env: WorkerEnv,
    ctx: WorkerExecutionContext,
  ): Promise<void> {
    const db = asD1(env.DATABASE);
    if (!db || proxyModeEnabled(env)) return;
    const nowMs = Date.now();
    if (!(await claimAdTickWindow(db, nowMs))) {
      console.log("[ad-tick:cron] 30s 窗口已被请求伴跑占用，本次跳过");
      return;
    }
    const baseUrl = await readAppSetting(db, "api.base_url");
    if (!baseUrl) {
      console.warn("[ad-tick:cron] 未配置 api.base_url（系统设置），跳过 Cron 定时回调");
      return;
    }
    const token = await readAppSetting(db, "ads_cron_token");
    fireAdTick(baseUrl, token, ctx, "cron");
  },
} satisfies {
  fetch: (request: Request, env: WorkerEnv, ctx: WorkerExecutionContext) => Promise<Response>;
  scheduled: (event: ScheduledEvent, env: WorkerEnv, ctx: WorkerExecutionContext) => Promise<void>;
};

/** 请求伴跑检查（fetch 事件 waitUntil 内执行，异常只记录不影响用户请求） */
async function maybeTickAds(
  request: Request,
  env: WorkerEnv,
  ctx: WorkerExecutionContext,
): Promise<void> {
  try {
    const db = asD1(env.DATABASE);
    if (!db || proxyModeEnabled(env)) return;
    const path = new URL(request.url).pathname;
    // 回调自身（防递归）与 OpenNext 静态资源（高频纯静态流量）不触发扫描
    if (path === AD_TICK_PATH || path.startsWith("/_next/")) return;
    const lastTick = Number(await readAppSetting(db, "ads.edge_tick_at"));
    const nowMs = Date.now();
    if (Number.isFinite(lastTick) && lastTick + AD_TICK_WINDOW_MS > nowMs) return;
    if (!(await claimAdTickWindow(db, nowMs))) return;
    const token = await readAppSetting(db, "ads_cron_token");
    fireAdTick(new URL(request.url).origin, token, ctx, "piggyback");
  } catch (error) {
    console.error("[ad-tick:piggyback] 请求伴跑检查失败：", error);
  }
}
