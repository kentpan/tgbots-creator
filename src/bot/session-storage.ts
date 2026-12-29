import { session } from "grammy";
import type { StorageAdapter } from "grammy";
import { queryAll, queryOne, executeRun } from "@/database/client";
import { getAllAppSettings, getCachedAppSettings } from "@/database/operations";
import type { BotContext } from "./context";

/**
 * BOT 会话外部存储（v1.1.0）— grammY session StorageAdapter 实现
 *
 * 参考 grammY 官方文档「会话与数据存储」外部存储解决方案：
 * 默认内存（重启丢失）→ 可一键切换到 SQLite / Cloudflare D1 / Cloudflare R2 / S3 兼容对象存储持久存储。
 *
 * 后端解析优先级（bots.config.sessionStorage 单项 > 全局 bot.session_storage）：
 * - inherit：跟随全局配置
 * - memory：内存（grammY 默认，等价于不安装 storage）
 * - sqlite：主数据库 bot_sessions 表（Node 环境）
 * - d1：Cloudflare D1（edge 下自动探测 D1 binding；Node 下走 REST API）
 * - r2：Cloudflare R2（edge 下自动探测 R2 binding；Node 下走 S3 兼容 REST + SigV4）
 * - s3：S3 兼容对象存储（AWS S3 / MinIO / Wasabi / Backblaze 等通用 REST + SigV4）
 */

export type SessionStorageBackend = "memory" | "sqlite" | "d1" | "r2" | "s3";

export const SESSION_STORAGE_SETTING_KEY = "bot.session_storage";

export interface SessionStorageD1Config {
  accountId: string;
  databaseId: string;
  apiToken: string;
}

export interface SessionStorageR2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** CDN 加速域名（可选）：R2 存储桶绑定的自定义域，公开读取走该域名 */
  cdnUrl: string;
}

export interface SessionStorageS3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** true = path-style（endpoint/bucket/key），false = virtual-hosted（bucket.endpoint/key） */
  pathStyle: boolean;
  /** CDN 加速域名（可选）：如 CloudFront 分配域名，公开读取走该域名 */
  cdnUrl: string;
}

export const SESSION_STORAGE_D1_KEYS = {
  accountId: "bot.session_storage_d1_account_id",
  databaseId: "bot.session_storage_d1_database_id",
  apiToken: "bot.session_storage_d1_api_token",
} as const;

export const SESSION_STORAGE_R2_KEYS = {
  accountId: "bot.session_storage_r2_account_id",
  accessKeyId: "bot.session_storage_r2_access_key_id",
  secretAccessKey: "bot.session_storage_r2_secret_access_key",
  bucket: "bot.session_storage_r2_bucket",
  cdnUrl: "bot.session_storage_r2_cdn_url",
} as const;

export const SESSION_STORAGE_S3_KEYS = {
  endpoint: "bot.session_storage_s3_endpoint",
  region: "bot.session_storage_s3_region",
  bucket: "bot.session_storage_s3_bucket",
  accessKeyId: "bot.session_storage_s3_access_key_id",
  secretAccessKey: "bot.session_storage_s3_secret_access_key",
  pathStyle: "bot.session_storage_s3_path_style",
  cdnUrl: "bot.session_storage_s3_cdn_url",
} as const;

export function normalizeSessionBackend(value: unknown): SessionStorageBackend {
  return value === "sqlite" || value === "d1" || value === "r2" || value === "s3" ? value : "memory";
}

async function getSettingValue(key: string): Promise<string> {
  // v2.0.6 D1 优化：原 getAppSetting 直读（每次实例构建 1-7 次 D1 读）改走
  // 全量缓存（120s TTL + 进程内 memo + KV），冷实例构建成本降为 ≈ 0
  const stored = await getCachedAppSettings();
  return stored[key] ?? "";
}

/**
 * D1 REST 配置的部署默认值（v2.0.7，结合 pages-deploy.yml 工作流）：
 * CI 在部署时注入 TG_D1_ACCOUNT_ID / TG_D1_DATABASE_ID / TG_D1_API_TOKEN
 * （默认值 = 部署账号 + 本次部署的 D1 库 + CLOUDFLARE_API_TOKEN）。
 * 管理后台已保存的配置**永远优先** —— 环境默认值仅在对应字段未配置时生效，
 * 不影响已有配置。
 */
export interface D1ConfigSource {
  accountId: "stored" | "env-default" | "none";
  databaseId: "stored" | "env-default" | "none";
  apiToken: "stored" | "env-default" | "none";
}

export function getD1EnvDefaults(): SessionStorageD1Config {
  return {
    accountId: process.env.TG_D1_ACCOUNT_ID?.trim() ?? "",
    databaseId: process.env.TG_D1_DATABASE_ID?.trim() ?? "",
    apiToken: process.env.TG_D1_API_TOKEN?.trim() ?? "",
  };
}

/** 任一字段存在部署默认值（用于设置页提示与 Dashboard 判断） */
export function hasD1EnvDefaults(): boolean {
  const d = getD1EnvDefaults();
  return Boolean(d.accountId || d.databaseId || d.apiToken);
}

/**
 * R2 配置的部署默认值（v2.0.9，结合 pages-deploy.yml 工作流）：
 * CI 注入 TG_R2_ACCOUNT_ID（= 部署账号）/ TG_R2_BUCKET（= 工作流 R2_NAME，配置了才注入）。
 * ⚠ R2 的 Access Key ID / Secret Access Key 属 R2 控制台创建的 S3 兼容凭证，
 *   部署工作流不含该凭证 —— 无默认值，需在管理后台手动填写。
 * 管理后台已保存的配置永远优先，与 D1 同口径。
 */
export function getR2EnvDefaults(): { accountId: string; bucket: string } {
  return {
    accountId: process.env.TG_R2_ACCOUNT_ID?.trim() ?? "",
    bucket: process.env.TG_R2_BUCKET?.trim() ?? "",
  };
}

function pickWithDefault(stored: string, envDefault: string): {
  value: string;
  source: "stored" | "env-default" | "none";
} {
  if (stored) return { value: stored, source: "stored" };
  if (envDefault) return { value: envDefault, source: "env-default" };
  return { value: "", source: "none" };
}

async function getD1Config(): Promise<SessionStorageD1Config> {
  return (await resolveD1RestConfig()).config;
}

/**
 * 解析生效的 D1 REST 配置（v2.0.7）：数据库设置优先，未配置字段回退部署默认值。
 * 供会话存储适配器与 Dashboard D1 用量指标（d1-metrics）共用同一套解析规则。
 */
export async function resolveD1RestConfig(): Promise<{
  config: SessionStorageD1Config;
  source: D1ConfigSource;
}> {
  const [stored, envDefaults] = [
    {
      accountId: await getSettingValue(SESSION_STORAGE_D1_KEYS.accountId),
      databaseId: await getSettingValue(SESSION_STORAGE_D1_KEYS.databaseId),
      apiToken: await getSettingValue(SESSION_STORAGE_D1_KEYS.apiToken),
    },
    getD1EnvDefaults(),
  ];
  const account = pickWithDefault(stored.accountId, envDefaults.accountId);
  const database = pickWithDefault(stored.databaseId, envDefaults.databaseId);
  const token = pickWithDefault(stored.apiToken, envDefaults.apiToken);
  return {
    config: {
      accountId: account.value,
      databaseId: database.value,
      apiToken: token.value,
    },
    source: {
      accountId: account.source,
      databaseId: database.source,
      apiToken: token.source,
    },
  };
}

async function getR2Config(): Promise<SessionStorageR2Config> {
  // v2.0.9：account_id / bucket 未配置时回退部署默认值（TG_R2_*，与 D1 同口径；
  // SigV4 访问密钥无部署默认值，必须手动配置）
  const envDefaults = getR2EnvDefaults();
  return {
    accountId: (await getSettingValue(SESSION_STORAGE_R2_KEYS.accountId)) || envDefaults.accountId,
    accessKeyId: await getSettingValue(SESSION_STORAGE_R2_KEYS.accessKeyId),
    secretAccessKey: await getSettingValue(SESSION_STORAGE_R2_KEYS.secretAccessKey),
    bucket: (await getSettingValue(SESSION_STORAGE_R2_KEYS.bucket)) || envDefaults.bucket,
    cdnUrl: await getSettingValue(SESSION_STORAGE_R2_KEYS.cdnUrl),
  };
}

async function getS3Config(): Promise<SessionStorageS3Config> {
  return {
    endpoint: await getSettingValue(SESSION_STORAGE_S3_KEYS.endpoint),
    region: (await getSettingValue(SESSION_STORAGE_S3_KEYS.region)) || "us-east-1",
    bucket: await getSettingValue(SESSION_STORAGE_S3_KEYS.bucket),
    accessKeyId: await getSettingValue(SESSION_STORAGE_S3_KEYS.accessKeyId),
    secretAccessKey: await getSettingValue(SESSION_STORAGE_S3_KEYS.secretAccessKey),
    pathStyle: (await getSettingValue(SESSION_STORAGE_S3_KEYS.pathStyle)) !== "virtual_hosted",
    cdnUrl: await getSettingValue(SESSION_STORAGE_S3_KEYS.cdnUrl),
  };
}

/** 规范化自定义域名：去尾部斜杠；无协议时自动补 https://；返回空串表示未配置 */
export function normalizeCdnUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return /^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/**
 * 对象公开访问 URL（v1.1.1 CDN 支持）：
 * - 配置了 CDN 加速域名（R2 自定义域 / S3 CloudFront 等）→ https://<cdn>/<objectKey>
 * - 未配置 → 回退源站直连 URL（R2 为 S3 API 域名，S3 按 path/virtual-hosted 寻址）
 * 会话数据（bot_sessions）属私有数据，继续走签名 API 读写；公开 URL 供需要
 * 公开分发的对象（如验证素材、文件分发）使用。
 */
export async function buildStoragePublicUrl(
  backend: "r2" | "s3",
  objectKey: string,
): Promise<{ url: string; viaCdn: boolean; cdnUrl: string }> {
  const key = objectKey.replace(/^\/+/, "");
  if (backend === "r2") {
    const r2 = await getR2Config();
    const cdnUrl = normalizeCdnUrl(r2.cdnUrl);
    if (cdnUrl) {
      return { url: `${cdnUrl}/${key}`, viaCdn: true, cdnUrl };
    }
    return {
      url: `https://${r2.accountId}.r2.cloudflarestorage.com/${r2.bucket}/${key}`,
      viaCdn: false,
      cdnUrl: "",
    };
  }
  const config = await getS3Config();
  const cdnUrl = normalizeCdnUrl(config.cdnUrl);
  if (cdnUrl) {
    return { url: `${cdnUrl}/${key}`, viaCdn: true, cdnUrl };
  }
  try {
    const endpoint = new URL(config.endpoint);
    const url = config.pathStyle
      ? `${endpoint.origin}${endpoint.pathname.replace(/\/+$/, "")}/${config.bucket}/${key}`
      : `${endpoint.protocol}//${config.bucket}.${endpoint.host}${endpoint.pathname.replace(/\/+$/, "")}/${key}`;
    return { url, viaCdn: false, cdnUrl: "" };
  } catch {
    return { url: `/${config.bucket}/${key}`, viaCdn: false, cdnUrl: "" };
  }
}

/** 全局配置 → 存储后端 */
export async function resolveGlobalSessionBackend(): Promise<SessionStorageBackend> {
  return normalizeSessionBackend(await getSettingValue(SESSION_STORAGE_SETTING_KEY));
}

/** 单项配置（inherit/memory/sqlite/d1/r2/s3）→ 实际后端 */
export async function resolveEffectiveSessionBackend(single?: string): Promise<SessionStorageBackend> {
  if (single && single !== "inherit") return normalizeSessionBackend(single);
  return resolveGlobalSessionBackend();
}

// ---------------------------------------------------------------------------
// SQLite 适配器（主库 bot_sessions 表）
// ---------------------------------------------------------------------------

export interface StorageAdapterLike {
  /** key 由调用方编码（grammY 默认 chat id；建议带 bot 前缀隔离多 bot 会话） */
  read(key: string): Promise<unknown | undefined>;
  write(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const SESSION_SCOPE = "session";

let sqliteTableReady = false;

async function ensureSqliteTable(): Promise<void> {
  if (sqliteTableReady) return;
  await executeRun(
    `CREATE TABLE IF NOT EXISTS "bot_sessions" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "scope" TEXT NOT NULL DEFAULT 'session',
      "session_key" TEXT NOT NULL,
      "value" TEXT NOT NULL DEFAULT '{}',
      "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
  );
  await executeRun(
    `CREATE UNIQUE INDEX IF NOT EXISTS "bot_sessions_scope_key" ON "bot_sessions"("scope", "session_key")`,
  );
  sqliteTableReady = true;
}

function createSqliteAdapter(): StorageAdapterLike {
  return {
    async read(key) {
      await ensureSqliteTable();
      const row = await queryOne<{ value: string }>(
        `SELECT value FROM bot_sessions WHERE scope = ? AND session_key = ?`,
        [SESSION_SCOPE, key],
      );
      if (!row) return undefined;
      try {
        return JSON.parse(row.value) as unknown;
      } catch {
        return undefined;
      }
    },
    async write(key, value) {
      await ensureSqliteTable();
      const json = JSON.stringify(value ?? {});
      await executeRun(
        `INSERT INTO bot_sessions (scope, session_key, value, updated_time) VALUES (?, ?, ?, ?)
         ON CONFLICT(scope, session_key) DO UPDATE SET value = excluded.value, updated_time = excluded.updated_time`,
        [SESSION_SCOPE, key, json, new Date().toISOString()],
      );
    },
    async delete(key) {
      await ensureSqliteTable();
      await executeRun(`DELETE FROM bot_sessions WHERE scope = ? AND session_key = ?`, [SESSION_SCOPE, key]);
    },
  };
}

// ---------------------------------------------------------------------------
// D1 适配器（edge binding 优先，Node 回退 REST API）
// ---------------------------------------------------------------------------

interface D1RestResponse {
  success?: boolean;
  errors?: { message?: string }[];
  result?: { results?: Record<string, unknown>[] }[];
}

async function d1Query(config: SessionStorageD1Config, sql: string, params: unknown[]): Promise<Record<string, unknown>[]> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/storage/d1/database/${encodeURIComponent(config.databaseId)}/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(15000),
    },
  );
  const payload = (await response.json()) as D1RestResponse;
  if (!response.ok || payload.success === false) {
    const message = payload.errors?.[0]?.message ?? `HTTP ${response.status}`;
    throw new Error(`D1 查询失败: ${message}`);
  }
  return payload.result?.[0]?.results ?? [];
}

let d1TableReady = false;

async function ensureD1Table(d1: unknown): Promise<void> {
  if (d1TableReady) return;
  const binding = d1 as { prepare(sql: string): { run(): Promise<unknown> } };
  await binding
    .prepare(
      `CREATE TABLE IF NOT EXISTS bot_sessions (scope TEXT NOT NULL DEFAULT 'session', session_key TEXT NOT NULL, value TEXT NOT NULL DEFAULT '{}', updated_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (scope, session_key))`,
    )
    .run();
  d1TableReady = true;
}

function createD1BindingAdapter(binding: unknown): StorageAdapterLike {
  const d1 = binding as {
    prepare(sql: string): {
      bind(...params: unknown[]): {
        all(): Promise<{ results?: Record<string, unknown>[] }>;
        run(): Promise<unknown>;
      };
    };
  };
  return {
    async read(key) {
      await ensureD1Table(binding);
      const result = await d1
        .prepare(`SELECT value FROM bot_sessions WHERE scope = ? AND session_key = ?`)
        .bind(SESSION_SCOPE, key)
        .all();
      const row = result.results?.[0];
      if (!row) return undefined;
      try {
        return JSON.parse(String(row.value ?? "{}")) as unknown;
      } catch {
        return undefined;
      }
    },
    async write(key, value) {
      await ensureD1Table(binding);
      const json = JSON.stringify(value ?? {});
      await d1
        .prepare(
          `INSERT INTO bot_sessions (scope, session_key, value, updated_time) VALUES (?, ?, ?, ?) ON CONFLICT(scope, session_key) DO UPDATE SET value = excluded.value, updated_time = excluded.updated_time`,
        )
        .bind(SESSION_SCOPE, key, json, new Date().toISOString())
        .run();
    },
    async delete(key) {
      await ensureD1Table(binding);
      await d1.prepare(`DELETE FROM bot_sessions WHERE scope = ? AND session_key = ?`).bind(SESSION_SCOPE, key).run();
    },
  };
}

function createD1RestAdapter(config: SessionStorageD1Config): StorageAdapterLike {
  let restTableReady = false;
  const ensureRestTable = async (): Promise<void> => {
    if (restTableReady) return;
    await d1Query(
      config,
      `CREATE TABLE IF NOT EXISTS bot_sessions (scope TEXT NOT NULL DEFAULT 'session', session_key TEXT NOT NULL, value TEXT NOT NULL DEFAULT '{}', updated_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (scope, session_key))`,
      [],
    );
    restTableReady = true;
  };
  return {
    async read(key) {
      await ensureRestTable();
      const rows = await d1Query(config, `SELECT value FROM bot_sessions WHERE scope = ? AND session_key = ?`, [SESSION_SCOPE, key]);
      if (!rows[0]) return undefined;
      try {
        return JSON.parse(String(rows[0].value ?? "{}")) as unknown;
      } catch {
        return undefined;
      }
    },
    async write(key, value) {
      await ensureRestTable();
      const json = JSON.stringify(value ?? {});
      await d1Query(
        config,
        `INSERT INTO bot_sessions (scope, session_key, value, updated_time) VALUES (?, ?, ?, ?) ON CONFLICT(scope, session_key) DO UPDATE SET value = excluded.value, updated_time = excluded.updated_time`,
        [SESSION_SCOPE, key, json, new Date().toISOString()],
      );
    },
    async delete(key) {
      await ensureRestTable();
      await d1Query(config, `DELETE FROM bot_sessions WHERE scope = ? AND session_key = ?`, [SESSION_SCOPE, key]);
    },
  };
}

function resolveD1Binding(): unknown | null {
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of ["DATABASE", "__D1_DATABASE"]) {
    const candidate = globals[key];
    if (candidate && typeof (candidate as { prepare?: unknown }).prepare === "function") return candidate;
  }
  return null;
}

// ---------------------------------------------------------------------------
// S3 兼容对象存储（R2 / AWS S3 / MinIO 通用 REST + SigV4，WebCrypto 同构签名）
// ---------------------------------------------------------------------------

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256(key: Uint8Array, data: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key as unknown as ArrayBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
  return new Uint8Array(signature);
}

async function hmacSha256String(key: string, data: string): Promise<Uint8Array> {
  return hmacSha256(new TextEncoder().encode(key), data);
}

interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

/** AWS SigV4 签名（service=s3；R2 region=auto，AWS S3 用真实 region） */
async function sigv4Headers(
  url: URL,
  credentials: SigV4Credentials,
  region: string,
  method: "PUT" | "GET" | "DELETE",
  body: string,
): Promise<Record<string, string>> {
  const now = new Date();
  const amzDate = `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = await sha256Hex(body);
  const canonicalUri = url.pathname;
  const canonicalHeaders =
    `host:${url.host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [method, canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  let signingKey = await hmacSha256String(`AWS4${credentials.secretAccessKey}`, dateStamp);
  signingKey = await hmacSha256(signingKey, region);
  signingKey = await hmacSha256(signingKey, "s3");
  signingKey = await hmacSha256(signingKey, "aws4_request");
  const signatureBytes = await hmacSha256(signingKey, stringToSign);
  const signature = Array.from(signatureBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    Authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
}

/** R2 专用对象 URL（accountId.r2.cloudflarestorage.com，region 固定 auto） */
function createR2RestAdapter(config: SessionStorageR2Config): StorageAdapterLike {
  const objectUrl = (key: string): URL =>
    new URL(`https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}/${key}`);
  return {
    async read(key) {
      const url = objectUrl(`sessions/${encodeURIComponent(key)}.json`);
      const headers = await sigv4Headers(url, config, "auto", "GET", "");
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`R2 读取失败: HTTP ${response.status}`);
      try {
        return (await response.json()) as unknown;
      } catch {
        return undefined;
      }
    },
    async write(key, value) {
      const url = objectUrl(`sessions/${encodeURIComponent(key)}.json`);
      const body = JSON.stringify(value ?? {});
      const headers = await sigv4Headers(url, config, "auto", "PUT", body);
      const response = await fetch(url, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`R2 写入失败: HTTP ${response.status}`);
    },
    async delete(key) {
      const url = objectUrl(`sessions/${encodeURIComponent(key)}.json`);
      const headers = await sigv4Headers(url, config, "auto", "DELETE", "");
      await fetch(url, { method: "DELETE", headers, signal: AbortSignal.timeout(15000) });
    },
  };
}

/** 通用 S3 兼容适配器（AWS S3 / MinIO / Wasabi / Backblaze B2 等） */
function createS3RestAdapter(config: SessionStorageS3Config): StorageAdapterLike {
  const endpoint = new URL(config.endpoint);
  const objectUrl = (key: string): URL => {
    if (config.pathStyle) {
      return new URL(`${endpoint.origin}${endpoint.pathname.replace(/\/+$/, "")}/${config.bucket}/${key}`);
    }
    return new URL(`${endpoint.protocol}//${config.bucket}.${endpoint.host}${endpoint.pathname.replace(/\/+$/, "")}/${key}`);
  };
  return {
    async read(key) {
      const url = objectUrl(`sessions/${encodeURIComponent(key)}.json`);
      const headers = await sigv4Headers(url, config, config.region, "GET", "");
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`S3 读取失败: HTTP ${response.status}`);
      try {
        return (await response.json()) as unknown;
      } catch {
        return undefined;
      }
    },
    async write(key, value) {
      const url = objectUrl(`sessions/${encodeURIComponent(key)}.json`);
      const body = JSON.stringify(value ?? {});
      const headers = await sigv4Headers(url, config, config.region, "PUT", body);
      const response = await fetch(url, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`S3 写入失败: HTTP ${response.status}`);
    },
    async delete(key) {
      const url = objectUrl(`sessions/${encodeURIComponent(key)}.json`);
      const headers = await sigv4Headers(url, config, config.region, "DELETE", "");
      await fetch(url, { method: "DELETE", headers, signal: AbortSignal.timeout(15000) });
    },
  };
}

function resolveR2Binding(): unknown | null {
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of ["BUCKET", "R2", "__R2_BUCKET"]) {
    const candidate = globals[key];
    if (
      candidate &&
      typeof (candidate as { put?: unknown }).put === "function" &&
      typeof (candidate as { get?: unknown }).get === "function"
    ) {
      return candidate;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 工厂：解析后端 → grammY StorageAdapter（null = 内存默认）
// ---------------------------------------------------------------------------

export interface SessionStorageResolution {
  backend: SessionStorageBackend;
  /** null = 使用 grammY 内存默认 */
  adapter: StorageAdapterLike | null;
  detail: string;
}

export async function createSessionAdapter(
  backend: SessionStorageBackend,
): Promise<SessionStorageResolution> {
  if (backend === "memory") {
    return { backend, adapter: null, detail: "内存（重启后丢失）" };
  }
  if (backend === "sqlite") {
    return { backend, adapter: createSqliteAdapter(), detail: "SQLite bot_sessions 表" };
  }
  if (backend === "d1") {
    const binding = resolveD1Binding();
    if (binding) {
      return { backend, adapter: createD1BindingAdapter(binding), detail: "Cloudflare D1（binding）" };
    }
    const config = await getD1Config();
    if (!config.accountId || !config.databaseId || !config.apiToken) {
      return { backend: "memory", adapter: null, detail: "D1 配置不完整（account_id / database_id / api_token），回退内存" };
    }
    return { backend, adapter: createD1RestAdapter(config), detail: `Cloudflare D1（REST: ${config.databaseId.slice(0, 8)}…）` };
  }
  if (backend === "s3") {
    const config = await getS3Config();
    if (!config.endpoint || !config.accessKeyId || !config.secretAccessKey || !config.bucket) {
      return { backend: "memory", adapter: null, detail: "S3 配置不完整（endpoint / access_key / secret / bucket），回退内存" };
    }
    return {
      backend,
      adapter: createS3RestAdapter(config),
      detail: `S3 兼容存储（${new URL(config.endpoint).host}/${config.bucket}）`,
    };
  }
  // r2
  const binding = resolveR2Binding();
  if (binding) {
    return { backend, adapter: createR2BindingAdapter(binding), detail: "Cloudflare R2（binding）" };
  }
  const config = await getR2Config();
  if (!config.accountId || !config.accessKeyId || !config.secretAccessKey || !config.bucket) {
    return { backend: "memory", adapter: null, detail: "R2 配置不完整（account_id / access_key / secret / bucket），回退内存" };
  }
  return { backend, adapter: createR2RestAdapter(config), detail: `Cloudflare R2（REST: ${config.bucket}）` };
}

function createR2BindingAdapter(binding: unknown): StorageAdapterLike {
  const r2 = binding as {
    get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
    put(key: string, value: string): Promise<unknown>;
    delete(key: string): Promise<unknown>;
  };
  return {
    async read(key) {
      const object = await r2.get(`sessions/${encodeURIComponent(key)}.json`);
      if (!object) return undefined;
      try {
        return JSON.parse(new TextDecoder().decode(await object.arrayBuffer())) as unknown;
      } catch {
        return undefined;
      }
    },
    async write(key, value) {
      await r2.put(`sessions/${encodeURIComponent(key)}.json`, JSON.stringify(value ?? {}));
    },
    async delete(key) {
      await r2.delete(`sessions/${encodeURIComponent(key)}.json`);
    },
  };
}

/**
 * 解析生效的 session 存储。
 *
 * 不使用 globalThis 上的可变 adapter 缓存：多个机器人 / 多种 backend 在同一进程
 * （或不同 isolate 复用模块）并发调用时，全局单槽缓存会互相覆盖，导致一个 bot
 * 的 session 被另一个 bot 的 adapter 读写。这里每次按当前 backend 独立构造，
 * 用户隔离交给 grammY 的 session key（bot 命名空间 + chat id），adapter 本身无状态。
 */
export async function resolveSessionStorage(single?: string): Promise<SessionStorageResolution> {
  const backend = await resolveEffectiveSessionBackend(single);
  if (backend === "memory") {
    return { backend, adapter: null, detail: "内存（重启后丢失）" };
  }
  return createSessionAdapter(backend);
}

// ---------------------------------------------------------------------------
// grammY session 中间件组装
// ---------------------------------------------------------------------------

export interface BotSessionData {
  /** AI 客服多轮历史（最近 8 条，轮转覆盖） */
  aiHistory?: { role: "user" | "assistant"; content: string }[];
  /**
   * TGAPI申请 对话流状态（v2.2.2）：phone=等待手机号 → code=等待 Telegram 登录码；
   * prefTitle/prefDesc=设置Title/设置Description 按钮触发的偏好收集
   * （只记录偏好不进入创建流程；v2.2.2 起 title/desc 状态与 askAppDetails 已移除）。
   * APP 名称/描述用键盘预配置（tgapiPrefTitle/tgapiPrefDesc）或管理端默认值。
   */
  tgapi?: {
    state: "phone" | "code" | "prefTitle" | "prefDesc";
    phone?: string;
    /** 手机号格式错误重试计数（本地校验 + API 返回 Invalid phone number 都计入，最多 3 次） */
    phoneAttempts?: number;
    randomHash?: string;
    /** 申请开始时选定的传输通道；代理 cookies 在输入验证码前必须留在服务端会话内。 */
    transport?: import("@/services/tgapi-apply-transport").TgApiFlowTransport;
    /**
     * 按钮级结果消息模板（v2.1.16）：点击「创建API」按钮时从按钮 action 带入，
     * 登录码流程结束时渲染（success=创建成功消息 {{phone}}/{{api_id}}/{{api_hash}}，
     * fail=失败消息 {{error}}；留空用内置默认文案）。
     */
    pendingSuccess?: { zh: string; en: string };
    pendingFail?: { zh: string; en: string };
    /** 申请成功后需再次解锁（按钮 tgapi_relock=true 带入）：成功后消费解锁台账 */
    pendingRelock?: boolean;
  };
  /** TGAPI 对话语言偏好（v2.1.7 中英文双语；v4.0.9 可为管理端追加语言；未设置时按用户 language_code 自动识别） */
  tgapiLang?: string;
  /** TGAPI 星星解锁发票已发送（防任意文本重复弹发票） */
  tgapiStarsInvoiceSent?: boolean;
  /** v2.3 通用门禁挑战（bot/composers/gate.ts）：进行中的解锁验证方式与自生成验证码 */
  gateChallenge?: {
    /** 绑定的验证方式 id（verification_methods，code_api 外部核验） */
    methodId: string;
  };
  /** v2.3 通用门禁挑战所属机器人 id（挑战回复时定位解锁台账） */
  gateBotId?: string;
  /**
   * v2.2.0 自定义键盘对话流程（@grammyjs/conversations）：
   * entry=start 表示本次进入由 /start 触发（重发主键盘消息）；auto=其他消息自动进入（不重发）。
   * platform=设置平台记忆（创建 APP 提交时优先使用，未设置则随机选一）；
   * prefTitle/prefDesc=设置Title/设置Description 按钮收集的 APP 名称/描述偏好（创建流程中优先于管理端默认）。
   */
  tgapiFlowEntry?: "start" | "auto";
  tgapiPlatform?: string;
  tgapiPrefTitle?: string;
  tgapiPrefDesc?: string;
  /** 机器人最后一条消息 id（按钮「清除上一条消息」开关的删除目标；内嵌/键盘对话共用） */
  lastBotMessageId?: number;
  /**
   * v2.2.0 内嵌模式设置Title/设置Description 按钮的槽位模板（按钮 action 透传，
   * 保存成功后按 success 槽位渲染 {{title}}/{{description}}）。
   */
  tgapiPendingSlot?: { success?: { zh: string; en: string }; fail?: { zh: string; en: string } };
  /**
   * 菜单「外部验证 API」按钮验证会话（v2.1.12）：点击按钮时写入（绑定方法+自定义
   * 文案+已试次数），verifyCodeExternally 核验出结果后清除；成功/达到尝试上限清除，
   * 网络故障保留（不计次）。与群组验证 verification_sessions（DB）互不影响。
   */
  menuVerify?: {
    methodId: string;
    successText: string;
    failText: string;
    attempts: number;
    /** v3.0.4 锁定用户回复：发起者 user id（仅发起者回复有效，防代验） */
    initiatorId?: number;
    /** v3.0.4 锁定用户回复开关（随按钮配置透传） */
    lockUser?: boolean;
  };
  /**
   * v4.0.8 客服支持 / 用户反馈（工单）等待阶段：ticket=等待用户发送工单内容；
   * append=等待用户发送对 ticketId 工单的补充说明。userId 绑定发起用户（仅本人下一条私聊消息生效）。
   */
  support?: {
    stage: "ticket" | "append";
    ticketId?: string;
    userId: string;
  };
  /** v4.0.9 用户在私聊中向机器人共享过的手机号（联系人消息；提交工单时能获取到则记录） */
  supportPhone?: string;
}

export type BotSessionContext = BotContext;

/**
 * 组装 session 中间件（供 createBot / createMenuBot 调用）。
 * backend=memory 或解析失败时不安装自定义 storage（grammY 默认内存）。
 * 注意 grammY session 泛型顺序：<SessionData, Context>。
 */
export async function buildSessionMiddleware(single?: string, namespace?: string) {
  const resolution = await resolveSessionStorage(single);
  const sessionOptions = {
    initial: () => ({}),
    // 多机器人共用 D1/Redis/R2 时，默认 chat.id 会导致不同 Bot 的同一用户共享 session。
    // namespace 由 createMenuBot 注入 bot:<id>；主机器人不传 namespace，保留旧 key 兼容性。
    ...(namespace
      ? {
          getSessionKey: (ctx: Omit<BotContext, "session">) => {
            const key = ctx.chat?.id ?? ctx.from?.id;
            return key === undefined ? undefined : `${namespace}:${key}`;
          },
        }
      : {}),
    ...(resolution.adapter
      ? { storage: resolution.adapter as unknown as StorageAdapter<BotSessionData> }
      : {}),
  };
  return {
    middleware: session<BotSessionData, BotContext>(sessionOptions),
    resolution,
  };
}

/**
 * 为 @grammyjs/conversations 提供持久化 storage（v2.3.1 关键修复）。
 *
 * 背景：conversations 插件默认用模块级内存 Map 存对话状态。Cloudflare Pages
 * Webhook 是无常驻进程的 serverless：手机号与发登录码在同一次请求内完成（所以
 * 用户能收到码），但用户输入登录码是**下一次请求/另一个 isolate**，内存 Map 为空
 * → 对话未命中 → 兜底 handler 当成普通消息重开对话 → 永远不走 login/verify-code。
 * 这就是「收到码后输入没反应、后台无 API 请求」的根本原因。
 *
 * 修复：复用与 session 相同的持久化后端（D1/R2/S3/sqlite），给 conversations
 * 传 { type: "key", adapter, getStorageKey }，key 加 `conv:<botId>:` 前缀与
 * session 数据隔离，保证跨请求/跨 isolate 恢复对话状态。
 *
 * 返回 null 表示后端是 memory（无持久化）：此时退化为旧行为，并打显式警告。
 */
export async function buildConversationStorage(
  botId: bigint,
  stateVersion?: number,
  single?: string,
): Promise<{ storage: unknown; detail: string } | null> {
  // 强制 d1：conversation 状态持久化是功能正确性硬需求，不能让全局
  // `bot.session_storage=memory`（当前线上值）把它退化掉。Cloudflare Pages 部署
  // 必定注入 D1 binding（globalThis.DATABASE）；传 single="d1" 会绕过全局 memory
  // 设置直接走 D1 binding。若 D1 完全不可用（无 binding 且无 REST 凭据），
  // 依次尝试 r2 binding → sqlite（本地），最大限度保证跨请求状态不丢。
  // 直接用 createSessionAdapter 独立构造，不与 session adapter 共用任何全局槽位。
  const preferred = (single ?? "d1") as SessionStorageBackend;
  let resolution = await createSessionAdapter(preferred);
  if (!resolution.adapter) {
    for (const fb of ["r2", "sqlite"] as SessionStorageBackend[]) {
      if (fb === preferred) continue;
      const fallback = await createSessionAdapter(fb);
      if (fallback.adapter) {
        resolution = fallback;
        break;
      }
    }
  }
  if (!resolution.adapter) {
    console.warn(
      `[TGAPI] conversation storage 无持久化后端(backend=${resolution.backend}, detail=${resolution.detail})。` +
        `Cloudflare Webhook 下「输入登录码后无反应」会出现：请确认 D1 binding 已注入。`,
    );
    return null;
  }
  const adapter = resolution.adapter;
  // v4.0.6 状态版本段：对话函数控制流变更时由调用方递增版本号，旧 key 自然失联
  // （避免新代码重放旧状态抛 "Bad replay" 导致用户消息无响应）。
  const versionSegment = typeof stateVersion === "number" ? `f${stateVersion}:` : "";
  const prefix = `conv:${botId}:${versionSegment}`;
  return {
    detail: resolution.detail,
    storage: {
      type: "key" as const,
      version: 1,
      prefix,
      getStorageKey: (ctx: BotContext) => {
        const key = ctx.chat?.id ?? ctx.from?.id;
        return key === undefined ? undefined : String(key);
      },
      // conversations 插件已经把 prefix 拼到 key 上（见 storage.js: prefix + getStorageKey），
      // 这里不能再拼一次，否则实际 key 会变成 conv:<bot>:conv:<bot>:<chat>，
      // 跨请求恢复不到同一条会话，仍然表现为「输入登录码后无反应」。
      adapter,
    },
  };
}

/** 供管理后台「测试连接」按钮使用：对目标后端做一次 read/write/delete 往返 */
export async function testSessionStorage(backend: SessionStorageBackend): Promise<{ ok: boolean; detail: string; latencyMs: number }> {
  const started = Date.now();
  try {
    const resolution = await createSessionAdapter(backend);
    if (!resolution.adapter) {
      return { ok: false, detail: resolution.detail, latencyMs: Date.now() - started };
    }
    const adapter = resolution.adapter;
    const probeKey = `__probe_${Date.now()}`;
    const probeValue = { ping: "tguard", at: new Date().toISOString() };
    await adapter.write(probeKey, probeValue);
    const readBack = await adapter.read(probeKey);
    await adapter.delete(probeKey);
    const ok = JSON.stringify(readBack) === JSON.stringify(probeValue);
    return {
      ok,
      detail: ok
        ? `${resolution.detail} 往返读写正常`
        : `${resolution.detail} 读回数据不一致（read= ${JSON.stringify(readBack)}）`,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      latencyMs: Date.now() - started,
    };
  }
}

/** 统计当前 sqlite 会话行数（设置页展示） */
export async function countSqliteSessions(): Promise<number> {
  try {
    await ensureSqliteTable();
    const row = await queryOne<{ total: number }>(`SELECT COUNT(*) AS total FROM bot_sessions`);
    return Number(row?.total ?? 0);
  } catch {
    return 0;
  }
}

export async function listSessionBackendHealth(): Promise<{ backend: SessionStorageBackend; rows: number }[]> {
  await ensureSqliteTable();
  const rows = await queryAll<{ scope: string; total: number }>(
    `SELECT scope, COUNT(*) AS total FROM bot_sessions GROUP BY scope`,
  );
  return rows.map((row) => ({ backend: "sqlite" as const, rows: Number(row.total) }));
}

// ---------------------------------------------------------------------------
// 公开配置形态（敏感字段打码）—— v2.0.3：设置页 RSC 首屏直传与 GET 路由共用，
// 页面初始加载不再多发一次 /api/admin/session-storage 请求
// ---------------------------------------------------------------------------

export interface PublicSessionStorageConfig {
  backend: string;
  sqlite_sessions: number;
  d1: {
    account_id: string;
    database_id: string;
    api_token_masked: string;
    has_api_token: boolean;
    /** v2.0.7 部署默认值：对应字段未配置时自动生效（不影响已有配置） */
    defaults: { account_id: boolean; database_id: boolean; api_token: boolean };
    /** 生效中的 database_id（打码，含默认值回退后的结果，供诊断展示） */
    effective_database_id: string;
  };
  r2: {
    account_id: string;
    access_key_id: string;
    secret_masked: string;
    has_secret: boolean;
    bucket: string;
    cdn_url: string;
    /** v2.0.9 部署默认值：对应字段未配置时自动生效（不影响已有配置） */
    defaults: { account_id: boolean; bucket: boolean };
  };
  s3: {
    endpoint: string;
    region: string;
    bucket: string;
    access_key_id: string;
    secret_masked: string;
    has_secret: boolean;
    path_style: string;
    cdn_url: string;
  };
}

function maskSecret(value: string | undefined): string {
  return !value ? "" : value.length > 8 ? `${value.slice(0, 4)}****${value.slice(-4)}` : "****";
}

/** 读取当前会话存储配置（敏感字段打码；纯本地 DB，毫秒级） */
export async function getPublicSessionStorageConfig(): Promise<PublicSessionStorageConfig> {
  const stored = await getAllAppSettings();
  const envDefaults = getD1EnvDefaults();
  const r2EnvDefaults = getR2EnvDefaults();
  const d1Public = await resolveD1RestConfig();
  return {
    backend: stored[SESSION_STORAGE_SETTING_KEY] ?? "memory",
    sqlite_sessions: await countSqliteSessions(),
    d1: {
      account_id: stored[SESSION_STORAGE_D1_KEYS.accountId] ?? "",
      database_id: stored[SESSION_STORAGE_D1_KEYS.databaseId] ?? "",
      api_token_masked: maskSecret(stored[SESSION_STORAGE_D1_KEYS.apiToken]),
      has_api_token: Boolean(stored[SESSION_STORAGE_D1_KEYS.apiToken]),
      defaults: {
        account_id: !stored[SESSION_STORAGE_D1_KEYS.accountId] && Boolean(envDefaults.accountId),
        database_id: !stored[SESSION_STORAGE_D1_KEYS.databaseId] && Boolean(envDefaults.databaseId),
        api_token: !stored[SESSION_STORAGE_D1_KEYS.apiToken] && Boolean(envDefaults.apiToken),
      },
      // 生效值打码透出（v2.0.7 Dashboard D1 指标与测试连接共用该解析）
      effective_database_id: maskSecret(d1Public.config.databaseId),
    },
    r2: {
      account_id: stored[SESSION_STORAGE_R2_KEYS.accountId] ?? "",
      access_key_id: stored[SESSION_STORAGE_R2_KEYS.accessKeyId] ?? "",
      secret_masked: maskSecret(stored[SESSION_STORAGE_R2_KEYS.secretAccessKey]),
      has_secret: Boolean(stored[SESSION_STORAGE_R2_KEYS.secretAccessKey]),
      bucket: stored[SESSION_STORAGE_R2_KEYS.bucket] ?? "",
      cdn_url: stored[SESSION_STORAGE_R2_KEYS.cdnUrl] ?? "",
      defaults: {
        account_id: !stored[SESSION_STORAGE_R2_KEYS.accountId] && Boolean(r2EnvDefaults.accountId),
        bucket: !stored[SESSION_STORAGE_R2_KEYS.bucket] && Boolean(r2EnvDefaults.bucket),
      },
    },
    s3: {
      endpoint: stored[SESSION_STORAGE_S3_KEYS.endpoint] ?? "",
      region: stored[SESSION_STORAGE_S3_KEYS.region] ?? "",
      bucket: stored[SESSION_STORAGE_S3_KEYS.bucket] ?? "",
      access_key_id: stored[SESSION_STORAGE_S3_KEYS.accessKeyId] ?? "",
      secret_masked: maskSecret(stored[SESSION_STORAGE_S3_KEYS.secretAccessKey]),
      has_secret: Boolean(stored[SESSION_STORAGE_S3_KEYS.secretAccessKey]),
      path_style:
        (stored[SESSION_STORAGE_S3_KEYS.pathStyle] ?? "path") === "virtual_hosted"
          ? "virtual_hosted"
          : "path",
      cdn_url: stored[SESSION_STORAGE_S3_KEYS.cdnUrl] ?? "",
    },
  };
}
