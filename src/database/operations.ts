import {
  executeRun,
  queryAll,
  queryOne,
  type SqlParam,
} from "@/database/client";
import {
  cachedJson,
  invalidateCache,
  invalidateMemo,
  invalidateMemoByPrefix,
  memoTtl,
} from "@/database/bindings";

import { LEGACY_GROUP_PROMPT_TEXT } from "@/services/bot-messages";

// ---------------------------------------------------------------------------
// v2.3.5 轻量自动迁移（D1 / SQLite 双端）：新增列在运行时自动补齐 ——
// 每 isolate 仅执行一次（成功后缓存 Promise），已存在列 PRAGMA 探测后跳过。
// 杜绝「已部署库缺列 → upsertGroupSettings 指定列名 INSERT 报错 500」。
// prisma/schema.sql 仍为全量建表基准（新库直接建全）。
// ---------------------------------------------------------------------------
let appSchemaReady: Promise<void> | null = null;

export function ensureAppSchema(): Promise<void> {
  if (!appSchemaReady) {
    appSchemaReady = (async () => {
      await ensureColumn("group_settings", "join_verify_bot_id", "INTEGER");
      await ensureColumn("group_settings", "chat_type", "TEXT");
      await ensureColumn("group_settings", "join_verify_mode", "TEXT");
      await ensureColumn("group_settings", "join_verify_method_id", "INTEGER");
      await ensureColumn("verification_sessions", "method_id", "INTEGER");
      await ensureColumn("verification_sessions", "max_attempts", "INTEGER");
      // v3.0.2 邀请链接渠道备注（管理端创建/登记邀请链接时填写）
      await ensureColumn("invite_links", "remark", "TEXT");
      // v3.0.4 邀请链接分享时长/次数 + 创建时群组私密/公开快照
      await ensureColumn("invite_links", "expire_date", "TEXT");
      await ensureColumn("invite_links", "member_limit", "INTEGER");
      await ensureColumn("invite_links", "chat_is_private", "INTEGER");
      // v3.0.5 解锁台账逻辑删除（保留全部解锁/消费/撤销历史）
      await ensureColumn("tgapi_unlocks", "deleted_time", "DATETIME");
    })().catch((error: unknown) => {
      // 失败清空缓存：下次调用重试（例如首次部署 D1 偶发抖动）
      appSchemaReady = null;
      throw error;
    });
  }
  return appSchemaReady;
}

/** 列存在性探测 + 缺失补齐（PRAGMA table_info 双端均支持） */
async function ensureColumn(table: string, column: string, decl: string): Promise<void> {
  const rows = await queryAll<{ name: unknown }>(`PRAGMA table_info(${table})`);
  const exists = rows.some((row) => String(row.name) === column);
  if (exists) return;
  await executeRun(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  console.log(`[migrate] ${table}.${column} added (${decl})`);
}

/**
 * v2.0.6 D1 读行额度优化：热配置缓存 TTL 常量。
 * Workers isolate 空闲 ~30s 即回收，回收后冷启动若每次直读 D1，
 * 消息间隔较长的群组会「每条消息都冷启动」→ 读行成倍放大；
 * 60s 进程内缓存把冷启动成本收敛为每 isolate 每 60s 一次。
 * 配置变更（管理后台保存）走对应写路径的 invalidateMemo，本 isolate 立即生效，
 * 其他 isolate 最迟 60s 追平 —— 对 bot 配置/指令库/运行时设置完全可接受。
 */
const BOT_ROW_CACHE_MS = 60_000;
const BOT_LIST_CACHE_MS = 60_000;
const BOT_COMMANDS_CACHE_MS = 60_000;

/**
 * v2.1.3 D1 读行额度优化：管理后台会话缓存。
 * 每个 /api/admin/* 请求 + 每个 RSC 页面都会 getCurrentAdmin →
 * getAdminSession = 1 条三表 JOIN + 角色权限/角色两条点查（每次≈30-60 行读）。
 * 管理后台一次页面加载会并行发出多个请求，10s 进程内 memo 把爆发收敛为一次；
 * 登出/角色权限/用户变更立即失效（见各写路径 invalidateAdminSessionMemos）。
 */
const ADMIN_SESSION_CACHE_MS = 10_000;
const ADMIN_SESSION_MEMO_PREFIX = "admin-session:";

function invalidateAdminSessionMemos(): void {
  invalidateMemoByPrefix(ADMIN_SESSION_MEMO_PREFIX);
}

export const RequestStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  EXPIRED: "expired",
} as const;

export interface JoinRequestRow {
  id: bigint;
  userId: bigint;
  chatId: bigint;
  username: string | null;
  firstName: string;
  lastName: string | null;
  verificationToken: string;
  status: string;
  requestTime: Date;
  processedTime: Date | null;
  adminId: bigint | null;
  verificationCompleted: boolean;
  requestType: string;
}

export interface VerificationSessionRow {
  id: bigint;
  token: string;
  userId: bigint;
  chatId: bigint;
  captchaCompleted: boolean;
  captchaResponse: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdTime: Date;
  completedTime: Date | null;
  expiresAt: Date;
  method: string;
  attempts: number;
  /** v1.1.7 code_self 方式：机器人自生成、用户需回输的入群验证码（明文，与 verify_codes 卡密表同安全级别）；其他方式为 NULL */
  expectedCode: string | null;
  /**
   * v2.0.5 群内验证模式：验证提示消息在群内的 message_id（群内发送成功后回写）。
   * 验证通过/失败/超时后用于删除该消息，保持群内整洁；私聊模式恒为 NULL。
   */
  promptMessageId: number | null;
  /**
   * 会话创建时锁定的验证方式库 id（verification_sessions.method_id）：
   * 会话是不可篡改的验证凭据 —— 校验时按会话记录的方式执行，
   * 管理端事后改配置不影响进行中的会话。旧会话（列添加前创建）为 NULL。
   */
  methodId: bigint | null;
  /** 会话创建时锁定的最大尝试次数（bot 级覆盖解析结果）；旧会话为 NULL（回退 3） */
  maxAttempts: number | null;
}

export interface VerificationStats {
  total_requests: number;
  approved: number;
  rejected: number;
  pending: number;
  expired: number;
  approval_rate: number;
}

export interface GlobalVerificationStats extends VerificationStats {
  today_total: number;
  today_approved: number;
  today_approval_rate: number;
}

export interface CreateJoinRequestInput {
  userId: bigint;
  chatId: bigint;
  username: string | null;
  firstName: string;
  lastName: string | null;
  verificationToken: string;
  requestType?: string;
  /** Telegram chat_join_request.date；重复投递保持相同时间，真实重新申请时间更新。 */
  requestTime?: Date;
}

export interface RoleRow {
  id: bigint;
  code: string;
  name: string;
  description: string | null;
  isBuiltin: boolean;
  createdTime: Date;
}

export interface PermissionRow {
  id: bigint;
  code: string;
  name: string;
  description: string | null;
  sortOrder: number;
}

export interface AdminUserRow {
  id: bigint;
  username: string;
  passwordHash: string;
  displayName: string | null;
  roleId: bigint;
  status: string;
  createdTime: Date;
  lastLoginTime: Date | null;
}

export interface AdminSessionContext {
  session: {
    id: bigint;
    userId: bigint;
    tokenHash: string;
    expiresAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
  };
  user: AdminUserRow & { roleName: string; roleCode: string };
  permissions: string[];
}

export interface MenuRow {
  id: bigint;
  parentId: bigint;
  title: string;
  path: string;
  icon: string | null;
  sortOrder: number;
  visible: boolean;
  permissionCode: string | null;
  status: number;
  createdTime: Date;
  updatedTime: Date;
}

export interface GroupSettingsRow {
  chatId: bigint;
  chatTitle: string | null;
  method: string;
  methodId: bigint | null;
  timeoutSeconds: number;
  maxAttempts: number;
  /** v3.0.2：NULL = 未配置（运行时回落产品默认值）；空串 = 显式不发送 */
  promptText: string | null;
  successText: string | null;
  failureText: string | null;
  enabled: boolean;
  /** 加群验证隐私模式：开启时验证码必须回复机器人的验证问题（stateless-question，兼容 Telegram 隐私模式）；关闭时任意文本消息均可触发校验 */
  privacyMode: boolean;
  /** 加群需要管理员审核（v1.1.9，对应 TG APP 群设置的「审批新成员」）：Bot API 无远程开关，本字段控制本系统生成的部署链接语义与直连入群防线 */
  requireApproval: boolean;
  /**
   * 加群验证渠道（v2.0.5）：
   * - "group"（默认）：群内验证 —— 用户先进群（入群申请自动批准），机器人在群内发送
   *   验证消息（验证码走网页输入/按钮点选，输入内容其他成员不可见），验证通过前禁言；
   * - "dm"：私聊验证（v1.1.3 旧行为）—— 验证提示/结果全部私聊发送，群内零消息。
   */
  verificationChannel: "group" | "dm" | "auto";
  /**
   * 直连入群踢出开关（v2.0.7，默认 false）：通过公开邀请链接/被拉入群的「已有用户」
   * （join_requests.request_type = direct）验证未通过（尝试次数用尽）或超时未验证时，
   * 是否自动移出群组。
   * - false（默认）：保留在群内 —— 仅失效会话/申请 + 清理群内验证提示，禁言随
   *   until_date 到期自动解除，用户不被移出；
   * - true：旧行为（v1.1.3 直连入群防线），超时/失败踢出（ban+unban，可重新申请）。
   * 入群申请链接用户（request_type = telegram）不受本开关影响，维持既有踢出/拒绝行为。
   */
  kickDirectJoins: boolean;
  /**
   * 群内回复输码快速验证（v2.1.5，默认 false）：仅群内验证渠道且方式为
   * code_self/code_api 时生效。
   * - false（默认）：隐私红线 —— 群内输码只发生在验证网页（URL 按钮）或 4 选 1
   *   callback 按钮里，输入内容其他成员不可见；
   * - true：群内发送 force_reply 验证提示（送达即自动聚焦输入框进入回复态），用户
   *   回复输码（code_self 提示内直接展示一次性验证码，短暂可见）；验证结束/失败后
   *   机器人自动删除验证提示与验证码消息（需机器人具备「删除消息」管理员权限）。
   */
  replyCodeInGroup: boolean;
  /**
   * 加群验证机器人指定（v2.3，群组信息弹窗「自动审核机器人」下拉）：
   * - NULL = 手动审核：chat_join_request 只落库记录，不自动验证、不自动审批；
   * - 指定 bot id = 只有该机器人响应 chat_join_request 走自动验证
   *   （其 bots.config.joinVerify 必须同时开启且已选验证方式），
   *   其他管理员机器人即使开启了加群验证也忽略 —— 杜绝多机器人竞态。
   */
  joinVerifyBotId: bigint | null;
  /**
   * 群组私有申请处理方式（v3.0.3 拆分）:
   * - "group" = 群内验证（申请先批准进群，群内验证网页输码）；
   * - "dm" = 私聊验证（验证提示私聊发送，私聊输码通过后批准）；
   * - "direct" = 直接通过申请；
   * - "verify" = v2.3.5 历史值（拆分前「验证码验证后通过」，运行时按渠道旧语义）；
   * - null = 未显式保存，回退机器人级默认。
   */
  joinVerifyMode: "verify" | "direct" | "group" | "dm" | null;
  /** 群组私有验证方式库 ID */
  joinVerifyMethodId: bigint | null;
  /** v2.3 聊天类型（group/supergroup/channel，运行时事件登记；旧数据/未登记为 NULL=未知） */
  chatType: string | null;
  createdTime: Date;
  updatedTime: Date;
}

export interface VerificationMethodRow {
  id: bigint;
  name: string;
  type: string;
  config: string;
  enabled: boolean;
  createdTime: Date;
  updatedTime: Date;
}

export interface OperationLogRow {
  id: bigint;
  adminId: bigint | null;
  adminUsername: string | null;
  action: string;
  target: string | null;
  detail: string | null;
  ipAddress: string | null;
  createdTime: Date;
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(Math.trunc(value));
  if (typeof value === "string") return value === "" ? 0n : BigInt(value);
  return 0n;
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") return value === "" ? 0 : Number(value);
  return 0;
}

function toBoolean(value: unknown): boolean {
  return value === 1 || value === 1n || value === true || value === "1";
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string") return new Date(value.includes("T") ? value : value.replace(" ", "T") + (value.endsWith("Z") ? "" : "Z"));
  if (typeof value === "number") return new Date(value);
  return new Date();
}

function toDateOrNull(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return toDate(value);
}

function toBigIntOrNull(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  return toBigInt(value);
}

function dateText(date: Date): string {
  return date.toISOString();
}

function mapJoinRequest(row: Record<string, unknown>): JoinRequestRow {
  return {
    id: toBigInt(row.id),
    userId: toBigInt(row.user_id),
    chatId: toBigInt(row.chat_id),
    username: (row.username as string | null) ?? null,
    firstName: (row.first_name as string) ?? "",
    lastName: (row.last_name as string | null) ?? null,
    verificationToken: row.verification_token as string,
    status: row.status as string,
    requestTime: toDate(row.request_time),
    processedTime: toDateOrNull(row.processed_time),
    adminId: toBigIntOrNull(row.admin_id),
    verificationCompleted: toBoolean(row.verification_completed),
    requestType: (row.request_type as string) ?? "telegram",
  };
}

function mapSession(row: Record<string, unknown>): VerificationSessionRow {
  return {
    id: toBigInt(row.id),
    token: row.token as string,
    userId: toBigInt(row.user_id),
    chatId: toBigInt(row.chat_id),
    captchaCompleted: toBoolean(row.captcha_completed),
    captchaResponse: (row.captcha_response as string | null) ?? null,
    ipAddress: (row.ip_address as string | null) ?? null,
    userAgent: (row.user_agent as string | null) ?? null,
    createdTime: toDate(row.created_time),
    completedTime: toDateOrNull(row.completed_time),
    expiresAt: toDate(row.expires_at),
    method: (row.method as string) ?? "captcha",
    attempts: toNumber(row.attempts ?? 0),
    expectedCode: (row.expected_code as string | null) ?? null,
    methodId: row.method_id === undefined || row.method_id === null || row.method_id === "" ? null : toBigIntOrNull(row.method_id),
    maxAttempts: row.max_attempts === undefined || row.max_attempts === null ? null : toNumber(row.max_attempts),
    promptMessageId:
      row.prompt_message_id === undefined || row.prompt_message_id === null
        ? null
        : toNumber(row.prompt_message_id),
  };
}

export async function createJoinRequest(
  input: CreateJoinRequestInput,
): Promise<JoinRequestRow | null> {
  const userId = Number(input.userId);
  const chatId = Number(input.chatId);
  const requestType = input.requestType ?? "telegram";
  try {
    const existing = await queryOne<Record<string, unknown>>(
      `SELECT id, verification_token FROM join_requests
       WHERE user_id = ? AND chat_id = ? AND status = ?
       ORDER BY request_time DESC LIMIT 1`,
      [userId, chatId, RequestStatus.PENDING],
    );

    if (existing) {
      await executeRun(
        `UPDATE verification_sessions SET expires_at = ? WHERE token = ? AND captcha_completed = 0`,
        [dateText(new Date()), existing.verification_token as string],
      );
      const result = await executeRun(
        `UPDATE join_requests
         SET verification_token = ?, request_type = ?, request_time = ?,
             verification_completed = 0, processed_time = NULL, admin_id = NULL
         WHERE id = ?`,
        [
          input.verificationToken,
          requestType,
          dateText(input.requestTime ?? new Date()),
          Number(existing.id),
        ],
      );
      if (result.changes !== 1) return null;
      return await getJoinRequestByToken(input.verificationToken);
    }

    const result = await executeRun(
      `INSERT INTO join_requests
         (user_id, chat_id, username, first_name, last_name, verification_token, status, request_time, verification_completed, request_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        userId,
        chatId,
        input.username,
        input.firstName,
        input.lastName,
        input.verificationToken,
        RequestStatus.PENDING,
        dateText(input.requestTime ?? new Date()),
        requestType,
      ],
    );
    if (result.changes !== 1) return null;
    return await getJoinRequestByToken(input.verificationToken);
  } catch (error) {
    console.error("Error creating join request:", error);
    return null;
  }
}

export async function createVerificationSession(input: {
  token: string;
  userId: bigint;
  chatId: bigint;
  expiresAt: Date;
  method?: string;
  /** v1.1.7 code_self：机器人自生成的入群验证码，随会话落库，输入时本地比对 */
  expectedCode?: string | null;
  /** 会话锁定的验证方式库 id（机器人加群验证配置解析结果；校验按会话记录执行） */
  methodId?: bigint | null;
  /** 会话锁定的最大尝试次数（bot 级覆盖解析结果） */
  maxAttempts?: number | null;
}): Promise<VerificationSessionRow | null> {
  await ensureAppSchema();
  try {
    await executeRun(
      `UPDATE verification_sessions SET expires_at = ? WHERE token = ? AND captcha_completed = 0`,
      [dateText(new Date()), input.token],
    );
    const result = await executeRun(
      `INSERT INTO verification_sessions
         (token, user_id, chat_id, captcha_completed, created_time, expires_at, method, attempts, expected_code, method_id, max_attempts)
       VALUES (?, ?, ?, 0, ?, ?, ?, 0, ?, ?, ?)`,
      [
        input.token,
        Number(input.userId),
        Number(input.chatId),
        dateText(new Date()),
        dateText(input.expiresAt),
        input.method ?? "captcha",
        input.expectedCode ?? null,
        input.methodId === undefined || input.methodId === null ? null : Number(input.methodId),
        input.maxAttempts === undefined || input.maxAttempts === null ? null : Math.trunc(input.maxAttempts),
      ],
    );
    if (result.changes !== 1) return null;
    return await getVerificationSession(input.token);
  } catch (error) {
    console.error("Error creating verification session:", error);
    return null;
  }
}

export async function getVerificationSession(
  token: string,
): Promise<VerificationSessionRow | null> {
  await ensureAppSchema();
  try {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT * FROM verification_sessions WHERE token = ?`,
      [token],
    );
    return row ? mapSession(row) : null;
  } catch (error) {
    console.error("Error getting verification session:", error);
    return null;
  }
}

export function isSessionExpired(session: VerificationSessionRow): boolean {
  return new Date() > session.expiresAt;
}

export async function completeVerification(input: {
  token: string;
  captchaResponse: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<boolean> {
  const { token, captchaResponse, ipAddress, userAgent } = input;
  try {
    const result = await executeRun(
      `UPDATE verification_sessions
       SET captcha_completed = 1, captcha_response = ?, ip_address = ?, user_agent = ?, completed_time = ?
       WHERE token = ? AND captcha_completed = 0 AND expires_at > ?`,
      [
        captchaResponse,
        ipAddress ?? null,
        userAgent ?? null,
        dateText(new Date()),
        token,
        dateText(new Date()),
      ],
    );

    if (result.changes !== 1) {
      console.warn(
        `Verification session already completed or expired: ${token.slice(0, 8)}...`,
      );
      return false;
    }

    await executeRun(
      `UPDATE join_requests SET verification_completed = 1 WHERE verification_token = ?`,
      [token],
    );
    return true;
  } catch (error) {
    console.error("Error completing verification:", error);
    return false;
  }
}

export async function incrementSessionAttempts(token: string): Promise<number> {
  await executeRun(
    `UPDATE verification_sessions SET attempts = attempts + 1 WHERE token = ?`,
    [token],
  );
  const session = await getVerificationSession(token);
  return session ? session.attempts : 0;
}

export async function expireVerificationSession(token: string): Promise<void> {
  await executeRun(
    `UPDATE verification_sessions SET expires_at = ? WHERE token = ? AND captcha_completed = 0`,
    [dateText(new Date()), token],
  );
}

export async function approveJoinRequest(
  token: string,
  adminId?: bigint | null,
): Promise<boolean> {
  try {
    await executeRun(
      `UPDATE join_requests
       SET status = ?, processed_time = ?, admin_id = ?
       WHERE verification_token = ?`,
      [RequestStatus.APPROVED, dateText(new Date()), adminId === undefined || adminId === null ? null : Number(adminId), token],
    );
    return true;
  } catch (error) {
    console.error("Error approving join request:", error);
    return false;
  }
}

export async function rejectJoinRequest(
  token: string,
  adminId?: bigint | null,
): Promise<boolean> {
  try {
    await executeRun(
      `UPDATE join_requests
       SET status = ?, processed_time = ?, admin_id = ?
       WHERE verification_token = ?`,
      [RequestStatus.REJECTED, dateText(new Date()), adminId === undefined || adminId === null ? null : Number(adminId), token],
    );
    return true;
  } catch (error) {
    console.error("Error rejecting join request:", error);
    return false;
  }
}

export async function getJoinRequestByToken(
  token: string,
): Promise<JoinRequestRow | null> {
  try {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT * FROM join_requests WHERE verification_token = ?`,
      [token],
    );
    return row ? mapJoinRequest(row) : null;
  } catch (error) {
    console.error("Error getting join request:", error);
    return null;
  }
}

export async function getPendingRequests(
  chatId: bigint,
  limit = 50,
): Promise<JoinRequestRow[]> {
  try {
    const rows = await queryAll<Record<string, unknown>>(
      `SELECT * FROM join_requests WHERE chat_id = ? AND status = ?
       ORDER BY request_time DESC LIMIT ?`,
      [Number(chatId), RequestStatus.PENDING, limit],
    );
    return rows.map(mapJoinRequest);
  } catch (error) {
    console.error("Error getting pending requests:", error);
    return [];
  }
}

function buildStatusStats(
  rows: { status: string; count: number }[],
): Pick<VerificationStats, "total_requests" | "approved" | "rejected" | "pending" | "expired"> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    counts[row.status] = row.count;
  }

  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return {
    total_requests: total,
    approved: counts[RequestStatus.APPROVED] ?? 0,
    rejected: counts[RequestStatus.REJECTED] ?? 0,
    pending: counts[RequestStatus.PENDING] ?? 0,
    expired: counts[RequestStatus.EXPIRED] ?? 0,
  };
}

async function groupStatusCounts(where?: string, params: SqlParam[] = []) {
  const sql = `SELECT status, COUNT(id) AS count FROM join_requests ${
    where ? `WHERE ${where}` : ""
  } GROUP BY status`;
  const rows = await queryAll<{ status: string; count: number }>(sql, params);
  return rows.map((row) => ({
    status: String(row.status),
    count: toNumber(row.count),
  }));
}

export async function getVerificationStats(
  chatId: bigint,
): Promise<VerificationStats> {
  try {
    const grouped = await groupStatusCounts("chat_id = ?", [Number(chatId)]);
    const base = buildStatusStats(grouped);
    return {
      ...base,
      approval_rate:
        base.total_requests > 0 ? (base.approved / base.total_requests) * 100 : 0,
    };
  } catch (error) {
    console.error("Error getting verification stats:", error);
    return {
      total_requests: 0,
      approved: 0,
      rejected: 0,
      pending: 0,
      expired: 0,
      approval_rate: 0,
    };
  }
}

export async function getGlobalStats(): Promise<GlobalVerificationStats | null> {
  try {
    const grouped = await groupStatusCounts();

    const now = new Date();
    const todayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const todayEnd = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);

    const todayGrouped = await groupStatusCounts("request_time >= ? AND request_time < ?", [
      dateText(todayStart),
      dateText(todayEnd),
    ]);

    const base = buildStatusStats(grouped);
    const today = buildStatusStats(todayGrouped);

    return {
      ...base,
      approval_rate:
        base.total_requests > 0 ? (base.approved / base.total_requests) * 100 : 0,
      today_total: today.total_requests,
      today_approved: today.approved,
      today_approval_rate:
        today.total_requests > 0 ? (today.approved / today.total_requests) * 100 : 0,
    };
  } catch (error) {
    console.error("Error getting global stats:", error);
    return null;
  }
}

export async function cleanupExpiredSessions(): Promise<ExpiredSessionTarget[]> {
  try {
    const nowIso = dateText(new Date());
    // v1.1.4 修复①：只取最近过期的一批（新→旧，LIMIT 400），IN 列表恒有界。
    // 会话行不做「已处理」标记（无状态列），30 天保留期内始终会被扫出——
    // 若不设批次上限，生产环境积压会撑爆 SQLite 999 绑定变量上限，
    // 整个清理循环（含新过期会话的处理）随之整体失效。
    // 取新弃旧：新过期会话必须及时处理；极老的积压行仅停留 pending（无功能影响，
    // 验证判定以 isSessionExpired 为准），由 purgeStaleRecords 的修复②保证其状态合法性。
    // v2.0.6 D1 优化：expires_at 索引（idx_verification_sessions_expires）使本查询
    // 从全表扫描变为索引范围扫描（无过期会话时读行 ≈ 0）。
    const expiredSessions = await queryAll<{ token: string }>(
      `SELECT token FROM verification_sessions
       WHERE expires_at < ? AND captcha_completed = 0
       ORDER BY expires_at DESC LIMIT 400`,
      [nowIso],
    );
    const tokens = expiredSessions.map((row) => row.token);

    if (tokens.length === 0) {
      // v2.0.6 D1 优化：无过期会话时直接返回 —— 历史 v1.1.4 修复②的脏状态修复
      // UPDATE（join_requests 全表扫描）移入 purgeStaleRecords（每日一次），
      // 不再随清理循环每 60s 扫一遍 join_requests（1440 次/天 × 全表行数）。
      return [];
    }

    const placeholders = tokens.map(() => "?").join(", ");
    const pendingRequests = await queryAll<{
      chat_id: number;
      user_id: number;
      request_type: string;
      verification_token: string;
    }>(
      `SELECT chat_id, user_id, request_type, verification_token FROM join_requests
       WHERE verification_token IN (${placeholders}) AND status = ?`,
      [...tokens, RequestStatus.PENDING],
    );

    // telegram = 需拒绝 Telegram 侧加群申请；direct = 直连入群，需踢出未验证成员；
    // simulator 等其他类型不动作（与既有行为一致）。
    // v2.0.5：target 携带 token —— 群内验证模式超时踢人前需按 token 删除群内验证提示消息。
    const toProcess: ExpiredSessionTarget[] = pendingRequests
      .filter((row) => Number(row.chat_id) !== 0)
      .filter((row) => row.request_type === "telegram" || row.request_type === "direct")
      .map((row) => ({
        chatId: toBigInt(row.chat_id),
        userId: toBigInt(row.user_id),
        requestType: row.request_type,
        token: row.verification_token,
      }));

    // v1.1.4 修复③（原 bug 本体）：占位符顺序为 SET status=? / IN(...)/ AND status=?，
    // 绑定数组必须一一对应为 [EXPIRED, ...tokens, PENDING]。旧实现
    // [...tokens, EXPIRED, PENDING] 把 tokens[0] 写进 status、IN 列表整体右移——
    // 单 token 轮次 WHERE 永不匹配（目标每 60s 重复通知），多 token 轮次则把
    // token 串写入 status（数据污染）。修复后本批 pending 申请一次性置为 expired，
    // 下一轮 target SELECT（要求 status=pending）不再命中，通知严格一次性。
    await executeRun(
      `UPDATE join_requests SET status = ? WHERE verification_token IN (${placeholders}) AND status = ?`,
      [RequestStatus.EXPIRED, ...tokens, RequestStatus.PENDING],
    );

    return toProcess;
  } catch (error) {
    console.error("Error cleaning up expired sessions:", error);
    return [];
  }
}

/** 过期会话的后续动作目标（v1.1.3：携带申请类型，direct 类型需踢出未验证成员；v2.0.5：携带 token，群内模式超时需删群内验证提示消息） */
export interface ExpiredSessionTarget {
  chatId: bigint;
  userId: bigint;
  requestType: string;
  /** 关联验证会话 token（v2.0.5） */
  token: string;
}

/**
 * 用户离开群组时清理其未完成的验证任务（v1.1.3，直连入群防线配套）：
 * 将该用户在该群组的未完成 code_api/captcha 会话置为已过期，
 * 并把关联的 pending 加群申请置为 rejected，避免悬挂任务在 /start 重发提示。
 */
export async function expirePendingSessionsForUserChat(
  userId: bigint,
  chatId: bigint,
): Promise<boolean> {
  try {
    const nowIso = dateText(new Date());
    const rows = await queryAll<{ token: string }>(
      `SELECT s.token AS token FROM verification_sessions s
       JOIN join_requests j ON j.verification_token = s.token
       WHERE s.user_id = ? AND s.chat_id = ? AND s.captcha_completed = 0 AND s.expires_at > ?
         AND j.status = ?`,
      [Number(userId), Number(chatId), nowIso, RequestStatus.PENDING],
    );
    if (rows.length === 0) {
      return false;
    }
    for (const row of rows) {
      await expireVerificationSession(row.token);
      await rejectJoinRequest(row.token);
    }
    return true;
  } catch (error) {
    console.error("Error expiring pending sessions for user/chat:", error);
    return false;
  }
}

/**
 * 超级群/频道 chat_id 判定（v2.0.12）：Telegram 现行规则下 supergroup/channel 的
 * chat_id 形如 -100xxxxxxxxxx（绝对值 ≥ 1e12）；基础群（basic group）绝对值更小。
 * 基础群不支持 creates_join_request 邀请链接与 chat_join_request 事件。
 */
export function isSuperGroupChatId(chatId?: bigint | number | string | null): boolean {
  if (chatId === null || chatId === undefined) return false;
  try {
    return BigInt(chatId) <= -1000000000000n;
  } catch {
    return false;
  }
}

/**
 * 验证渠道判定（v2.0.12 三态）：
 * - "group" 群内验证 / "dm" 私聊验证：显式配置直接生效；
 * - "auto"（默认，含未配置/历史空值）：按群组类型自动选择 ——
 *   超级群/频道（chat_id -100 前缀）→ 群内验证；基础群 → 私聊验证。
 *   背景：Telegram 官方限制 chat_join_request 仅超级群/频道可用，
 *   基础群只能走「直连入群 chat_member 补验证 + 私聊发码」路径。
 * chatId 未传且为 auto 时保守回落私聊（避免无群上下文时误发群内消息）。
 */
export function resolveVerificationChannel(
  settings: { verificationChannel?: "group" | "dm" | "auto" } | null | undefined,
  chatId?: bigint | number | string | null,
): "group" | "dm" {
  const configured = settings?.verificationChannel ?? "auto";
  if (configured === "group") return "group";
  if (configured === "dm") return "dm";
  return isSuperGroupChatId(chatId) ? "group" : "dm";
}

/**
 * 回写群内验证提示消息的 message_id（v2.0.5 群内验证模式）。
 * 验证提示在群内发送成功后调用；验证通过/失败/超时后按该 id 删除消息。
 */
export async function setSessionPromptMessage(
  token: string,
  messageId: number | null,
): Promise<void> {
  try {
    await executeRun(
      `UPDATE verification_sessions SET prompt_message_id = ? WHERE token = ?`,
      [messageId === null ? null : Number(messageId), token],
    );
  } catch (error) {
    console.error("Error setting session prompt message id:", error);
  }
}

/**
 * 查询用户在群组内当前未完成的验证会话（未过期且加群申请仍 pending）。
 * v2.0.5 幂等守卫：入群申请批准后的 chat_member 事件、重复的加群事件
 * 不再重复创建会话/重复发送群内验证提示。
 */
export async function getPendingSessionForUserChat(
  userId: bigint,
  chatId: bigint,
  requestDate?: Date,
): Promise<VerificationSessionRow | null> {
  await ensureAppSchema();
  try {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT s.*, j.request_time AS join_request_time FROM verification_sessions s
       JOIN join_requests j ON j.verification_token = s.token
       WHERE s.user_id = ? AND s.chat_id = ? AND s.captcha_completed = 0 AND s.expires_at > ?
         AND j.status = ?
       ORDER BY s.created_time DESC LIMIT 1`,
      [Number(userId), Number(chatId), dateText(new Date()), RequestStatus.PENDING],
    );
    if (!row) return null;
    // Telegram 重投同一个 chat_join_request 时 date 不变，应复用原会话；
    // 用户后来重新申请时 date 晚于旧会话创建时间，必须视为新申请并重置 attempts。
    if (requestDate && new Date(String(row.join_request_time)).getTime() < requestDate.getTime()) {
      return null;
    }
    return mapSession(row);
  } catch (error) {
    console.error("Error getting pending session for user/chat:", error);
    return null;
  }
}

/**
 * v2.1.5 加群验证引导幂等守卫（私聊/群内两渠道共用）：
 * 判定该用户在该群是否处于「批准后事件风暴窗口」——加群申请已批准且批准发生在
 * 近 15 分钟内。覆盖两类重复事件，均不再重复发起验证/重发验证提示：
 * 1. webhook 迟到重投递：首次 chat_join_request 已处理完毕（申请已批准、会话已完成）
 *    后，Telegram 侧重试投递同一事件 —— 此时 pending 守卫（getPendingSessionForUserChat）
 *    已查不到未完成会话，必须靠本守卫拦住「通过后又重复发送验证消息」（2026-11-08 线上实证）；
 * 2. 批准后的 chat_member 抖动/重复投递（个别场景 via_join_request 标志缺失时，
 *    直连入群防线会把已批准成员误判为直连入群再补一次验证）。
 *
 * 15 分钟窗口语义：批准后短时间内的关联事件全部视为重复投递；窗口外（用户退群后
 * 重新申请、被移出后再次入群等真实二次入群）不受影响，正常走完整验证流程。
 */
export async function wasRecentlyApprovedForUserChat(
  userId: bigint,
  chatId: bigint,
  windowSeconds = 900,
  requestDate?: Date,
): Promise<boolean> {
  try {
    const cutoff = dateText(new Date(Date.now() - windowSeconds * 1000));
    const row = await queryOne<{ count: number }>(
      `SELECT COUNT(id) AS count FROM join_requests
       WHERE user_id = ? AND chat_id = ? AND status = ?
         AND processed_time IS NOT NULL AND processed_time > ?
         AND (? IS NULL OR processed_time >= ?)`,
      [
        Number(userId), Number(chatId), RequestStatus.APPROVED, cutoff,
        requestDate ? dateText(requestDate) : null,
        requestDate ? dateText(requestDate) : null,
      ],
    );
    return toNumber(row?.count ?? 0) > 0;
  } catch (error) {
    console.error("Error checking recently approved join request:", error);
    return false;
  }
}

export async function purgeStaleRecords(
  retentionDays = 30,
): Promise<{
  sessions: number;
  join_requests: number;
}> {
  try {
    const cutoff = dateText(new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000));

    const sessions = await executeRun(
      `DELETE FROM verification_sessions WHERE created_time < ?`,
      [cutoff],
    );
    const joinRequests = await executeRun(
      `DELETE FROM join_requests WHERE request_time < ?`,
      [cutoff],
    );

    // v1.1.4 修复②（历史脏数据自愈）：旧版清理 UPDATE 绑定参数整体错位，把
    // tokens[0]（某个过期会话的 32 位 token）写进了 join_requests.status
    // （2026-11-03 实证：id=18/20 status 变成 qHOhAQOD… 串）。凡不属于
    // 合法状态枚举的行都是该 bug 的确定性产物——对应会话必然已过期未完成，
    // 统一修复为 expired。幂等。
    // v2.0.6 D1 优化：本修复 UPDATE 从 cleanupExpiredSessions（每 60s 全表扫描
    // join_requests × 1440 次/天）移入本函数（每日一次），配合
    // idx_join_requests_status 索引扫描成本可控。
    await executeRun(
      `UPDATE join_requests SET status = ?
       WHERE status IS NOT NULL AND status NOT IN (?, ?, ?, ?)`,
      [
        RequestStatus.EXPIRED,
        RequestStatus.PENDING,
        RequestStatus.APPROVED,
        RequestStatus.REJECTED,
        RequestStatus.EXPIRED,
      ],
    );

    return { sessions: sessions.changes, join_requests: joinRequests.changes };
  } catch (error) {
    console.error("Error purging stale records:", error);
    return { sessions: 0, join_requests: 0 };
  }
}

export interface JoinRequestListFilters {
  status?: string;
  requestType?: string;
  chatId?: bigint;
  userId?: bigint;
  page?: number;
  pageSize?: number;
}

export async function listJoinRequests(
  filters: JoinRequestListFilters = {},
): Promise<{ rows: JoinRequestRow[]; total: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(5, filters.pageSize ?? 20));
  const conditions: string[] = [];
  const params: SqlParam[] = [];

  if (filters.status) {
    conditions.push("status = ?");
    params.push(filters.status);
  }
  if (filters.requestType) {
    conditions.push("request_type = ?");
    params.push(filters.requestType);
  }
  if (filters.chatId !== undefined) {
    conditions.push("chat_id = ?");
    params.push(Number(filters.chatId));
  }
  if (filters.userId !== undefined) {
    conditions.push("user_id = ?");
    params.push(Number(filters.userId));
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const totalRow = await queryOne<{ count: number }>(
    `SELECT COUNT(id) AS count FROM join_requests ${where}`,
    params,
  );
  const total = toNumber(totalRow?.count ?? 0);
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM join_requests ${where}
     ORDER BY request_time DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  return { rows: rows.map(mapJoinRequest), total };
}

/** 按群组统计待处理（pending）加群申请数：机器人测试页仿真屏群组列表的未读徽章数据源 */
export async function countPendingJoinRequestsByChat(): Promise<Map<string, number>> {
  const rows = await queryAll<{ chat_id: number | bigint; count: number }>(
    `SELECT chat_id, COUNT(id) AS count FROM join_requests
     WHERE status = 'pending'
     GROUP BY chat_id`,
  );
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(String(toBigInt(row.chat_id)), toNumber(row.count));
  }
  return map;
}

export interface PendingCodeContext {
  session: VerificationSessionRow;
  joinRequest: JoinRequestRow;
  settings: GroupSettingsRow | null;
}

export async function getPendingCodeContext(
  userId: bigint,
): Promise<PendingCodeContext | null> {
  await ensureAppSchema();
  // v1.1.7：同时接受 code_api（外部卡密 API）与 code_self（机器人自生成验证码）会话 ——
  // 两种方式的用户交互完全一致（私聊回复/输入验证码），仅校验方不同
  const sessionRow = await queryOne<Record<string, unknown>>(
    `SELECT * FROM verification_sessions
     WHERE user_id = ? AND method IN ('code_api', 'code_self') AND captcha_completed = 0 AND expires_at > ?
     ORDER BY created_time DESC LIMIT 1`,
    [Number(userId), dateText(new Date())],
  );
  if (!sessionRow) return null;
  const session = mapSession(sessionRow);
  const joinRequest = await getJoinRequestByToken(session.token);
  if (!joinRequest || joinRequest.status !== RequestStatus.PENDING) return null;
  const settings = await getGroupSettings(session.chatId);
  return { session, joinRequest, settings };
}

/** 用户最近一条验证会话及其加群申请（不限状态，v1.1.4） */
export interface LatestVerificationContext {
  session: VerificationSessionRow;
  joinRequest: JoinRequestRow;
}

/**
 * 查用户最近一次验证会话与关联加群申请（无论完成/失效/待验证）。
 * v1.1.4 供 stateless-question 路径使用：用户回复的是验证提示消息但没有
 * 待验证会话时，按最近会话状态给出「已完成 / 已失效」的明确反馈，绝不静默。
 */
export async function getLatestVerificationContext(
  userId: bigint,
): Promise<LatestVerificationContext | null> {
  const sessionRow = await queryOne<Record<string, unknown>>(
    `SELECT * FROM verification_sessions
     WHERE user_id = ?
     ORDER BY created_time DESC LIMIT 1`,
    [Number(userId)],
  );
  if (!sessionRow) return null;
  const session = mapSession(sessionRow);
  const joinRequest = await getJoinRequestByToken(session.token);
  if (!joinRequest) return null;
  return { session, joinRequest };
}

export interface RoleUpsertInput {
  code: string;
  name: string;
  description?: string | null;
}

function mapRole(row: Record<string, unknown>): RoleRow {
  return {
    id: toBigInt(row.id),
    code: row.code as string,
    name: row.name as string,
    description: (row.description as string | null) ?? null,
    isBuiltin: toBoolean(row.is_builtin),
    createdTime: toDate(row.created_time),
  };
}

function mapPermission(row: Record<string, unknown>): PermissionRow {
  return {
    id: toBigInt(row.id),
    code: row.code as string,
    name: row.name as string,
    description: (row.description as string | null) ?? null,
    sortOrder: toNumber(row.sort_order ?? 0),
  };
}

function mapAdminUser(row: Record<string, unknown>): AdminUserRow {
  return {
    id: toBigInt(row.id),
    username: row.username as string,
    passwordHash: row.password_hash as string,
    displayName: (row.display_name as string | null) ?? null,
    roleId: toBigInt(row.role_id),
    status: row.status as string,
    createdTime: toDate(row.created_time),
    lastLoginTime: toDateOrNull(row.last_login_time),
  };
}

function mapMenu(row: Record<string, unknown>): MenuRow {
  return {
    id: toBigInt(row.id),
    parentId: toBigInt(row.parent_id ?? 0),
    title: row.title as string,
    path: row.path as string,
    icon: (row.icon as string | null) ?? null,
    sortOrder: toNumber(row.sort_order ?? 0),
    visible: toBoolean(row.visible),
    permissionCode: (row.permission_code as string | null) ?? null,
    status: toNumber(row.status ?? 1),
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

function mapGroupSettings(row: Record<string, unknown>): GroupSettingsRow {
  return {
    chatId: toBigInt(row.chat_id),
    chatTitle: (row.chat_title as string | null) ?? null,
    method: row.method as string,
    methodId: toBigIntOrNull(row.method_id),
    timeoutSeconds: toNumber(row.timeout_seconds ?? 300),
    maxAttempts: toNumber(row.max_attempts ?? 3),
    // v3.0.3：三段验证文案 NULL = 未配置（运行时回落产品默认值）；显式空串 =
    // 用户选择「为空就不发送」（运行时判空跳过），不再回落默认值。
    // 旧默认值「请回复本消息并输入验证码完成验证」归一为 NULL —— 老群组自动
    // 升级为合并了输码引导的新默认文案（DEFAULT_GROUP_PROMPT_TEXT），用户无感。
    promptText:
      row.prompt_text === undefined || row.prompt_text === null || row.prompt_text === LEGACY_GROUP_PROMPT_TEXT
        ? null
        : String(row.prompt_text),
    successText: row.success_text === undefined || row.success_text === null ? null : String(row.success_text),
    failureText: row.failure_text === undefined || row.failure_text === null ? null : String(row.failure_text),
    enabled: toBoolean(row.enabled),
    privacyMode: row.privacy_mode === undefined ? true : toBoolean(row.privacy_mode),
    requireApproval: row.require_approval === undefined ? false : toBoolean(row.require_approval),
    // v2.0.12 三态渠道：dm/group 显式值原样保留，列缺失/空/未知值 → auto（按群类型自动）
    verificationChannel:
      row.verification_channel === "group"
        ? "group"
        : row.verification_channel === "dm"
          ? "dm"
          : "auto",
    // v2.0.7 直连入群踢出开关：列缺失/值为空 → 默认 false（不踢出已有用户）
    kickDirectJoins: row.kick_direct_joins === undefined ? false : toBoolean(row.kick_direct_joins),
    // v2.1.5 群内回复输码开关：列缺失/值为空 → 默认 false（维持隐私红线）
    replyCodeInGroup: row.reply_code_in_group === undefined ? false : toBoolean(row.reply_code_in_group),
    // v2.3 加群验证机器人指定：列缺失/空 → null（手动审核）
    joinVerifyBotId: row.join_verify_bot_id === undefined || row.join_verify_bot_id === null || row.join_verify_bot_id === "" ? null : toBigIntOrNull(row.join_verify_bot_id),
    joinVerifyMode:
      row.join_verify_mode === "direct"
        ? "direct"
        : row.join_verify_mode === "verify"
          ? "verify"
          : row.join_verify_mode === "group"
            ? "group"
            : row.join_verify_mode === "dm"
              ? "dm"
              : null,
    joinVerifyMethodId: row.join_verify_method_id === undefined || row.join_verify_method_id === null || row.join_verify_method_id === "" ? null : toBigIntOrNull(row.join_verify_method_id),
    // v2.3.5 群组策略列：NULL 表示历史群组尚未显式选择，兼容旧机器人默认值；
    // 聊天类型：运行时事件登记（group/supergroup/channel）；未登记 = NULL
    chatType: (row.chat_type as string | null) ?? null,
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

function mapVerificationMethod(row: Record<string, unknown>): VerificationMethodRow {
  return {
    id: toBigInt(row.id),
    name: row.name as string,
    type: row.type as string,
    config: (row.config as string) ?? "{}",
    enabled: toBoolean(row.enabled),
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

export async function listPermissions(): Promise<PermissionRow[]> {
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM permissions ORDER BY sort_order, code`,
  );
  return rows.map(mapPermission);
}

export async function listRoles(): Promise<RoleRow[]> {
  const rows = await queryAll<Record<string, unknown>>(`SELECT * FROM roles ORDER BY id`);
  return rows.map(mapRole);
}

export async function getRole(id: bigint): Promise<RoleRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM roles WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapRole(row) : null;
}

export async function createRole(input: RoleUpsertInput): Promise<RoleRow | null> {
  const result = await executeRun(
    `INSERT INTO roles (code, name, description, is_builtin) VALUES (?, ?, ?, 0)`,
    [input.code, input.name, input.description ?? null],
  );
  if (result.changes !== 1) return null;
  return getRole(BigInt(result.lastInsertRowid));
}

export async function updateRole(
  id: bigint,
  fields: { code?: string; name?: string; description?: string | null },
): Promise<RoleRow | null> {
  const sets: string[] = [];
  const params: SqlParam[] = [];
  if (fields.code !== undefined) {
    sets.push("code = ?");
    params.push(fields.code);
  }
  if (fields.name !== undefined) {
    sets.push("name = ?");
    params.push(fields.name);
  }
  if (fields.description !== undefined) {
    sets.push("description = ?");
    params.push(fields.description);
  }
  if (sets.length === 0) return getRole(id);
  params.push(Number(id));
  await executeRun(`UPDATE roles SET ${sets.join(", ")} WHERE id = ? AND is_builtin = 0`, params);
  invalidateAdminSessionMemos();
  return getRole(id);
}

export async function deleteRole(id: bigint): Promise<boolean> {
  const role = await getRole(id);
  if (!role || role.isBuiltin) return false;
  await executeRun(`DELETE FROM role_permissions WHERE role_id = ?`, [Number(id)]);
  await executeRun(`UPDATE admin_users SET role_id = 2 WHERE role_id = ?`, [Number(id)]);
  await executeRun(`DELETE FROM roles WHERE id = ?`, [Number(id)]);
  invalidateAdminSessionMemos();
  return true;
}

export async function getRolePermissionCodes(roleId: bigint): Promise<string[]> {
  const rows = await queryAll<{ code: string }>(
    `SELECT p.code FROM permissions p
     JOIN role_permissions rp ON rp.permission_id = p.id
     WHERE rp.role_id = ?`,
    [Number(roleId)],
  );
  return rows.map((row) => row.code);
}

export async function setRolePermissions(
  roleId: bigint,
  codes: string[],
): Promise<void> {
  await executeRun(`DELETE FROM role_permissions WHERE role_id = ?`, [Number(roleId)]);
  if (codes.length === 0) return;
  const placeholders = codes.map(() => "?").join(", ");
  const permissionRows = await queryAll<{ id: number }>(
    `SELECT id FROM permissions WHERE code IN (${placeholders})`,
    codes,
  );
  for (const row of permissionRows) {
    await executeRun(
      `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`,
      [Number(roleId), Number(row.id)],
    );
  }
  // v2.1.3：权限变更立即失效管理会话缓存（新权限不等待 10s memo 过期）
  invalidateAdminSessionMemos();
}

export async function listAdminUsers(): Promise<(AdminUserRow & { roleName: string; roleCode: string })[]> {
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT u.*, r.name AS role_name, r.code AS role_code
     FROM admin_users u LEFT JOIN roles r ON r.id = u.role_id
     ORDER BY u.id`,
  );
  return rows.map((row) => ({
    ...mapAdminUser(row),
    roleName: (row.role_name as string) ?? "",
    roleCode: (row.role_code as string) ?? "",
  }));
}

export async function getAdminUserByUsername(
  username: string,
): Promise<AdminUserRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM admin_users WHERE username = ?`,
    [username],
  );
  return row ? mapAdminUser(row) : null;
}

export async function getAdminUserById(id: bigint): Promise<AdminUserRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM admin_users WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapAdminUser(row) : null;
}

export async function createAdminUser(input: {
  username: string;
  passwordHash: string;
  displayName?: string | null;
  roleId: bigint;
}): Promise<AdminUserRow | null> {
  const result = await executeRun(
    `INSERT INTO admin_users (username, password_hash, display_name, role_id, status)
     VALUES (?, ?, ?, ?, 'active')`,
    [input.username, input.passwordHash, input.displayName ?? null, Number(input.roleId)],
  );
  if (result.changes !== 1) return null;
  return getAdminUserById(BigInt(result.lastInsertRowid));
}

export async function updateAdminUser(
  id: bigint,
  fields: {
    displayName?: string | null;
    roleId?: bigint;
    status?: string;
    passwordHash?: string;
  },
): Promise<AdminUserRow | null> {
  const sets: string[] = [];
  const params: SqlParam[] = [];
  if (fields.displayName !== undefined) {
    sets.push("display_name = ?");
    params.push(fields.displayName);
  }
  if (fields.roleId !== undefined) {
    sets.push("role_id = ?");
    params.push(Number(fields.roleId));
  }
  if (fields.status !== undefined) {
    sets.push("status = ?");
    params.push(fields.status);
  }
  if (fields.passwordHash !== undefined) {
    sets.push("password_hash = ?");
    params.push(fields.passwordHash);
  }
  if (sets.length > 0) {
    params.push(Number(id));
    await executeRun(`UPDATE admin_users SET ${sets.join(", ")} WHERE id = ?`, params);
    // v2.1.3：用户角色/状态变更立即失效管理会话缓存（禁用/降权不等 10s memo 过期）
    invalidateAdminSessionMemos();
  }
  return getAdminUserById(id);
}

export async function deleteAdminUser(id: bigint): Promise<boolean> {
  const user = await getAdminUserById(id);
  if (!user || user.username === "admin") return false;
  await executeRun(`DELETE FROM admin_sessions WHERE user_id = ?`, [Number(id)]);
  await executeRun(`DELETE FROM admin_users WHERE id = ?`, [Number(id)]);
  invalidateAdminSessionMemos();
  return true;
}

export async function touchAdminLogin(id: bigint): Promise<void> {
  await executeRun(`UPDATE admin_users SET last_login_time = ? WHERE id = ?`, [
    dateText(new Date()),
    Number(id),
  ]);
}

export async function createAdminSession(input: {
  userId: bigint;
  tokenHash: string;
  expiresAt: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<void> {
  await executeRun(
    `INSERT INTO admin_sessions (user_id, token_hash, expires_at, ip_address, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
    [
      Number(input.userId),
      input.tokenHash,
      dateText(input.expiresAt),
      input.ipAddress ?? null,
      input.userAgent ?? null,
    ],
  );
}

export async function getAdminSession(
  tokenHash: string,
): Promise<AdminSessionContext | null> {
  // v2.1.3 D1 读行额度优化：10s 进程内 memo —— 管理后台一次页面加载（RSC +
  // 多个 API 请求）此前每次都重复执行三表 JOIN + 权限点查；命中期间读行为 0。
  // 缓存 null（未登录/已过期）防反复打库；登出/角色/用户变更立即失效。
  return memoTtl<AdminSessionContext | null>(
    `${ADMIN_SESSION_MEMO_PREFIX}${tokenHash}`,
    ADMIN_SESSION_CACHE_MS,
    async () => loadAdminSession(tokenHash),
  );
}

async function loadAdminSession(tokenHash: string): Promise<AdminSessionContext | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT s.id AS session_id, s.user_id, s.token_hash, s.expires_at, s.ip_address, s.user_agent,
            u.id AS admin_id, u.username, u.password_hash, u.display_name, u.role_id, u.status,
            u.created_time AS user_created_time, u.last_login_time,
            r.name AS role_name, r.code AS role_code
     FROM admin_sessions s
     JOIN admin_users u ON u.id = s.user_id
     LEFT JOIN roles r ON r.id = u.role_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    [tokenHash, dateText(new Date())],
  );
  if (!row) return null;
  if (row.status !== "active") return null;
  const roleId = toBigInt(row.role_id);
  const [permissions, role] = await Promise.all([
    getRolePermissionCodes(roleId),
    getRole(roleId),
  ]);
  return {
    session: {
      id: toBigInt(row.session_id),
      userId: toBigInt(row.user_id),
      tokenHash: row.token_hash as string,
      expiresAt: toDate(row.expires_at),
      ipAddress: (row.ip_address as string | null) ?? null,
      userAgent: (row.user_agent as string | null) ?? null,
    },
    user: {
      ...mapAdminUser({
        id: row.admin_id,
        username: row.username,
        password_hash: row.password_hash,
        display_name: row.display_name,
        role_id: row.role_id,
        status: row.status,
        created_time: row.user_created_time,
        last_login_time: row.last_login_time,
      }),
      roleName: (row.role_name as string) ?? "",
      roleCode: (row.role_code as string) ?? "",
    },
    permissions: role?.isBuiltin ? permissions : permissions,
  };
}

export async function deleteAdminSession(tokenHash: string): Promise<void> {
  await executeRun(`DELETE FROM admin_sessions WHERE token_hash = ?`, [tokenHash]);
  invalidateMemo(`${ADMIN_SESSION_MEMO_PREFIX}${tokenHash}`);
}

export async function deleteExpiredAdminSessions(): Promise<number> {
  const result = await executeRun(
    `DELETE FROM admin_sessions WHERE expires_at < ?`,
    [dateText(new Date())],
  );
  return result.changes;
}

export async function listMenus(options?: {
  visibleOnly?: boolean;
}): Promise<MenuRow[]> {
  const conditions: string[] = ["status = 1"];
  if (options?.visibleOnly) conditions.push("visible = 1");
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM menus WHERE ${conditions.join(" AND ")} ORDER BY sort_order, id`,
  );
  return rows.map(mapMenu);
}

export async function getMenu(id: bigint): Promise<MenuRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM menus WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapMenu(row) : null;
}

export interface MenuUpsertInput {
  parentId?: bigint;
  title: string;
  path: string;
  icon?: string | null;
  sortOrder?: number;
  visible?: boolean;
  permissionCode?: string | null;
  status?: number;
}

export async function createMenu(input: MenuUpsertInput): Promise<MenuRow | null> {
  const result = await executeRun(
    `INSERT INTO menus (parent_id, title, path, icon, sort_order, visible, permission_code, status, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(input.parentId ?? 0),
      input.title,
      input.path,
      input.icon ?? null,
      input.sortOrder ?? 0,
      input.visible === false ? 0 : 1,
      input.permissionCode ?? null,
      input.status ?? 1,
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
  if (result.changes !== 1) return null;
  return getMenu(BigInt(result.lastInsertRowid));
}

export async function updateMenu(
  id: bigint,
  input: MenuUpsertInput,
): Promise<MenuRow | null> {
  await executeRun(
    `UPDATE menus
     SET parent_id = ?, title = ?, path = ?, icon = ?, sort_order = ?, visible = ?, permission_code = ?, status = ?, updated_time = ?
     WHERE id = ?`,
    [
      Number(input.parentId ?? 0),
      input.title,
      input.path,
      input.icon ?? null,
      input.sortOrder ?? 0,
      input.visible === false ? 0 : 1,
      input.permissionCode ?? null,
      input.status ?? 1,
      dateText(new Date()),
      Number(id),
    ],
  );
  return getMenu(id);
}

export async function deleteMenu(id: bigint): Promise<boolean> {
  // 递归收集整棵子树（菜单表中同时存在多层嵌套时也要全部删除，避免孤儿节点）
  const rows = await queryAll<{ id: number; parent_id: number }>(
    `SELECT id, parent_id FROM menus`,
  );
  const childrenMap = new Map<number, number[]>();
  for (const row of rows) {
    const bucket = childrenMap.get(row.parent_id) ?? [];
    bucket.push(row.id);
    childrenMap.set(row.parent_id, bucket);
  }
  const targets: number[] = [];
  const stack = [Number(id)];
  while (stack.length > 0) {
    const current = stack.pop() as number;
    targets.push(current);
    stack.push(...(childrenMap.get(current) ?? []));
  }
  const placeholders = targets.map(() => "?").join(", ");
  await executeRun(`DELETE FROM menus WHERE id IN (${placeholders})`, targets);
  return true;
}

const GROUP_SETTINGS_CACHE_KEY = "group-settings";
// v2.0.6：30s → 300s。写路径（upsertGroupSettings/deleteGroupSettings/验证方式变更）
// 已 invalidateCache（KV delete + 本 isolate memo 清理），变更最大延迟 = 其他 isolate 300s
// 追平 —— 群验证配置低频变更，完全可接受；读行成本却随 miss 率线性下降
// （cache miss = SELECT * FROM group_settings 全表）。
const GROUP_SETTINGS_CACHE_TTL_SECONDS = 300;

type GroupSettingsCache = Record<string, GroupSettingsRow | null>;

async function loadGroupSettingsCache(): Promise<GroupSettingsCache> {
  // v1.0.8 修复：v1.0.7 此处误传空 loader（async () => ({})），导致 getGroupSettings
  // 永远返回 null，真实群组验证流程无法读取 method/method_id 等配置。
  // 缓存层只存放 JSON 安全的原始行（bigint 日期等在读取时再映射）。
  const rawCache = await cachedJson<Record<string, Record<string, unknown>>>(
    GROUP_SETTINGS_CACHE_KEY,
    GROUP_SETTINGS_CACHE_TTL_SECONDS,
    async () => {
      const rows = await queryAll<Record<string, unknown>>(`SELECT * FROM group_settings`);
      const cache: Record<string, Record<string, unknown>> = {};
      for (const row of rows) {
        cache[String(row.chat_id)] = row;
      }
      return cache;
    },
  );
  const mapped: GroupSettingsCache = {};
  for (const [chatId, row] of Object.entries(rawCache)) {
    try {
      mapped[chatId] = mapGroupSettings(row);
    } catch {
      /* skip malformed cached rows */
    }
  }
  return mapped;
}

export async function listGroupSettings(): Promise<GroupSettingsRow[]> {
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM group_settings ORDER BY chat_id`,
  );
  return rows.map(mapGroupSettings);
}

export async function getGroupSettings(
  chatId: bigint,
): Promise<GroupSettingsRow | null> {
  await ensureAppSchema();
  const cache = await loadGroupSettingsCache();
  return cache[String(chatId)] ?? null;
}

export async function upsertGroupSettings(
  chatId: bigint,
  input: {
    chatTitle?: string | null;
    method?: string;
    methodId?: bigint | null;
    timeoutSeconds?: number;
    maxAttempts?: number;
    /** v3.0.2 三段验证文案：undefined = 不改动 / null = 清空（运行时不发送）/ 字符串 = 写入 */
    promptText?: string | null;
    successText?: string | null;
    failureText?: string | null;
    enabled?: boolean;
    privacyMode?: boolean;
    /** v1.1.9 加群需要管理员审核；undefined = 不改动现有值 */
    requireApproval?: boolean;
    /** v2.0.5 验证渠道（group=群内验证 / dm=私聊验证）；undefined = 不改动现有值 */
    verificationChannel?: "group" | "dm" | "auto";
    /** v2.0.7 直连入群用户（公开邀请链接/被拉入群）验证未通过/超时是否自动踢出；undefined = 不改动现有值 */
    kickDirectJoins?: boolean;
    /** v2.1.5 群内回复输码快速验证（force_reply + 验证后自动删除消息）；undefined = 不改动现有值 */
    replyCodeInGroup?: boolean;
    /** v2.3 加群验证机器人指定（null=手动审核）；undefined = 不改动现有值 */
    joinVerifyBotId?: bigint | null;
    /** 群组私有申请处理方式（verify=历史值/group=群内验证/dm=私聊验证/direct=直接通过）；undefined = 保留 */
    joinVerifyMode?: "verify" | "direct" | "group" | "dm" | null;
    /** 群组私有验证方式库 ID；undefined = 保留，null = 清除 */
    joinVerifyMethodId?: bigint | null;
    /** v2.3 聊天类型（group/supergroup/channel）；undefined = 不改动现有值 */
    chatType?: string | null;
  },
): Promise<void> {
  await ensureAppSchema();
  // requireApproval / verificationChannel / kickDirectJoins / replyCodeInGroup === undefined 语义为「不改动现有值」。
  // 两列都是 NOT NULL，SQLite 在 INSERT 阶段即校验约束（不会等 COALESCE 兕底），
  // 因此必须先读出现值（无行则取各自默认），绝不允许绑定 null。
  let requireApprovalValue = input.requireApproval;
  let verificationChannelValue = input.verificationChannel;
  let kickDirectJoinsValue = input.kickDirectJoins;
  let replyCodeInGroupValue = input.replyCodeInGroup;
  let joinVerifyBotIdValue = input.joinVerifyBotId;
  let joinVerifyModeValue = input.joinVerifyMode;
  let joinVerifyMethodIdValue = input.joinVerifyMethodId;
  // v3.0.2 三段验证文案 tri-state：undefined = 保留现值；null = 清空（不发送）
  let promptTextValue = input.promptText;
  let successTextValue = input.successText;
  let failureTextValue = input.failureText;
  if (
    requireApprovalValue === undefined ||
    verificationChannelValue === undefined ||
    kickDirectJoinsValue === undefined ||
    replyCodeInGroupValue === undefined ||
    joinVerifyBotIdValue === undefined ||
    joinVerifyModeValue === undefined ||
    joinVerifyMethodIdValue === undefined ||
    promptTextValue === undefined ||
    successTextValue === undefined ||
    failureTextValue === undefined ||
    input.chatType === undefined
  ) {
    const existing = await getGroupSettings(chatId);
    if (requireApprovalValue === undefined) {
      requireApprovalValue = existing ? existing.requireApproval : false;
    }
    if (verificationChannelValue === undefined) {
      // v2.0.12 新记录默认 auto（按群类型自动：超级群→群内 / 基础群→私聊）
      verificationChannelValue = existing ? existing.verificationChannel : "auto";
    }
    if (kickDirectJoinsValue === undefined) {
      kickDirectJoinsValue = existing ? existing.kickDirectJoins : false;
    }
    if (replyCodeInGroupValue === undefined) {
      replyCodeInGroupValue = existing ? existing.replyCodeInGroup : false;
    }
    if (joinVerifyBotIdValue === undefined) {
      joinVerifyBotIdValue = existing ? existing.joinVerifyBotId : null;
    }
    if (joinVerifyModeValue === undefined) joinVerifyModeValue = existing?.joinVerifyMode ?? null;
    if (joinVerifyMethodIdValue === undefined) joinVerifyMethodIdValue = existing?.joinVerifyMethodId ?? null;
    if (promptTextValue === undefined) promptTextValue = existing?.promptText ?? null;
    if (successTextValue === undefined) successTextValue = existing?.successText ?? null;
    if (failureTextValue === undefined) failureTextValue = existing?.failureText ?? null;
  }
  // chatType 独立读现值（existing 在上方 if 块作用域内，可能未查询）
  let chatTypeValue: string | null | undefined = input.chatType;
  if (chatTypeValue === undefined) {
    const existingRow = await getGroupSettings(chatId);
    chatTypeValue = existingRow?.chatType ?? null;
  }

  await executeRun(
    `INSERT INTO group_settings
       (chat_id, chat_title, method, method_id, timeout_seconds, max_attempts, prompt_text, success_text, failure_text, enabled, privacy_mode, require_approval, verification_channel, kick_direct_joins, reply_code_in_group, join_verify_bot_id, join_verify_mode, join_verify_method_id, chat_type, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       chat_title = COALESCE(excluded.chat_title, group_settings.chat_title),
       method = COALESCE(excluded.method, group_settings.method),
       method_id = excluded.method_id,
       timeout_seconds = COALESCE(excluded.timeout_seconds, group_settings.timeout_seconds),
       max_attempts = COALESCE(excluded.max_attempts, group_settings.max_attempts),
       prompt_text = excluded.prompt_text,
       success_text = excluded.success_text,
       failure_text = excluded.failure_text,
       enabled = COALESCE(excluded.enabled, group_settings.enabled),
       privacy_mode = COALESCE(excluded.privacy_mode, group_settings.privacy_mode),
       require_approval = excluded.require_approval,
       verification_channel = excluded.verification_channel,
       kick_direct_joins = excluded.kick_direct_joins,
       reply_code_in_group = excluded.reply_code_in_group,
       join_verify_bot_id = excluded.join_verify_bot_id,
       join_verify_mode = excluded.join_verify_mode,
       join_verify_method_id = excluded.join_verify_method_id,
       chat_type = COALESCE(excluded.chat_type, group_settings.chat_type),
       updated_time = excluded.updated_time`,
    [
      Number(chatId),
      input.chatTitle ?? null,
      input.method ?? "captcha",
      input.methodId === undefined || input.methodId === null ? null : Number(input.methodId),
      input.timeoutSeconds ?? 300,
      input.maxAttempts ?? 3,
      // v3.0.2：tri-state 已在上方解析（undefined=现值 / null=清空 / 字符串=写入）
      promptTextValue,
      successTextValue,
      failureTextValue,
      input.enabled === false ? 0 : 1,
      input.privacyMode === false ? 0 : 1,
      requireApprovalValue ? 1 : 0,
      // v2.0.13 修复：v2.0.12 此处把 "auto" 折叠成 "group" 写库 —— UI 选「自动判断」
      // 保存后落库变「群内验证」，基础群（auto→私聊）被错误群内验证。
      // 三态值原样持久化，未知/空值回退 auto（读取端 mapGroupSettings 同语义）
      verificationChannelValue === "dm" || verificationChannelValue === "group"
        ? verificationChannelValue
        : "auto",
      kickDirectJoinsValue ? 1 : 0,
      replyCodeInGroupValue ? 1 : 0,
      joinVerifyBotIdValue === null || joinVerifyBotIdValue === undefined ? null : Number(joinVerifyBotIdValue),
      joinVerifyModeValue === "direct"
        ? "direct"
        : joinVerifyModeValue === "verify"
          ? "verify"
          : joinVerifyModeValue === "group"
            ? "group"
            : joinVerifyModeValue === "dm"
              ? "dm"
              : null,
      joinVerifyMethodIdValue === null || joinVerifyMethodIdValue === undefined ? null : Number(joinVerifyMethodIdValue),
      chatTypeValue,
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
  await invalidateCache(GROUP_SETTINGS_CACHE_KEY);
}

export async function deleteGroupSettings(chatId: bigint): Promise<boolean> {
  const result = await executeRun(
    `DELETE FROM group_settings WHERE chat_id = ?`,
    [Number(chatId)],
  );
  await invalidateCache(GROUP_SETTINGS_CACHE_KEY);
  return result.changes > 0;
}

export async function listVerificationMethods(): Promise<VerificationMethodRow[]> {
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM verification_methods ORDER BY id`,
  );
  return rows.map(mapVerificationMethod);
}

const VERIFICATION_METHOD_CACHE_MS = 60_000;

/** v2.0.6 D1 读额度优化：验证方式按 id 60s 进程内缓存（加群验证/门禁每次核验都会读取），
 *  写路径 invalidateVerificationMethodMemos 保证本 isolate 立即一致 */
export async function getVerificationMethod(
  id: bigint,
): Promise<VerificationMethodRow | null> {
  return memoTtl<VerificationMethodRow | null>(
    `vmethod:${id}`,
    VERIFICATION_METHOD_CACHE_MS,
    async () => {
      const row = await queryOne<Record<string, unknown>>(
        `SELECT * FROM verification_methods WHERE id = ?`,
        [Number(id)],
      );
      return row ? mapVerificationMethod(row) : null;
    },
  );
}

/** v2.3：验证方式写路径统一失效（创建/更新/删除后本 isolate 立即读到新值） */
function invalidateVerificationMethodMemos(): void {
  invalidateMemoByPrefix("vmethod:");
}

/** 按名称精确查找验证方式（verification_methods.name 全局唯一） */
export async function getVerificationMethodByName(
  name: string,
): Promise<VerificationMethodRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM verification_methods WHERE name = ?`,
    [name],
  );
  return row ? mapVerificationMethod(row) : null;
}

export async function createVerificationMethod(input: {
  name: string;
  type?: string;
  config?: string;
  enabled?: boolean;
}): Promise<VerificationMethodRow | null> {
  const result = await executeRun(
    `INSERT INTO verification_methods (name, type, config, enabled, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      input.name,
      input.type ?? "code_api",
      input.config ?? "{}",
      input.enabled === false ? 0 : 1,
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
  if (result.changes !== 1) return null;
  invalidateVerificationMethodMemos();
  return getVerificationMethod(BigInt(result.lastInsertRowid));
}

export async function updateVerificationMethod(
  id: bigint,
  input: { name?: string; type?: string; config?: string; enabled?: boolean },
): Promise<VerificationMethodRow | null> {
  const sets: string[] = [];
  const params: SqlParam[] = [];
  if (input.name !== undefined) {
    sets.push("name = ?");
    params.push(input.name);
  }
  if (input.type !== undefined) {
    sets.push("type = ?");
    params.push(input.type);
  }
  if (input.config !== undefined) {
    sets.push("config = ?");
    params.push(input.config);
  }
  if (input.enabled !== undefined) {
    sets.push("enabled = ?");
    params.push(input.enabled ? 1 : 0);
  }
  if (sets.length > 0) {
    sets.push("updated_time = ?");
    params.push(dateText(new Date()));
    params.push(Number(id));
    await executeRun(
      `UPDATE verification_methods SET ${sets.join(", ")} WHERE id = ?`,
      params,
    );
    invalidateVerificationMethodMemos();
  }
  return getVerificationMethod(id);
}

export async function deleteVerificationMethod(id: bigint): Promise<boolean> {
  // v2.3：群级 method_id 已停用（方式在机器人级配置），删除方式不再回写群表
  const result = await executeRun(
    `DELETE FROM verification_methods WHERE id = ?`,
    [Number(id)],
  );
  invalidateVerificationMethodMemos();
  return result.changes > 0;
}

export async function recordOperationLog(input: {
  adminId?: bigint | null;
  adminUsername?: string | null;
  action: string;
  target?: string | null;
  detail?: string | null;
  ipAddress?: string | null;
}): Promise<void> {
  await executeRun(
    `INSERT INTO operation_logs (admin_id, admin_username, action, target, detail, ip_address)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      input.adminId === undefined || input.adminId === null ? null : Number(input.adminId),
      input.adminUsername ?? null,
      input.action,
      input.target ?? null,
      input.detail ?? null,
      input.ipAddress ?? null,
    ],
  );
}

export async function listOperationLogs(options?: {
  page?: number;
  pageSize?: number;
}): Promise<{ rows: OperationLogRow[]; total: number }> {
  const page = Math.max(1, options?.page ?? 1);
  const pageSize = Math.min(100, Math.max(5, options?.pageSize ?? 20));
  const totalRow = await queryOne<{ count: number }>(
    `SELECT COUNT(id) AS count FROM operation_logs`,
  );
  const total = toNumber(totalRow?.count ?? 0);
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM operation_logs ORDER BY created_time DESC, id DESC LIMIT ? OFFSET ?`,
    [pageSize, (page - 1) * pageSize],
  );
  return {
    rows: rows.map((row) => ({
      id: toBigInt(row.id),
      adminId: toBigIntOrNull(row.admin_id),
      adminUsername: (row.admin_username as string | null) ?? null,
      action: row.action as string,
      target: (row.target as string | null) ?? null,
      detail: (row.detail as string | null) ?? null,
      ipAddress: (row.ip_address as string | null) ?? null,
      createdTime: toDate(row.created_time),
    })),
    total,
  };
}

export async function getAppSetting(key: string): Promise<string | null> {
  const row = await queryOne<{ value: string }>(
    `SELECT value FROM app_settings WHERE key = ?`,
    [key],
  );
  return row ? row.value : null;
}

export async function getAllAppSettings(): Promise<Record<string, string>> {
  const rows = await queryAll<{ key: string; value: string }>(
    `SELECT key, value FROM app_settings`,
  );
  const settings: Record<string, string> = {};
  for (const row of rows) {
    settings[row.key] = row.value;
  }
  return settings;
}

export async function setAppSetting(key: string, value: string): Promise<void> {
  await executeRun(
    `INSERT INTO app_settings (key, value, updated_time) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_time = excluded.updated_time`,
    [key, value, dateText(new Date())],
  );
  await invalidateCache(APP_SETTINGS_CACHE_KEY);
}

export async function deleteAppSetting(key: string): Promise<void> {
  await executeRun(`DELETE FROM app_settings WHERE key = ?`, [key]);
  await invalidateCache(APP_SETTINGS_CACHE_KEY);
}

export const APP_SETTINGS_CACHE_KEY = "app-settings";

export async function getCachedAppSettings(): Promise<Record<string, string>> {
  // v2.0.6：15s → 120s。写路径（setAppSetting/deleteAppSetting）已 invalidateCache，
  // 变更最大延迟 = 其他 isolate 120s 追平；app_settings 是高频读取
  // （运行时设置/会话存储后端/隐私开关），短 TTL 下的反复 miss
  // （miss = SELECT key,value FROM app_settings 全表）是读行大户。
  return cachedJson<Record<string, string>>(
    APP_SETTINGS_CACHE_KEY,
    120,
    getAllAppSettings,
  );
}

export interface BotRow {
  id: bigint;
  name: string;
  token: string;
  username: string | null;
  enabled: boolean;
  config: string;
  menuConfig: string;
  menuText: string;
  createdTime: Date;
  updatedTime: Date;
}

function mapBot(row: Record<string, unknown>): BotRow {
  return {
    id: toBigInt(row.id),
    name: row.name as string,
    token: (row.token as string) ?? "",
    username: (row.username as string | null) ?? null,
    enabled: toNumber(row.enabled) === 1,
    config: (row.config as string) ?? "{}",
    menuConfig: (row.menu_config as string) ?? "{}",
    menuText: (row.menu_text as string) ?? "",
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

export async function listBots(): Promise<BotRow[]> {
  // v2.0.6 D1 优化：registerTelegramChat / startMenuBots 等路径高频调用，
  // 60s 进程内缓存（写路径 invalidateBotsMemos 保证本 isolate 立即一致）
  return memoTtl<BotRow[]>("bots:all", BOT_LIST_CACHE_MS, async () => {
    const rows = await queryAll<Record<string, unknown>>(
      `SELECT * FROM bots ORDER BY id`,
    );
    return rows.map(mapBot);
  });
}

export async function listEnabledBots(): Promise<BotRow[]> {
  // v2.0.6 D1 优化：同 listBots
  return memoTtl<BotRow[]>("bots:enabled", BOT_LIST_CACHE_MS, async () => {
    const rows = await queryAll<Record<string, unknown>>(
      `SELECT * FROM bots WHERE enabled = 1 ORDER BY id`,
    );
    return rows.map(mapBot);
  });
}

/** v2.0.6：bots 表写路径统一失效（本 isolate 立即一致；其他 isolate 60s TTL 内追平） */
function invalidateBotsMemos(botId?: bigint): void {
  invalidateMemo("bots:all");
  invalidateMemo("bots:enabled");
  if (botId !== undefined) {
    invalidateMemo(`bot:${botId}`);
  } else {
    invalidateMemoByPrefix("bot:");
  }
}

export async function getBot(id: bigint): Promise<BotRow | null> {
  // v2.0.6 D1 优化（核心）：本函数是 webhook 热路径 —— 每条 Telegram 更新
  // 在路由层与 acquireMenuBot 各调一次，Workers isolate 回收后首条消息
  // 必然命中本函数。60s 进程内缓存 + null 结果也缓存（防不存在 bot 反复打库），
  // 把每条 webhook 的 2 次 D1 读降为 ≈ 0。
  return memoTtl<BotRow | null>(
    `bot:${id}`,
    BOT_ROW_CACHE_MS,
    async () => {
      const row = await queryOne<Record<string, unknown>>(
        `SELECT * FROM bots WHERE id = ?`,
        [Number(id)],
      );
      return row ? mapBot(row) : null;
    },
  );
}

export async function createBotRecord(input: {
  name: string;
  token: string;
  username?: string | null;
  enabled?: boolean;
  config?: string;
  menuConfig?: string;
  menuText?: string;
}): Promise<BotRow | null> {
  const result = await executeRun(
    `INSERT INTO bots (name, token, username, enabled, config, menu_config, menu_text, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.name,
      input.token,
      input.username ?? null,
      input.enabled === false ? 0 : 1,
      input.config ?? "{}",
      input.menuConfig ?? "{}",
      input.menuText ?? "📋 请使用下方菜单：",
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
  if (result.changes !== 1) return null;
  invalidateBotsMemos();
  return getBot(BigInt(result.lastInsertRowid));
}

export async function updateBotRecord(
  id: bigint,
  input: {
    name?: string;
    token?: string;
    username?: string | null;
    enabled?: boolean;
    config?: string;
    menuConfig?: string;
    menuText?: string;
  },
): Promise<BotRow | null> {
  const sets: string[] = [];
  const params: SqlParam[] = [];
  if (input.name !== undefined) {
    sets.push("name = ?");
    params.push(input.name);
  }
  if (input.token !== undefined) {
    sets.push("token = ?");
    params.push(input.token);
  }
  if (input.username !== undefined) {
    sets.push("username = ?");
    params.push(input.username);
  }
  if (input.enabled !== undefined) {
    sets.push("enabled = ?");
    params.push(input.enabled ? 1 : 0);
  }
  if (input.config !== undefined) {
    sets.push("config = ?");
    params.push(input.config);
  }
  if (input.menuConfig !== undefined) {
    sets.push("menu_config = ?");
    params.push(input.menuConfig);
  }
  if (input.menuText !== undefined) {
    sets.push("menu_text = ?");
    params.push(input.menuText);
  }
  if (sets.length > 0) {
    sets.push("updated_time = ?");
    params.push(dateText(new Date()));
    params.push(Number(id));
    await executeRun(`UPDATE bots SET ${sets.join(", ")} WHERE id = ?`, params);
  }
  invalidateBotsMemos(id);
  return getBot(id);
}

export async function deleteBotRecord(id: bigint): Promise<boolean> {
  await executeRun(`DELETE FROM group_bot_admins WHERE bot_id = ?`, [Number(id)]);
  const result = await executeRun(`DELETE FROM bots WHERE id = ?`, [Number(id)]);
  invalidateBotsMemos(id);
  return result.changes > 0;
}

export interface DeveloperAccountRow {
  id: bigint;
  phone: string;
  apiId: string;
  apiHash: string;
  remark: string | null;
  createdTime: Date;
  updatedTime: Date;
}

function mapDeveloperAccount(row: Record<string, unknown>): DeveloperAccountRow {
  return {
    id: toBigInt(row.id),
    phone: (row.phone as string) ?? "",
    apiId: (row.api_id as string) ?? "",
    apiHash: (row.api_hash as string) ?? "",
    remark: (row.remark as string | null) ?? null,
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

export async function listDeveloperAccounts(): Promise<DeveloperAccountRow[]> {
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM developer_accounts ORDER BY id`,
  );
  return rows.map(mapDeveloperAccount);
}

export async function getDeveloperAccount(id: bigint): Promise<DeveloperAccountRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM developer_accounts WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapDeveloperAccount(row) : null;
}

export async function createDeveloperAccount(input: {
  phone: string;
  apiId: string;
  apiHash: string;
  remark?: string | null;
}): Promise<DeveloperAccountRow | null> {
  const result = await executeRun(
    `INSERT INTO developer_accounts (phone, api_id, api_hash, remark, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      input.phone,
      input.apiId,
      input.apiHash,
      input.remark ?? null,
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
  if (result.changes !== 1) return null;
  return getDeveloperAccount(BigInt(result.lastInsertRowid));
}

export async function updateDeveloperAccount(
  id: bigint,
  input: { phone?: string; apiId?: string; apiHash?: string; remark?: string | null },
): Promise<DeveloperAccountRow | null> {
  const sets: string[] = [];
  const params: SqlParam[] = [];
  if (input.phone !== undefined) {
    sets.push("phone = ?");
    params.push(input.phone);
  }
  if (input.apiId !== undefined) {
    sets.push("api_id = ?");
    params.push(input.apiId);
  }
  if (input.apiHash !== undefined) {
    sets.push("api_hash = ?");
    params.push(input.apiHash);
  }
  if (input.remark !== undefined) {
    sets.push("remark = ?");
    params.push(input.remark);
  }
  if (sets.length > 0) {
    sets.push("updated_time = ?");
    params.push(dateText(new Date()));
    params.push(Number(id));
    await executeRun(`UPDATE developer_accounts SET ${sets.join(", ")} WHERE id = ?`, params);
  }
  return getDeveloperAccount(id);
}

export async function deleteDeveloperAccount(id: bigint): Promise<boolean> {
  const result = await executeRun(`DELETE FROM developer_accounts WHERE id = ?`, [Number(id)]);
  return result.changes > 0;
}

export interface GroupBotAdminRow {
  id: bigint;
  botId: bigint;
  chatId: bigint;
  rights: string;
  status: string;
  createdTime: Date;
  updatedTime: Date;
}

function mapGroupBotAdmin(row: Record<string, unknown>): GroupBotAdminRow {
  return {
    id: toBigInt(row.id),
    botId: toBigInt(row.bot_id),
    chatId: toBigInt(row.chat_id),
    rights: (row.rights as string) ?? "{}",
    status: (row.status as string) ?? "active",
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

export async function listGroupBotAdmins(chatId?: bigint): Promise<GroupBotAdminRow[]> {
  const rows = chatId === undefined
    ? await queryAll<Record<string, unknown>>(`SELECT * FROM group_bot_admins ORDER BY id`)
    : await queryAll<Record<string, unknown>>(
        `SELECT * FROM group_bot_admins WHERE chat_id = ? ORDER BY id`,
        [Number(chatId)],
      );
  return rows.map(mapGroupBotAdmin);
}

export async function upsertGroupBotAdmin(input: {
  botId: bigint;
  chatId: bigint;
  rights: string;
  status?: string;
}): Promise<void> {
  await executeRun(
    `INSERT INTO group_bot_admins (bot_id, chat_id, rights, status, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(bot_id, chat_id) DO UPDATE SET
       rights = excluded.rights,
       status = excluded.status,
       updated_time = excluded.updated_time`,
    [
      Number(input.botId),
      Number(input.chatId),
      input.rights,
      input.status ?? "active",
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
}

export async function deleteGroupBotAdmin(id: bigint): Promise<boolean> {
  const result = await executeRun(`DELETE FROM group_bot_admins WHERE id = ?`, [Number(id)]);
  return result.changes > 0;
}

/** 按 chat_id 删除该群组的全部机器人关联行（group_bot_admins），返回删除行数。
 *  用于删除群组配置时彻底清理关联，以及同步确认群已失效后移除历史链接。 */
export async function deleteGroupBotAdminsByChat(chatId: bigint): Promise<number> {
  const result = await executeRun(`DELETE FROM group_bot_admins WHERE chat_id = ?`, [Number(chatId)]);
  return result.changes;
}

/** 按 chat_id + bot_id 集合精确移除群组关联行，返回删除行数。
 *  同一群组可被多个机器人同时关联（group_bot_admins 一行一个 bot×chat），
 *  「同步真实群组」的失效清理只允许删除本次校验 Token 对应机器人的关联行，
 *  绝不能按 chat_id 全删波及其他机器人的关联（v2.2.2 跨机器人误删事故回归防线）。 */
export async function deleteGroupBotAdminsByChatAndBots(
  chatId: bigint,
  botIds: bigint[],
): Promise<number> {
  if (botIds.length === 0) return 0;
  const placeholders = botIds.map(() => "?").join(",");
  const result = await executeRun(
    `DELETE FROM group_bot_admins WHERE chat_id = ? AND bot_id IN (${placeholders})`,
    [Number(chatId), ...botIds.map((id) => Number(id))],
  );
  return result.changes;
}

export async function getGroupBotAdmin(id: bigint): Promise<GroupBotAdminRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM group_bot_admins WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapGroupBotAdmin(row) : null;
}

export async function getGroupBotAdminByBotAndChat(botId: bigint, chatId: bigint): Promise<GroupBotAdminRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM group_bot_admins WHERE bot_id = ? AND chat_id = ?`,
    [Number(botId), Number(chatId)],
  );
  return row ? mapGroupBotAdmin(row) : null;
}

/** 群 → 受理 bot 绑定（bots 表中的启用 bot 及其 token，供审批/私聊等跨 bot 操作使用） */
export interface ChatBotBinding {
  botId: bigint;
  token: string;
}

/**
 * 按群查找受理 bot（FIX-B 跨 token 审批缺陷修复）：
 * group_bot_admins × bots 联查，取该群 status='active' 且 bot enabled=1、token 非空的
 * 绑定中 updated_time 最新的一条。无绑定时返回 null（由调用方回落主 bot）。
 */
export async function getActiveBotForChat(chatId: bigint): Promise<ChatBotBinding | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT b.id, b.token
     FROM group_bot_admins g
     JOIN bots b ON b.id = g.bot_id
     WHERE g.chat_id = ? AND g.status = 'active' AND b.enabled = 1 AND b.token <> ''
     ORDER BY g.updated_time DESC
     LIMIT 1`,
    [Number(chatId)],
  );
  return row ? { botId: toBigInt(row.id), token: (row.token as string) ?? "" } : null;
}

// ============ 指令库（内置指令 / 自定义指令） ============

export type BotCommandType = "builtin" | "custom";

export interface BotCommandRow {
  id: bigint;
  type: BotCommandType;
  name: string;
  description: string;
  intro: string;
  enabled: boolean;
  sortOrder: number;
  /**
   * 指令归属（v2.1.13，与 groupId 互斥，应用层保证不同时非空）：
   * 机器人私有 = bots.id（仅该机器人的运行实例可注册响应）；
   * NULL = 不限定机器人（全局指令或群组私有指令）。内置指令恒为 NULL。
   */
  botId: bigint | null;
  /**
   * 指令归属（v2.1.13，与 botId 互斥）：群组私有 = group_settings.chat_id
   * （注册仍是机器人级，运行时仅在绑定群组内真实执行）；
   * NULL = 不限定群组（全局指令或机器人私有指令）。
   */
  groupId: bigint | null;
  createdTime: Date;
  updatedTime: Date;
}

function mapBotCommand(row: Record<string, unknown>): BotCommandRow {
  return {
    id: toBigInt(row.id),
    type: (row.type as BotCommandType) ?? "builtin",
    name: (row.name as string) ?? "",
    description: (row.description as string) ?? "",
    intro: (row.intro as string) ?? "",
    enabled: toBoolean(row.enabled),
    sortOrder: toNumber(row.sort_order ?? 0),
    botId: toBigIntOrNull(row.bot_id),
    groupId: toBigIntOrNull(row.group_id),
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

export interface BotCommandPage {
  rows: BotCommandRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 分页查询指令库，type=builtin 内置指令 / custom 自定义指令，每页默认 20 条 */
export async function listBotCommands(options: {
  type: BotCommandType;
  page?: number;
  pageSize?: number;
  enabledOnly?: boolean;
}): Promise<BotCommandPage> {
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(options.pageSize ?? 20)));
  // v2.0.6 D1 优化：registerBotCapabilities 在 webhook 冷实例启动时调用
  // （每 isolate 每次回收后首条消息），COUNT(*)+SELECT 两次查询 ≈ 25-75 行读；
  // 60s 进程内缓存 + 指令写路径 invalidateBotCommandMemos。
  const cacheKey = `botcmd:list:${options.type}:${page}:${pageSize}:${options.enabledOnly ? 1 : 0}`;
  return memoTtl<BotCommandPage>(cacheKey, BOT_COMMANDS_CACHE_MS, async () => {
    const where: string[] = [`type = ?`];
    const params: (string | number)[] = [options.type];
    if (options.enabledOnly) {
      where.push(`enabled = 1`);
    }
    const whereSql = where.join(" AND ");
    const totalRow = await queryOne<{ total: number }>(
      `SELECT COUNT(*) AS total FROM bot_commands WHERE ${whereSql}`,
      params,
    );
    const total = Number(totalRow?.total ?? 0);
    const rows = await queryAll<Record<string, unknown>>(
      `SELECT * FROM bot_commands WHERE ${whereSql}
       ORDER BY sort_order, id LIMIT ? OFFSET ?`,
      [...params, pageSize, (page - 1) * pageSize],
    );
    return {
      rows: rows.map(mapBotCommand),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  });
}

export async function getBotCommand(id: bigint): Promise<BotCommandRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM bot_commands WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapBotCommand(row) : null;
}

/** v2.0.6：bot_commands 写路径统一失效（同 isolate 立即生效；其他 isolate 60s TTL 内追平） */
function invalidateBotCommandMemos(): void {
  invalidateMemoByPrefix("botcmd:");
}

export async function createBotCommand(input: {
  type: BotCommandType;
  name: string;
  description: string;
  intro?: string;
  enabled?: boolean;
  sortOrder?: number;
  /** 归属（v2.1.13）：机器人私有 = bots.id；与 groupId 互斥；默认 NULL = 全局 */
  botId?: bigint | null;
  /** 归属（v2.1.13）：群组私有 = group_settings.chat_id；与 botId 互斥；默认 NULL = 全局 */
  groupId?: bigint | null;
}): Promise<bigint | null> {
  const result = await executeRun(
    `INSERT INTO bot_commands (type, name, description, intro, enabled, sort_order, bot_id, group_id, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.type,
      input.name,
      input.description,
      input.intro ?? "",
      input.enabled === false ? 0 : 1,
      input.sortOrder ?? 0,
      input.botId != null ? Number(input.botId) : null,
      input.groupId != null ? Number(input.groupId) : null,
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
  invalidateBotCommandMemos();
  return result.lastInsertRowid ? BigInt(result.lastInsertRowid) : null;
}

export async function updateBotCommand(
  id: bigint,
  input: {
    name?: string;
    description?: string;
    intro?: string;
    enabled?: boolean;
    sortOrder?: number;
    /** 归属三态（v2.1.13）：undefined=不改动（部分更新安全）；null=清空（恢复全局）；bigint=设为机器人私有 */
    botId?: bigint | null;
    /** 归属三态（v2.1.13）：undefined=不改动；null=清空（恢复全局）；bigint=设为群组私有 */
    groupId?: bigint | null;
  },
): Promise<boolean> {
  // botId/groupId 需要「显式置空」能力，COALESCE 无法区分「未传」与「清空」，
  // 故归属列不参与 COALESCE，按三态动态拼入 SET 子句
  const assignments = [
    "name = COALESCE(?, name)",
    "description = COALESCE(?, description)",
    "intro = COALESCE(?, intro)",
    "enabled = COALESCE(?, enabled)",
    "sort_order = COALESCE(?, sort_order)",
  ];
  const params: SqlParam[] = [
    input.name ?? null,
    input.description ?? null,
    input.intro ?? null,
    input.enabled === undefined ? null : input.enabled ? 1 : 0,
    input.sortOrder ?? null,
  ];
  if (input.botId !== undefined) {
    assignments.push("bot_id = ?");
    params.push(input.botId != null ? Number(input.botId) : null);
  }
  if (input.groupId !== undefined) {
    assignments.push("group_id = ?");
    params.push(input.groupId != null ? Number(input.groupId) : null);
  }
  assignments.push("updated_time = ?");
  params.push(dateText(new Date()), Number(id));
  const result = await executeRun(
    `UPDATE bot_commands SET ${assignments.join(", ")} WHERE id = ?`,
    params,
  );
  invalidateBotCommandMemos();
  return result.changes > 0;
}

export async function deleteBotCommand(id: bigint): Promise<boolean> {
  const result = await executeRun(`DELETE FROM bot_commands WHERE id = ?`, [Number(id)]);
  invalidateBotCommandMemos();
  return result.changes > 0;
}

/**
 * ↑↓ 排序：与相邻的同类型指令交换 sort_order（按 sort_order, id 确定邻接关系）。
 * 若两者排序值相等（如默认都为 0），则直接给当前行赋 neighbor±1，保证一定交换位置。
 */
export async function moveBotCommand(
  id: bigint,
  type: BotCommandType,
  direction: "up" | "down",
): Promise<boolean> {
  const current = await getBotCommand(id);
  if (!current) return false;
  const neighborRow =
    direction === "up"
      ? await queryOne<Record<string, unknown>>(
          `SELECT * FROM bot_commands
           WHERE type = ? AND (sort_order < ? OR (sort_order = ? AND id < ?))
           ORDER BY sort_order DESC, id DESC LIMIT 1`,
          [type, current.sortOrder, current.sortOrder, Number(id)],
        )
      : await queryOne<Record<string, unknown>>(
          `SELECT * FROM bot_commands
           WHERE type = ? AND (sort_order > ? OR (sort_order = ? AND id > ?))
           ORDER BY sort_order ASC, id ASC LIMIT 1`,
          [type, current.sortOrder, current.sortOrder, Number(id)],
        );
  if (!neighborRow) return false;
  const neighbor = mapBotCommand(neighborRow);
  if (neighbor.sortOrder === current.sortOrder) {
    // 相等排序值：直接越过对方（保证视觉位置交换）
    const shifted = direction === "up" ? current.sortOrder - 1 : current.sortOrder + 1;
    await updateBotCommand(id, { sortOrder: shifted });
    await updateBotCommand(neighbor.id, { sortOrder: current.sortOrder });
  } else {
    await updateBotCommand(id, { sortOrder: neighbor.sortOrder });
    await updateBotCommand(neighbor.id, { sortOrder: current.sortOrder });
  }
  return true;
}

/** 查询机器人指令菜单选中的指令（返回 Telegram BotCommand 结构），供 setMyCommands 同步 */
export async function listBotCommandsByIds(
  ids: bigint[],
  /** 指令归属过滤（v2.1.13）：传入当前机器人 id 后仅返回 全局 + 群组私有 + 本机器人私有 条目 */
  options?: { botId?: bigint },
): Promise<BotCommandRow[]> {
  if (ids.length === 0) return [];
  // v2.0.6 D1 优化：registerBotCapabilities 冷实例热路径，60s 进程内缓存
  const sortedKey = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(",");
  const botScope = options?.botId;
  const cacheKey =
    botScope !== undefined
      ? `botcmd:ids:${sortedKey}:${Number(botScope)}`
      : `botcmd:ids:${sortedKey}`;
  return memoTtl<BotCommandRow[]>(
    cacheKey,
    BOT_COMMANDS_CACHE_MS,
    async () => {
      const placeholders = ids.map(() => "?").join(",");
      // 机器人级注册按归属过滤：bot_id IS NULL = 全局/群组私有（注册是机器人级，
      // 群组私有指令的群组限制由运行时 runner 校验），bot_id = 当前机器人 = 机器人私有
      const scoped = botScope !== undefined;
      const rows = await queryAll<Record<string, unknown>>(
        scoped
          ? `SELECT * FROM bot_commands WHERE id IN (${placeholders}) AND enabled = 1 AND (bot_id IS NULL OR bot_id = ?)
         ORDER BY sort_order, id`
          : `SELECT * FROM bot_commands WHERE id IN (${placeholders}) AND enabled = 1
         ORDER BY sort_order, id`,
        scoped
          ? [...ids.map((id) => Number(id)), Number(botScope)]
          : ids.map((id) => Number(id)),
      );
      return rows.map(mapBotCommand);
    },
  );
}

// ============ v2.1.2 邀请链接台账（invite_links） ============

export interface InviteLinkRow {
  id: bigint;
  botId: bigint | null;
  chatId: bigint;
  link: string;
  name: string | null;
  /** v3.0.2 渠道备注：区分链接来源渠道（创建时填写，仅台账展示用） */
  remark: string | null;
  createsJoinRequest: boolean;
  isRevoked: boolean;
  /** api=bot 运行时创建自动落库 / manual=管理后台手动登记 */
  source: string;
  /** v3.0.4 分享时长：到期时间（null=不限时长） */
  expireDate: Date | null;
  /** v3.0.4 分享次数：可使用人数上限（null=不限次数） */
  memberLimit: number | null;
  /** v3.0.4 创建/编辑时群组私密/公开快照（true=私密，null=旧数据未知） */
  chatIsPrivate: boolean | null;
  createdTime: Date;
  updatedTime: Date;
}

function mapInviteLink(row: Record<string, unknown>): InviteLinkRow {
  return {
    id: toBigInt(row.id),
    botId: toBigIntOrNull(row.bot_id),
    chatId: toBigInt(row.chat_id),
    link: (row.link as string) ?? "",
    name: (row.name as string) ?? null,
    remark: (row.remark as string | null) ?? null,
    createsJoinRequest: Number(row.creates_join_request ?? 0) === 1,
    isRevoked: Number(row.is_revoked ?? 0) === 1,
    source: (row.source as string) ?? "api",
    expireDate: row.expire_date ? toDate(row.expire_date) : null,
    memberLimit: row.member_limit === null || row.member_limit === undefined ? null : toNumber(row.member_limit),
    chatIsPrivate:
      row.chat_is_private === null || row.chat_is_private === undefined
        ? null
        : Number(row.chat_is_private) === 1,
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

/**
 * 记录一条邀请链接（幂等 upsert，按 link 唯一键）：
 * bot 运行时 transformer（invite-link-tracking）创建成功后调用；
 * 管理后台手动登记也走本函数。已存在的链接刷新 updated_time 并回填 bot_id（若原本为空）。
 */
export async function upsertInviteLink(input: {
  botId: bigint | null;
  chatId: bigint;
  link: string;
  name?: string | null;
  /** v3.0.2 渠道备注（管理端创建/登记时填写，用于区分来源渠道） */
  remark?: string | null;
  createsJoinRequest?: boolean;
  source?: string;
  /** v3.0.4 分享时长到期时间（null/省略=不限时长） */
  expireDate?: Date | null;
  /** v3.0.4 分享次数上限（null/省略=不限次数） */
  memberLimit?: number | null;
  /** v3.0.4 创建时群组私密/公开快照（null/省略=未知） */
  chatIsPrivate?: boolean | null;
}): Promise<void> {
  const now = dateText(new Date());
  await executeRun(
    `INSERT INTO invite_links (bot_id, chat_id, link, name, remark, creates_join_request, is_revoked, source, expire_date, member_limit, chat_is_private, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(link) DO UPDATE SET
       bot_id = COALESCE(excluded.bot_id, invite_links.bot_id),
       chat_id = excluded.chat_id,
       name = COALESCE(excluded.name, invite_links.name),
       remark = COALESCE(excluded.remark, invite_links.remark),
       creates_join_request = excluded.creates_join_request,
       expire_date = COALESCE(excluded.expire_date, invite_links.expire_date),
       member_limit = COALESCE(excluded.member_limit, invite_links.member_limit),
       chat_is_private = COALESCE(excluded.chat_is_private, invite_links.chat_is_private),
       updated_time = excluded.updated_time`,
    [
      input.botId === null ? null : Number(input.botId),
      Number(input.chatId),
      input.link,
      input.name ?? null,
      input.remark ?? null,
      input.createsJoinRequest ? 1 : 0,
      input.source ?? "api",
      input.expireDate ? dateText(input.expireDate) : null,
      input.memberLimit ?? null,
      input.chatIsPrivate === null || input.chatIsPrivate === undefined
        ? null
        : input.chatIsPrivate
          ? 1
          : 0,
      now,
      now,
    ],
  );
}

/** 列出某群组的邀请链接记录；botId 提供时优先按 (bot_id = ? OR bot_id IS NULL) 过滤 */
export async function listInviteLinks(chatId: bigint, botId?: bigint | null): Promise<InviteLinkRow[]> {
  const rows =
    botId === undefined || botId === null
      ? await queryAll<Record<string, unknown>>(
          `SELECT * FROM invite_links WHERE chat_id = ? ORDER BY id DESC`,
          [Number(chatId)],
        )
      : await queryAll<Record<string, unknown>>(
          `SELECT * FROM invite_links
           WHERE chat_id = ? AND (bot_id = ? OR bot_id IS NULL)
           ORDER BY id DESC`,
          [Number(chatId), Number(botId)],
        );
  return rows.map(mapInviteLink);
}

export async function getInviteLinkByLink(link: string): Promise<InviteLinkRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM invite_links WHERE link = ?`,
    [link],
  );
  return row ? mapInviteLink(row) : null;
}

/** 标记链接为已撤销（Telegram revokeChatInviteLink 成功后 / 确认链接已失效时） */
export async function markInviteLinkRevoked(id: bigint): Promise<boolean> {
  const result = await executeRun(
    `UPDATE invite_links SET is_revoked = 1, updated_time = ? WHERE id = ?`,
    [dateText(new Date()), Number(id)],
  );
  return result.changes > 0;
}

/** 删除本地台账记录（不影响 Telegram 侧；彻底清理用「撤销」） */
export async function deleteInviteLink(id: bigint): Promise<boolean> {
  const result = await executeRun(`DELETE FROM invite_links WHERE id = ?`, [Number(id)]);
  return result.changes > 0;
}

/** v3.0.3 更新台账链接备注（编辑备注；直接覆盖，允许置空） */
export async function updateInviteLinkRemark(id: bigint, remark: string): Promise<boolean> {
  const result = await executeRun(
    `UPDATE invite_links SET remark = ?, updated_time = ? WHERE id = ?`,
    [remark, dateText(new Date()), Number(id)],
  );
  return result.changes > 0;
}

/**
 * v3.0.4 更新台账链接的分享配置（编辑备注/时长/次数后同步台账）：
 * expireDate=null 且明确传入 clearExpire=true 时清除到期时间；memberLimit=null 同理。
 */
export async function updateInviteLinkConfig(
  id: bigint,
  config: {
    remark?: string;
    expireDate?: Date | null;
    clearExpire?: boolean;
    memberLimit?: number | null;
    clearMemberLimit?: boolean;
    name?: string | null;
  },
): Promise<boolean> {
  const result = await executeRun(
    `UPDATE invite_links SET
       remark = ?,
       expire_date = CASE WHEN ? THEN NULL ELSE ? END,
       member_limit = CASE WHEN ? THEN NULL ELSE ? END,
       name = COALESCE(?, name),
       updated_time = ?
     WHERE id = ?`,
    [
      config.remark ?? null,
      config.clearExpire ? 1 : 0,
      config.expireDate ? dateText(config.expireDate) : null,
      config.clearMemberLimit ? 1 : 0,
      config.memberLimit ?? null,
      config.name ?? null,
      dateText(new Date()),
      Number(id),
    ],
  );
  return result.changes > 0;
}

// ============ v2.1.2 群消息台账（chat_messages） ============

export interface ChatMessageRow {
  id: bigint;
  botId: bigint | null;
  chatId: bigint;
  messageId: number | null;
  userId: bigint | null;
  username: string | null;
  firstName: string | null;
  /** true = 消息由机器人自身发出 */
  fromBot: boolean;
  /** message=普通消息 / channel_post=频道帖子 */
  kind: string;
  text: string | null;
  messageTime: Date | null;
  createdTime: Date;
}

function mapChatMessage(row: Record<string, unknown>): ChatMessageRow {
  return {
    id: toBigInt(row.id),
    botId: toBigIntOrNull(row.bot_id),
    chatId: toBigInt(row.chat_id),
    messageId: row.message_id === null || row.message_id === undefined ? null : Number(row.message_id),
    userId: toBigIntOrNull(row.user_id),
    username: (row.username as string) ?? null,
    firstName: (row.first_name as string) ?? null,
    fromBot: Number(row.from_bot ?? 0) === 1,
    kind: (row.kind as string) ?? "message",
    text: (row.text as string) ?? null,
    messageTime: toDateOrNull(row.message_time),
    createdTime: toDate(row.created_time),
  };
}

/**
 * 追加一条群消息（webhook 热路径）：
 * INSERT OR IGNORE —— webhook 重复投递/多 isolate 并发时按 (chat_id, bot_id, message_id) 幂等去重。
 * 每群保留最近 CHAT_MESSAGES_KEEP_PER_CHAT 条，进程内计数达到阈值间隔时触发一次清理（写额度保护）。
 */
const CHAT_MESSAGES_KEEP_PER_CHAT = 200;
const CHAT_MESSAGES_CLEANUP_EVERY = 50;
let chatMessageInsertCounter = 0;

export async function appendChatMessage(input: {
  botId: bigint | null;
  chatId: bigint;
  messageId: number | null;
  userId: bigint | null;
  username: string | null;
  firstName: string | null;
  fromBot: boolean;
  kind: string;
  text: string | null;
  messageTime: Date | null;
}): Promise<boolean> {
  const result = await executeRun(
    `INSERT OR IGNORE INTO chat_messages
       (bot_id, chat_id, message_id, user_id, username, first_name, from_bot, kind, text, message_time, created_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.botId === null ? null : Number(input.botId),
      Number(input.chatId),
      input.messageId,
      input.userId === null ? null : Number(input.userId),
      input.username,
      input.firstName,
      input.fromBot ? 1 : 0,
      input.kind,
      input.text,
      input.messageTime ? dateText(input.messageTime) : null,
      dateText(new Date()),
    ],
  );
  chatMessageInsertCounter += 1;
  if (chatMessageInsertCounter >= CHAT_MESSAGES_CLEANUP_EVERY) {
    chatMessageInsertCounter = 0;
    try {
      await executeRun(
        `DELETE FROM chat_messages
         WHERE chat_id = ? AND id <= (
           SELECT id FROM chat_messages WHERE chat_id = ?
           ORDER BY id DESC LIMIT 1 OFFSET ?
         )`,
        [
          Number(input.chatId),
          Number(input.chatId),
          CHAT_MESSAGES_KEEP_PER_CHAT,
        ],
      );
    } catch {
      /* 清理失败静默（尽力而为，不影响消息主链路） */
    }
  }
  return result.changes > 0;
}

/** 按群组（可选按 bot 视角）读取最近的群消息，时间正序返回 */
export async function listChatMessages(
  chatId: bigint,
  options?: { botId?: bigint | null; limit?: number },
): Promise<ChatMessageRow[]> {
  const limit = Math.min(Math.max(options?.limit ?? 100, 1), 300);
  const rows =
    options?.botId === undefined || options?.botId === null
      ? await queryAll<Record<string, unknown>>(
          `SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?`,
          [Number(chatId), limit],
        )
      : await queryAll<Record<string, unknown>>(
          `SELECT * FROM chat_messages
           WHERE chat_id = ? AND (bot_id = ? OR bot_id IS NULL)
           ORDER BY id DESC LIMIT ?`,
          [Number(chatId), Number(options.botId), limit],
        );
  return rows.map(mapChatMessage).reverse();
}

// ---------------------------------------------------------------------------
// TGAPI申请（v2.1.6）— 解锁用户台账
// ---------------------------------------------------------------------------

export interface TgApiUnlockRow {
  id: bigint;
  botId: bigint;
  userId: bigint;
  username: string | null;
  /** 解锁方式：captcha=外部 API 验证码核验 / stars=Telegram 星星支付 */
  mode: string;
  createdTime: Date;
  updatedTime: Date;
  /**
   * 逻辑删除时间（v3.0.5）：NULL=解锁有效；非 NULL=已消费（申请成功后需再次解锁）
   * 或管理员撤销的时间。台账物理保留全部历史行，删除只标记本列。
   */
  deletedTime: Date | null;
}

function mapTgApiUnlock(row: Record<string, unknown>): TgApiUnlockRow {
  return {
    id: toBigInt(row.id),
    botId: toBigInt(row.bot_id),
    userId: toBigInt(row.user_id),
    username: (row.username as string | null) ?? null,
    mode: (row.mode as string) ?? "captcha",
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
    deletedTime: toDateOrNull(row.deleted_time),
  };
}

/** 查询用户对某个 TGAPI 机器人的有效解锁状态（未解锁或已消费/已撤销返回 null） */
export async function getTgApiUnlock(
  botId: bigint,
  userId: bigint,
): Promise<TgApiUnlockRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM tgapi_unlocks WHERE bot_id = ? AND user_id = ? AND deleted_time IS NULL`,
    [Number(botId), Number(userId)],
  );
  return row ? mapTgApiUnlock(row) : null;
}

/** 列出某个 TGAPI 机器人的全部解锁台账（含已消费/已撤销历史行，按解锁时间倒序） */
export async function listTgApiUnlocks(botId: bigint): Promise<TgApiUnlockRow[]> {
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM tgapi_unlocks WHERE bot_id = ? ORDER BY id DESC`,
    [Number(botId)],
  );
  return rows.map(mapTgApiUnlock);
}

/** 记录/更新解锁状态（upsert：同一机器人同一用户仅一行；再次解锁重新激活已消费/已撤销行） */
export async function saveTgApiUnlock(input: {
  botId: bigint;
  userId: bigint;
  username?: string | null;
  mode: string;
}): Promise<TgApiUnlockRow | null> {
  await executeRun(
    `INSERT INTO tgapi_unlocks (bot_id, user_id, username, mode, created_time, updated_time, deleted_time)
     VALUES (?, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT(bot_id, user_id) DO UPDATE SET
       username = excluded.username,
       mode = excluded.mode,
       updated_time = excluded.updated_time,
       deleted_time = NULL`,
    [
      Number(input.botId),
      Number(input.userId),
      input.username ?? null,
      input.mode,
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
  return getTgApiUnlock(input.botId, input.userId);
}

/** 撤销解锁（管理员操作；逻辑删除，台账保留全部历史） */
export async function deleteTgApiUnlock(id: bigint): Promise<boolean> {
  const result = await executeRun(
    `UPDATE tgapi_unlocks SET deleted_time = ?, updated_time = ? WHERE id = ? AND deleted_time IS NULL`,
    [dateText(new Date()), dateText(new Date()), Number(id)],
  );
  return result.changes > 0;
}

/**
 * 消费解锁：API 申请成功后逻辑删除 bot+user 维度的有效解锁记录
 * （deleted_time 标记，物理行保留），该用户再次申请时必须重新过门禁。
 */
export async function consumeTgApiUnlock(botId: bigint, userId: bigint): Promise<boolean> {
  const result = await executeRun(
    `UPDATE tgapi_unlocks SET deleted_time = ?, updated_time = ? WHERE bot_id = ? AND user_id = ? AND deleted_time IS NULL`,
    [dateText(new Date()), dateText(new Date()), Number(botId), Number(userId)],
  );
  return result.changes > 0;
}

// ---------------------------------------------------------------------------
// TGAPI 门禁风控台账（v4.0.6）— 连续 3 次核验失败 → 封禁 30 分钟
// 无定时任务：过期状态懒判定（用户再次验证时 / 管理后台打开列表时改写）。
// 时间口径与全站一致：dateText = UTC ISO 存储，展示层用 formatBeijingDateTime*。
// ---------------------------------------------------------------------------

export interface TgApiGateBanRow {
  id: bigint;
  botId: bigint;
  userId: bigint;
  username: string | null;
  /** 连续核验失败计数（成功验证清行；触发封禁后不再累计） */
  failCount: number;
  /** 封禁到期时间（UTC ISO 文本口径）；NULL=未封禁（仅累计中） */
  bannedUntil: string | null;
  /** 封禁触发时间（UTC ISO 文本口径）；管理后台展示用 */
  bannedAt: string | null;
  /** active=风控中 / expired=已过期（懒判定改写）/ lifted=管理员解除 */
  status: string;
  createdTime: Date;
  updatedTime: Date;
}

function mapTgApiGateBan(row: Record<string, unknown>): TgApiGateBanRow {
  return {
    id: toBigInt(row.id),
    botId: toBigInt(row.bot_id),
    userId: toBigInt(row.user_id),
    username: (row.username as string | null) ?? null,
    failCount: toNumber(row.fail_count),
    bannedUntil: (row.banned_until as string | null) ?? null,
    bannedAt: (row.banned_at as string | null) ?? null,
    status: (row.status as string) ?? "active",
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

/** 风控剩余毫秒（bannedUntil 为 UTC ISO；now 缺省取当前时间） */
function gateBanRemainingMs(bannedUntil: string, now = Date.now()): number {
  return new Date(bannedUntil).getTime() - now;
}

/**
 * 查询用户当前是否处于风控中（懒判定：命中 active 且已到期的行先改写为 expired）。
 * 返回 banned=true 时 remainingMinutes 为向上取整的剩余分钟数。
 */
export async function getTgApiGateBanState(
  botId: bigint,
  userId: bigint,
): Promise<{ banned: boolean; remainingMinutes: number }> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM tgapi_gate_bans WHERE bot_id = ? AND user_id = ?`,
    [Number(botId), Number(userId)],
  );
  if (!row) return { banned: false, remainingMinutes: 0 };
  const ban = mapTgApiGateBan(row);
  if (!ban.bannedUntil || ban.status !== "active") return { banned: false, remainingMinutes: 0 };
  const remainingMs = gateBanRemainingMs(ban.bannedUntil);
  if (remainingMs <= 0) {
    // 懒判定：封禁已到期 → 改写状态（仅在用户再次验证此入口触发）
    await executeRun(
      `UPDATE tgapi_gate_bans SET status = 'expired', fail_count = 0, updated_time = ? WHERE id = ? AND status = 'active'`,
      [dateText(new Date()), Number(ban.id)],
    );
    return { banned: false, remainingMinutes: 0 };
  }
  return { banned: true, remainingMinutes: Math.ceil(remainingMs / 60000) };
}

/**
 * 记录一次门禁核验失败（网络错误不计入，调用方保证）：
 * 连续计数（已有封禁历史的行重新从 1 计）；达到 3 次 → 封禁 30 分钟。
 * 返回 banned=true 表示本次失败恰好触发封禁。
 */
export async function recordTgApiGateFail(
  botId: bigint,
  userId: bigint,
  username: string | null,
): Promise<boolean> {
  const now = dateText(new Date());
  await executeRun(
    `INSERT INTO tgapi_gate_bans (bot_id, user_id, username, fail_count, status, created_time, updated_time)
     VALUES (?, ?, ?, 1, 'watching', ?, ?)
     ON CONFLICT(bot_id, user_id) DO UPDATE SET
       username = excluded.username,
       fail_count = CASE WHEN tgapi_gate_bans.banned_until IS NULL THEN tgapi_gate_bans.fail_count + 1 ELSE 1 END,
       updated_time = excluded.updated_time`,
    [Number(botId), Number(userId), username ?? null, now, now],
  );
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM tgapi_gate_bans WHERE bot_id = ? AND user_id = ?`,
    [Number(botId), Number(userId)],
  );
  if (!row) return false;
  const ban = mapTgApiGateBan(row);
  if (ban.failCount < GATE_BAN_FAIL_LIMIT) return false;
  const nowDate = new Date();
  const bannedUntil = new Date(nowDate.getTime() + GATE_BAN_DURATION_MINUTES * 60000).toISOString();
  await executeRun(
    `UPDATE tgapi_gate_bans SET banned_until = ?, banned_at = ?, status = 'active', updated_time = ? WHERE id = ?`,
    [bannedUntil, nowDate.toISOString(), now, Number(ban.id)],
  );
  console.log(
    `TGAPI gate ban #${botId}: user ${userId} banned for ${GATE_BAN_DURATION_MINUTES} minutes after ${GATE_BAN_FAIL_LIMIT} consecutive failures (until ${bannedUntil})`,
  );
  return true;
}

/** 连续核验失败封禁阈值（3 次输错即封禁） */
export const GATE_BAN_FAIL_LIMIT = 3;

/** 风控时长（分钟） */
export const GATE_BAN_DURATION_MINUTES = 30;

/** 核验成功：清除该用户的风控累计（物理删除累计行；封禁历史行不会出现在成功路径） */
export async function clearTgApiGateFails(botId: bigint, userId: bigint): Promise<void> {
  await executeRun(
    `DELETE FROM tgapi_gate_bans WHERE bot_id = ? AND user_id = ? AND banned_until IS NULL`,
    [Number(botId), Number(userId)],
  );
}

/** 管理端「解除风控」：active → lifted（到期时间保留作历史，计数清零） */
export async function liftTgApiGateBan(id: bigint): Promise<boolean> {
  const result = await executeRun(
    `UPDATE tgapi_gate_bans SET status = 'lifted', fail_count = 0, updated_time = ? WHERE id = ? AND status = 'active'`,
    [dateText(new Date()), Number(id)],
  );
  return result.changes > 0;
}

/**
 * 列出某机器人的风控台账（仅含触发过封禁的行；懒判定：打开列表即把到期行改写 expired
 * —— 与「管理后台点击解锁用户按钮显示列表时判断」的需求口径一致）。
 */
export async function listTgApiGateBans(botId: bigint): Promise<TgApiGateBanRow[]> {
  await executeRun(
    `UPDATE tgapi_gate_bans SET status = 'expired', fail_count = 0, updated_time = ?
     WHERE bot_id = ? AND status = 'active' AND banned_until IS NOT NULL AND banned_until <= ?`,
    [dateText(new Date()), Number(botId), dateText(new Date())],
  );
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM tgapi_gate_bans WHERE bot_id = ? AND banned_until IS NOT NULL ORDER BY id DESC`,
    [Number(botId)],
  );
  return rows.map(mapTgApiGateBan);
}

// ---------------------------------------------------------------------------
// TGAPI申请（v2.1.16）— 机器人用户台账（最新菜单消息 id + 已创建 APP 结果）
// ---------------------------------------------------------------------------

export interface TgApiBotUserRow {
  id: bigint;
  botId: bigint;
  userId: bigint;
  username: string | null;
  /** 该用户最新一条 /start 初始菜单消息的 message_id（旧消息按钮点击提示已过期） */
  menuMessageId: number | null;
  /** 已创建 APP：申请人手机号 / api_id / api_hash（「我的API」展示 + 「创建API」前置检测） */
  appPhone: string | null;
  appId: string | null;
  appHash: string | null;
  createdTime: Date;
  updatedTime: Date;
}

function mapTgApiBotUser(row: Record<string, unknown>): TgApiBotUserRow {
  return {
    id: toBigInt(row.id),
    botId: toBigInt(row.bot_id),
    userId: toBigInt(row.user_id),
    username: (row.username as string | null) ?? null,
    menuMessageId: typeof row.menu_message_id === "number" ? row.menu_message_id : null,
    appPhone: (row.app_phone as string | null) ?? null,
    appId: (row.app_id as string | null) ?? null,
    appHash: (row.app_hash as string | null) ?? null,
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

/** 查询 TGAPI 机器人的用户台账（无记录返回 null） */
export async function getTgApiBotUser(
  botId: bigint,
  userId: bigint,
): Promise<TgApiBotUserRow | null> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM tgapi_bot_users WHERE bot_id = ? AND user_id = ?`,
    [Number(botId), Number(userId)],
  );
  return row ? mapTgApiBotUser(row) : null;
}

/**
 * 更新 TGAPI 机器人用户台账（upsert：同一机器人同一用户仅一行）。
 * 仅覆盖显式传入的字段（undefined = 保留原值），menuMessageId/app 结果按需单独更新。
 */
export async function saveTgApiBotUser(input: {
  botId: bigint;
  userId: bigint;
  username?: string | null;
  menuMessageId?: number | null;
  appPhone?: string | null;
  appId?: string | null;
  appHash?: string | null;
}): Promise<TgApiBotUserRow | null> {
  await executeRun(
    `INSERT INTO tgapi_bot_users (bot_id, user_id, username, menu_message_id, app_phone, app_id, app_hash, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(bot_id, user_id) DO UPDATE SET
       username = COALESCE(excluded.username, tgapi_bot_users.username),
       menu_message_id = COALESCE(excluded.menu_message_id, tgapi_bot_users.menu_message_id),
       app_phone = COALESCE(excluded.app_phone, tgapi_bot_users.app_phone),
       app_id = COALESCE(excluded.app_id, tgapi_bot_users.app_id),
       app_hash = COALESCE(excluded.app_hash, tgapi_bot_users.app_hash),
       updated_time = excluded.updated_time`,
    [
      Number(input.botId),
      Number(input.userId),
      input.username ?? null,
      input.menuMessageId ?? null,
      input.appPhone ?? null,
      input.appId ?? null,
      input.appHash ?? null,
      dateText(new Date()),
      dateText(new Date()),
    ],
  );
  return getTgApiBotUser(input.botId, input.userId);
}

// ---------------------------------------------------------------------------
// 群管家套件（v3.0.6）：签到积分 / 关键词自动回复 / 违规词防护
// 表结构在 ensureGroupOpsTables 中惰性创建（node:sqlite 与 D1 双端幂等），
// 与 prisma/schema.sql、prisma/sql-upgrade-v3.0.6.sql、db-init.ts ensureMigrations
// 保持同一份 DDL 语义。
// ---------------------------------------------------------------------------

let groupOpsTablesReady: Promise<void> | null = null;

export function ensureGroupOpsTables(): Promise<void> {
  if (!groupOpsTablesReady) {
    groupOpsTablesReady = (async () => {
      await executeRun(`CREATE TABLE IF NOT EXISTS "bot_points" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "bot_id" INTEGER NOT NULL DEFAULT 0,
        "chat_id" BIGINT NOT NULL,
        "user_id" BIGINT NOT NULL,
        "username" TEXT,
        "first_name" TEXT,
        "points" INTEGER NOT NULL DEFAULT 0,
        "streak" INTEGER NOT NULL DEFAULT 0,
        "best_streak" INTEGER NOT NULL DEFAULT 0,
        "last_day" TEXT,
        "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE("bot_id", "chat_id", "user_id")
      )`);
      await executeRun(`CREATE TABLE IF NOT EXISTS "bot_checkins" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "bot_id" INTEGER NOT NULL DEFAULT 0,
        "chat_id" BIGINT NOT NULL,
        "user_id" BIGINT NOT NULL,
        "day" TEXT NOT NULL,
        "points_awarded" INTEGER NOT NULL DEFAULT 0,
        "consecutive" INTEGER NOT NULL DEFAULT 1,
        "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE("bot_id", "chat_id", "user_id", "day")
      )`);
      await executeRun(`CREATE INDEX IF NOT EXISTS "idx_bot_points_rank" ON "bot_points"("bot_id", "chat_id", "points" DESC)`);
      await executeRun(`CREATE TABLE IF NOT EXISTS "bot_keywords" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "bot_id" INTEGER NOT NULL DEFAULT 0,
        "chat_id" BIGINT,
        "keyword" TEXT NOT NULL,
        "match_type" TEXT NOT NULL DEFAULT 'contains',
        "reply_text" TEXT NOT NULL,
        "enabled" INTEGER NOT NULL DEFAULT 1,
        "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      await executeRun(`CREATE INDEX IF NOT EXISTS "idx_bot_keywords_bot" ON "bot_keywords"("bot_id", "enabled")`);
      await executeRun(`CREATE TABLE IF NOT EXISTS "bot_badwords" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "bot_id" INTEGER NOT NULL DEFAULT 0,
        "chat_id" BIGINT,
        "pattern" TEXT NOT NULL,
        "note" TEXT,
        "enabled" INTEGER NOT NULL DEFAULT 1,
        "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      await executeRun(`CREATE INDEX IF NOT EXISTS "idx_bot_badwords_bot" ON "bot_badwords"("bot_id", "enabled")`);
    })().catch((error) => {
      groupOpsTablesReady = null;
      throw error;
    });
  }
  return groupOpsTablesReady;
}

export interface CheckinPointsRow {
  id: bigint;
  botId: bigint;
  chatId: bigint;
  userId: bigint;
  username: string | null;
  firstName: string | null;
  points: number;
  streak: number;
  bestStreak: number;
  lastDay: string | null;
  updatedTime: Date;
}

function mapCheckinPointsRow(row: Record<string, unknown>): CheckinPointsRow {
  return {
    id: toBigInt(row.id),
    botId: toBigInt(row.bot_id),
    chatId: toBigInt(row.chat_id),
    userId: toBigInt(row.user_id),
    username: (row.username as string | null) ?? null,
    firstName: (row.first_name as string | null) ?? null,
    points: toNumber(row.points),
    streak: toNumber(row.streak),
    bestStreak: toNumber(row.best_streak),
    lastDay: (row.last_day as string | null) ?? null,
    updatedTime: toDate(row.updated_time),
  };
}

function mapCheckinPointsRowNullable(row: Record<string, unknown> | null): CheckinPointsRow | null {
  return row ? mapCheckinPointsRow(row) : null;
}

export interface RecordCheckinInput {
  botId: bigint;
  chatId: bigint;
  userId: bigint;
  username: string | null;
  firstName: string | null;
  /** 签到日（Asia/Shanghai，YYYY-MM-DD，由 handler 计算传入） */
  day: string;
  /** 签到日前一天（用于连续天数判定） */
  yesterday: string;
  basePoints: number;
  streakBonus: number;
  maxStreakBonus: number;
}

export interface RecordCheckinResult {
  /** 当天已签到（幂等返回当前积分状态） */
  already: boolean;
  awarded: number;
  points: number;
  streak: number;
}

/**
 * 每日签到（幂等）：bot_checkins 按 (bot, chat, user, day) 唯一，重复签到零副作用；
 * bot_points 聚合行维护总积分与连续天数（last_day === yesterday → streak+1，否则重置为 1）。
 */
export async function recordCheckin(input: RecordCheckinInput): Promise<RecordCheckinResult> {
  await ensureGroupOpsTables();
  const insert = await executeRun(
    `INSERT INTO bot_checkins (bot_id, chat_id, user_id, day, points_awarded, consecutive, created_time)
     VALUES (?, ?, ?, ?, 0, 1, ?)
     ON CONFLICT(bot_id, chat_id, user_id, day) DO NOTHING`,
    [Number(input.botId), Number(input.chatId), Number(input.userId), input.day, dateText(new Date())],
  );
  if (insert.changes === 0) {
    const existing = await getCheckinPointsRow(input.botId, input.chatId, input.userId);
    return {
      already: true,
      awarded: 0,
      points: existing?.points ?? 0,
      streak: existing?.streak ?? 0,
    };
  }
  const previous = await getCheckinPointsRow(input.botId, input.chatId, input.userId);
  const consecutive = previous?.lastDay === input.yesterday ? (previous?.streak ?? 0) + 1 : 1;
  const bonus =
    consecutive > 1
      ? Math.min((consecutive - 1) * Math.max(0, input.streakBonus), Math.max(0, input.maxStreakBonus))
      : 0;
  const awarded = Math.max(1, input.basePoints) + bonus;
  await executeRun(
    `INSERT INTO bot_points (bot_id, chat_id, user_id, username, first_name, points, streak, best_streak, last_day, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(bot_id, chat_id, user_id) DO UPDATE SET
       username = excluded.username,
       first_name = excluded.first_name,
       points = bot_points.points + excluded.points,
       streak = excluded.streak,
       best_streak = MAX(bot_points.best_streak, excluded.best_streak),
       last_day = excluded.last_day,
       updated_time = excluded.updated_time`,
    [
      Number(input.botId),
      Number(input.chatId),
      Number(input.userId),
      input.username,
      input.firstName,
      awarded,
      consecutive,
      consecutive,
      input.day,
      dateText(new Date()),
    ],
  );
  const row = await getCheckinPointsRow(input.botId, input.chatId, input.userId);
  return {
    already: false,
    awarded,
    points: row?.points ?? awarded,
    streak: row?.streak ?? consecutive,
  };
}

/** 查询个人积分聚合行 */
export async function getCheckinPointsRow(
  botId: bigint,
  chatId: bigint,
  userId: bigint,
): Promise<CheckinPointsRow | null> {
  await ensureGroupOpsTables();
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM bot_points WHERE bot_id = ? AND chat_id = ? AND user_id = ?`,
    [Number(botId), Number(chatId), Number(userId)],
  );
  return mapCheckinPointsRowNullable(row);
}

/** 本群积分排行（Top N，按积分降序） */
export async function listTopPoints(
  botId: bigint,
  chatId: bigint,
  limit = 10,
): Promise<CheckinPointsRow[]> {
  await ensureGroupOpsTables();
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM bot_points WHERE bot_id = ? AND chat_id = ? ORDER BY points DESC, updated_time ASC LIMIT ?`,
    [Number(botId), Number(chatId), Math.min(50, Math.max(1, limit))],
  );
  return rows.map(mapCheckinPointsRow);
}

/** 管理员调整积分（delta 可为负，总分下限 0） */
export async function adjustPoints(input: {
  botId: bigint;
  chatId: bigint;
  userId: bigint;
  username: string | null;
  firstName: string | null;
  delta: number;
}): Promise<CheckinPointsRow | null> {
  await ensureGroupOpsTables();
  await executeRun(
    `INSERT INTO bot_points (bot_id, chat_id, user_id, username, first_name, points, streak, best_streak, last_day, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, NULL, ?)
     ON CONFLICT(bot_id, chat_id, user_id) DO UPDATE SET
       username = COALESCE(excluded.username, bot_points.username),
       first_name = COALESCE(excluded.first_name, bot_points.first_name),
       points = MAX(0, bot_points.points + excluded.points),
       updated_time = excluded.updated_time`,
    [
      Number(input.botId),
      Number(input.chatId),
      Number(input.userId),
      input.username,
      input.firstName,
      Math.trunc(input.delta),
      dateText(new Date()),
    ],
  );
  return getCheckinPointsRow(input.botId, input.chatId, input.userId);
}

// ---------------------------------------------------------------------------
// 群管家套件 · 关键词自动回复（bot_keywords）
// ---------------------------------------------------------------------------

export interface KeywordRow {
  id: bigint;
  botId: bigint;
  /** NULL = 机器人级全局规则 */
  chatId: bigint | null;
  keyword: string;
  matchType: "exact" | "contains" | "regex";
  replyText: string;
  enabled: boolean;
}

function mapKeywordRow(row: Record<string, unknown>): KeywordRow {
  const matchType = row.match_type === "exact" || row.match_type === "regex" ? row.match_type : "contains";
  return {
    id: toBigInt(row.id),
    botId: toBigInt(row.bot_id),
    chatId: row.chat_id === null || row.chat_id === undefined ? null : toBigInt(row.chat_id),
    keyword: String(row.keyword ?? ""),
    matchType,
    replyText: String(row.reply_text ?? ""),
    enabled: toBoolean(row.enabled),
  };
}

/** 加载生效关键词规则：本群规则在前、机器人全局规则在后，同类内 id 升序（先配置先匹配） */
export async function listEnabledKeywords(
  botId: bigint,
  chatId: bigint,
  options?: { includeDisabled?: boolean },
): Promise<KeywordRow[]> {
  await ensureGroupOpsTables();
  const enabledFilter = options?.includeDisabled ? "" : " AND enabled = 1";
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM bot_keywords WHERE bot_id = ?${enabledFilter} AND (chat_id = ? OR chat_id IS NULL)
     ORDER BY CASE WHEN chat_id IS NULL THEN 1 ELSE 0 END, id ASC`,
    [Number(botId), Number(chatId)],
  );
  return rows.map(mapKeywordRow);
}

export async function createKeyword(input: {
  botId: bigint;
  /** NULL = 全局规则（管理后台维护，聊天内指令固定传入当前群） */
  chatId: bigint | null;
  keyword: string;
  matchType: "exact" | "contains" | "regex";
  replyText: string;
  enabled?: boolean;
}): Promise<KeywordRow | null> {
  await ensureGroupOpsTables();
  const now = dateText(new Date());
  const result = await executeRun(
    `INSERT INTO bot_keywords (bot_id, chat_id, keyword, match_type, reply_text, enabled, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(input.botId),
      input.chatId === null ? null : Number(input.chatId),
      input.keyword,
      input.matchType,
      input.replyText,
      input.enabled === false ? 0 : 1,
      now,
      now,
    ],
  );
  const row = await queryOne<Record<string, unknown>>(`SELECT * FROM bot_keywords WHERE id = ?`, [
    result.lastInsertRowid,
  ]);
  return mapKeywordRowNullable(row);
}

function mapKeywordRowNullable(row: Record<string, unknown> | null): KeywordRow | null {
  return row ? mapKeywordRow(row) : null;
}

/** 删除关键词规则（按规则主键；chatId 传入时必须同群才允许删，防跨群误删） */
export async function deleteKeyword(botId: bigint, id: bigint, chatId?: bigint): Promise<boolean> {
  await ensureGroupOpsTables();
  const params: SqlParam[] = [Number(botId), Number(id)];
  let sql = `DELETE FROM bot_keywords WHERE bot_id = ? AND id = ?`;
  if (chatId !== undefined) {
    sql += ` AND chat_id = ?`;
    params.push(Number(chatId));
  }
  const result = await executeRun(sql, params);
  return result.changes > 0;
}

// ---------------------------------------------------------------------------
// 群管家套件 · 违规词防护（bot_badwords）
// ---------------------------------------------------------------------------

export interface BadwordRow {
  id: bigint;
  botId: bigint;
  /** NULL = 机器人级全局规则 */
  chatId: bigint | null;
  /** `re:` 前缀 = 正则匹配，否则子串忽略大小写 */
  pattern: string;
  note: string | null;
  enabled: boolean;
}

function mapBadwordRow(row: Record<string, unknown>): BadwordRow {
  return {
    id: toBigInt(row.id),
    botId: toBigInt(row.bot_id),
    chatId: row.chat_id === null || row.chat_id === undefined ? null : toBigInt(row.chat_id),
    pattern: String(row.pattern ?? ""),
    note: (row.note as string | null) ?? null,
    enabled: toBoolean(row.enabled),
  };
}

/** 加载生效违规词：本群规则在前、机器人全局规则在后 */
export async function listEnabledBadwords(
  botId: bigint,
  chatId: bigint,
  options?: { includeDisabled?: boolean },
): Promise<BadwordRow[]> {
  await ensureGroupOpsTables();
  const enabledFilter = options?.includeDisabled ? "" : " AND enabled = 1";
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT * FROM bot_badwords WHERE bot_id = ?${enabledFilter} AND (chat_id = ? OR chat_id IS NULL)
     ORDER BY CASE WHEN chat_id IS NULL THEN 1 ELSE 0 END, id ASC`,
    [Number(botId), Number(chatId)],
  );
  return rows.map(mapBadwordRow);
}

export async function createBadword(input: {
  botId: bigint;
  chatId: bigint | null;
  pattern: string;
  note: string | null;
  enabled?: boolean;
}): Promise<BadwordRow | null> {
  await ensureGroupOpsTables();
  const now = dateText(new Date());
  const result = await executeRun(
    `INSERT INTO bot_badwords (bot_id, chat_id, pattern, note, enabled, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(input.botId),
      input.chatId === null ? null : Number(input.chatId),
      input.pattern,
      input.note,
      input.enabled === false ? 0 : 1,
      now,
      now,
    ],
  );
  const row = await queryOne<Record<string, unknown>>(`SELECT * FROM bot_badwords WHERE id = ?`, [
    result.lastInsertRowid,
  ]);
  return row ? mapBadwordRow(row) : null;
}

export async function deleteBadword(botId: bigint, id: bigint, chatId?: bigint): Promise<boolean> {
  await ensureGroupOpsTables();
  const params: SqlParam[] = [Number(botId), Number(id)];
  let sql = `DELETE FROM bot_badwords WHERE bot_id = ? AND id = ?`;
  if (chatId !== undefined) {
    sql += ` AND chat_id = ?`;
    params.push(Number(chatId));
  }
  const result = await executeRun(sql, params);
  return result.changes > 0;
}

// ---------------------------------------------------------------------------
// v4.0.2 广告配置：广告本身的数据（标题/内容/媒体/置顶/调度），发布账号与目标
// 会话由机器人功能配置（bots.config.adBot）与机器人登记群组（group_bot_admins）
// 提供 —— 广告配置不承载任何机器人相关数据。
// ---------------------------------------------------------------------------

export type AdContentType = "text" | "media";
export type AdScheduleMode = "manual" | "once" | "interval";

/** 广告媒体项（v4.0.2）：文件存 StorageDriver（key），发布时由广告机器人经 Bot API
 * multipart 直传 Telegram 服务器（InputFile），与在 APP 中发布图文/视频一致 */
export interface AdMediaItem {
  type: "photo" | "video";
  /** StorageDriver 键（ad-media/ 前缀） */
  key: string;
  /** 原始文件名（Telegram 上传展示名） */
  name: string;
  /** 字节数 */
  size: number;
}

export interface AdButtonItem {
  /** 按钮文字（Telegram 内嵌按钮 label） */
  text: string;
  /** 按钮 URL（http(s) 或 tg://；发布时经点击追踪改写后携带） */
  url: string;
}

export interface AdCampaignRow {
  id: bigint;
  title: string;
  contentType: AdContentType;
  contentHtml: string;
  media: AdMediaItem[];
  /** 置顶广告开关：开启 = 发布后置顶，关闭 = 普通消息 */
  pin: boolean;
  /** v4.0.4 内嵌按钮（InlineKeyboard 行列；空 = 无按钮）。相册消息（≥2 件媒体）
   * 由 Telegram Bot API 限制不携带按钮，保存侧已校验拦截。 */
  buttons: AdButtonItem[][];
  scheduleMode: AdScheduleMode;
  scheduledAt: Date | null;
  intervalMinutes: number | null;
  nextRunAt: Date | null;
  enabled: boolean;
  lastRunAt: Date | null;
  lastError: string | null;
  /** v4.0.3 发布时段（北京时间，任一可空 = 不限）；调度与手动发布仅在该窗口内执行 */
  startAt: Date | null;
  endAt: Date | null;
  /** v4.0.3 发布价格（元；null = 未配置） */
  price: number | null;
  /** v4.0.3 佣金联盟开关：开启 = 联盟广告（发布带联盟头），关闭 = 普通广告 */
  allianceEnabled: boolean;
  /** v4.0.3 关联佣金联盟 id（ad_alliances.id；null = 未选择） */
  allianceId: bigint | null;
  createdTime: Date;
  updatedTime: Date;
}

export interface AdPublishLogRow {
  id: bigint;
  campaignId: bigint;
  chatId: string;
  chatTitle: string | null;
  messageId: number | null;
  pinned: boolean;
  unpinnedAt: Date | null;
  status: string;
  errorText: string | null;
  publishedAt: Date;
}

export interface AdCampaignInput {
  title: string;
  contentType: AdContentType;
  contentHtml: string;
  media: AdMediaItem[];
  pin: boolean;
  buttons: AdButtonItem[][];
  scheduleMode: AdScheduleMode;
  scheduledAt: Date | null;
  intervalMinutes: number | null;
  nextRunAt: Date | null;
  enabled: boolean;
  startAt: Date | null;
  endAt: Date | null;
  price: number | null;
  allianceEnabled: boolean;
  allianceId: bigint | null;
}

export type AdAllianceCommissionType = "rate" | "fixed";

/** v4.0.3 佣金联盟（ad_alliances 行）：名称/图标/介绍/佣金（比例或固定）/结算说明 */
export interface AdAllianceRow {
  id: bigint;
  name: string;
  /** 图标存储键（StorageDriver，空串 = 无图标；管理端经 /api/media/<key> 访问） */
  iconKey: string;
  description: string;
  commissionType: AdAllianceCommissionType;
  /** rate = 佣金比例（百分比，0-100）；fixed = 固定佣金（元，≥ 0） */
  commissionValue: number;
  /** 结算方式 / 结算时长说明（管理端展示，不进入发布消息） */
  settlementInfo: string;
  createdTime: Date;
  updatedTime: Date;
}

export interface AdAllianceInput {
  name: string;
  iconKey: string;
  description: string;
  commissionType: AdAllianceCommissionType;
  commissionValue: number;
  settlementInfo: string;
}

/**
 * v4.0.3 外部 API Key（api_keys 行）；鉴权按 SHA-256 哈希比对，
 * v4.0.5 起完整 Key 同时随 key_plain 存库（支持随时完整显示 + 复制）。
 */
export interface ApiKeyRow {
  id: bigint;
  name: string;
  /** SHA-256 十六进制哈希（鉴权比对用） */
  keyHash: string;
  /** 完整 Key（v4.0.5 起随库存储；旧版 Key 为 NULL，无法完整显示） */
  keyPlain: string | null;
  /** 展示用前缀（如 tgak-8f3a2b） */
  keyPrefix: string;
  /** 展示用后 4 位 */
  keySuffix: string;
  enabled: boolean;
  lastUsedAt: Date | null;
  createdTime: Date;
  updatedTime: Date;
}

const AD_CAMPAIGNS_COLUMNS =
  "id, title, content_type, content_html, media_json, pin, buttons_json, schedule_mode, scheduled_at, " +
  "interval_minutes, next_run_at, enabled, last_run_at, last_error, " +
  "start_at, end_at, price, alliance_enabled, alliance_id, created_time, updated_time";

let adTablesReady: Promise<void> | null = null;

/** v4.0.4 ad_campaigns 目标结构（与 prisma/schema.sql、sql-upgrade-v4.0.4.sql 一致） */
const AD_CAMPAIGNS_DDL = `CREATE TABLE IF NOT EXISTS "ad_campaigns" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "title" TEXT NOT NULL,
  "content_type" TEXT NOT NULL DEFAULT 'text',
  "content_html" TEXT NOT NULL DEFAULT '',
  "media_json" TEXT NOT NULL DEFAULT '[]',
  "pin" INTEGER NOT NULL DEFAULT 0,
  "buttons_json" TEXT NOT NULL DEFAULT '[]',
  "schedule_mode" TEXT NOT NULL DEFAULT 'manual',
  "scheduled_at" TEXT,
  "interval_minutes" INTEGER,
  "next_run_at" TEXT,
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "last_run_at" TEXT,
  "last_error" TEXT,
  "start_at" TEXT,
  "end_at" TEXT,
  "price" REAL,
  "alliance_enabled" INTEGER NOT NULL DEFAULT 0,
  "alliance_id" INTEGER,
  "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;

/** ad_campaigns 运行时列探测补齐（v4.0.3 新增 5 列 + v4.0.4 buttons_json；SQLite 无 ADD COLUMN IF NOT EXISTS） */
const AD_CAMPAIGNS_UPGRADE_COLUMNS: { column: string; ddl: string }[] = [
  { column: "start_at", ddl: `ALTER TABLE "ad_campaigns" ADD COLUMN "start_at" TEXT` },
  { column: "end_at", ddl: `ALTER TABLE "ad_campaigns" ADD COLUMN "end_at" TEXT` },
  { column: "price", ddl: `ALTER TABLE "ad_campaigns" ADD COLUMN "price" REAL` },
  { column: "alliance_enabled", ddl: `ALTER TABLE "ad_campaigns" ADD COLUMN "alliance_enabled" INTEGER NOT NULL DEFAULT 0` },
  { column: "alliance_id", ddl: `ALTER TABLE "ad_campaigns" ADD COLUMN "alliance_id" INTEGER` },
  { column: "buttons_json", ddl: `ALTER TABLE "ad_campaigns" ADD COLUMN "buttons_json" TEXT NOT NULL DEFAULT '[]'` },
];

/** api_keys 运行时列探测补齐（v4.0.5 key_plain；SQLite 无 ADD COLUMN IF NOT EXISTS） */
const AD_API_KEY_UPGRADE_COLUMNS: { column: string; ddl: string }[] = [
  { column: "key_plain", ddl: `ALTER TABLE "api_keys" ADD COLUMN "key_plain" TEXT` },
];

/**
 * 广告表幂等就绪（node:sqlite 与 D1 双端）：
 * 1) 表不存在 → 按新结构建表；2) 旧结构（v4.0.0/v4.0.1 的 bot_id/buttons/targets
 * 列布局，缺 content_html）→ 数据保留重建：建影子表 → 按新列映射拷贝 → 换名，
 * 旧 URL 媒体无法迁移为上传件（media_json 置空，正文保留为说明文案）。
 * 3) 新结构 → 直接返回。每 isolate 仅执行一次（成功后缓存 Promise）。
 */
export function ensureAdTables(): Promise<void> {
  if (!adTablesReady) {
    adTablesReady = (async () => {
      await executeRun(AD_CAMPAIGNS_DDL);
      await executeRun(
        `CREATE INDEX IF NOT EXISTS "idx_ad_campaigns_due" ON "ad_campaigns"("enabled", "next_run_at")`,
      );
      await executeRun(
        `CREATE TABLE IF NOT EXISTS "ad_publish_logs" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "campaign_id" INTEGER NOT NULL,
          "chat_id" TEXT NOT NULL,
          "chat_title" TEXT,
          "message_id" INTEGER,
          "pinned" BOOLEAN NOT NULL DEFAULT 0,
          "unpinned_at" DATETIME,
          "status" TEXT NOT NULL,
          "error_text" TEXT,
          "published_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
      );
      await executeRun(
        `CREATE INDEX IF NOT EXISTS "idx_ad_publish_logs_campaign" ON "ad_publish_logs"("campaign_id", "published_at" DESC)`,
      );
      // v4.0.3 佣金联盟（广告配置页维护，广告开启联盟开关后引用）
      await executeRun(
        `CREATE TABLE IF NOT EXISTS "ad_alliances" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "name" TEXT NOT NULL,
          "icon_key" TEXT NOT NULL DEFAULT '',
          "description" TEXT NOT NULL DEFAULT '',
          "commission_type" TEXT NOT NULL DEFAULT 'rate',
          "commission_value" REAL NOT NULL DEFAULT 0,
          "settlement_info" TEXT NOT NULL DEFAULT '',
          "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
      );
      // v4.0.3 广告点击统计：发布时正文/文案 http(s) 链接改写为本系统跳转令牌，
      // 点击时先落库再 302 到原地址（不采集任何用户 PII，仅记录广告与目标 URL）
      await executeRun(
        `CREATE TABLE IF NOT EXISTS "ad_click_logs" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "campaign_id" INTEGER NOT NULL,
          "url" TEXT NOT NULL,
          "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
      );
      await executeRun(
        `CREATE INDEX IF NOT EXISTS "idx_ad_click_logs_campaign" ON "ad_click_logs"("campaign_id", "created_time" DESC)`,
      );
      // v4.0.3 外部发布 API Key（鉴权按 key_hash 比对；v4.0.5 起完整 Key 随 key_plain 存库，
      // 支持管理后台随时完整显示 + 复制；旧版 Key 该列为 NULL）
      await executeRun(
        `CREATE TABLE IF NOT EXISTS "api_keys" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "name" TEXT NOT NULL,
          "key_hash" TEXT NOT NULL,
          "key_plain" TEXT,
          "key_prefix" TEXT NOT NULL,
          "key_suffix" TEXT NOT NULL,
          "enabled" INTEGER NOT NULL DEFAULT 1,
          "last_used_at" TEXT,
          "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updated_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
      );
      await executeRun(
        `CREATE UNIQUE INDEX IF NOT EXISTS "idx_api_keys_hash" ON "api_keys"("key_hash")`,
      );
      // v4.0.5 API Key 调用统计流水：外部发布接口每次调用一行（成败/状态码/响应时长/IP/摘要）
      await executeRun(
        `CREATE TABLE IF NOT EXISTS "api_key_call_logs" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "key_id" INTEGER NOT NULL,
          "success" INTEGER NOT NULL DEFAULT 0,
          "status_code" INTEGER,
          "latency_ms" INTEGER,
          "ip" TEXT,
          "detail" TEXT,
          "created_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
      );
      await executeRun(
        `CREATE INDEX IF NOT EXISTS "idx_api_key_call_logs_key" ON "api_key_call_logs"("key_id", "created_time" DESC)`,
      );
      // v4.0.3 列探测：v4.0.2 结构（有 content_html 但无 start_at 等）→ 裸 ALTER 补齐
      //（SQLite 无 ADD COLUMN IF NOT EXISTS；探测后仅补缺失列，重复执行零写入）
      const columns = await queryAll<{ name: unknown }>(`PRAGMA table_info(ad_campaigns)`);
      const names = columns.map((column) => String(column.name));
      for (const extra of AD_CAMPAIGNS_UPGRADE_COLUMNS) {
        if (!names.includes(extra.column)) await executeRun(extra.ddl);
      }
      // v4.0.5 列探测：api_keys.key_plain（旧库裸 ALTER 补齐，重复执行零写入）
      const apiKeyColumns = await queryAll<{ name: unknown }>(`PRAGMA table_info(api_keys)`);
      const apiKeyNames = apiKeyColumns.map((column) => String(column.name));
      for (const extra of AD_API_KEY_UPGRADE_COLUMNS) {
        if (!apiKeyNames.includes(extra.column)) await executeRun(extra.ddl);
      }
      // 旧结构重建探测：v4.0.0/4.0.1 的表带 bot_id / content_text，缺 content_html
      if (!names.includes("content_html")) {
        console.log("[ad] 检测到旧结构 ad_campaigns（v4.0.0/4.0.1），执行数据保留重建…");
        await executeRun(`DROP TABLE IF EXISTS "ad_campaigns_v402"`);
        await executeRun(AD_CAMPAIGNS_DDL.replace("ad_campaigns", "ad_campaigns_v402"));
        await executeRun(
          `INSERT INTO ad_campaigns_v402
             (id, title, content_type, content_html, media_json, pin, schedule_mode,
              scheduled_at, interval_minutes, next_run_at, enabled, last_run_at, last_error,
              created_time, updated_time)
           SELECT id, title,
             CASE WHEN content_type = 'text' THEN 'text' ELSE 'media' END,
             COALESCE(content_text, ''),
             '[]',
             CASE WHEN publish_mode = 'pin' THEN 1 ELSE 0 END,
             schedule_mode, scheduled_at, interval_minutes, next_run_at,
             enabled, last_run_at, last_error, created_time, updated_time
           FROM ad_campaigns`,
        );
        await executeRun(`DROP TABLE "ad_campaigns"`);
        await executeRun(`ALTER TABLE "ad_campaigns_v402" RENAME TO "ad_campaigns"`);
        await executeRun(
          `CREATE INDEX IF NOT EXISTS "idx_ad_campaigns_due" ON "ad_campaigns"("enabled", "next_run_at")`,
        );
      }
    })().catch((error: unknown) => {
      adTablesReady = null;
      throw error;
    });
  }
  return adTablesReady;
}

function parseAdMedia(raw: unknown, campaignId: bigint): AdMediaItem[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error("media_json 不是数组");
    return parsed.map((item) => {
      const media = item as { type?: unknown; key?: unknown; name?: unknown; size?: unknown };
      return {
        type: media.type === "video" ? "video" : "photo",
        key: String(media.key ?? ""),
        name: String(media.name ?? ""),
        size: Number(media.size ?? 0),
      };
    });
  } catch (error) {
    console.error(`[ad] 广告 #${String(campaignId)} media_json 解析失败：`, error);
    return [];
  }
}

/** v4.0.4 内嵌按钮 JSON（行列结构 [[{text,url},…],…]）→ 结构化；坏数据按空处理并记录 */
function parseAdButtons(raw: unknown, campaignId: bigint): AdButtonItem[][] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error("buttons_json 不是数组");
    return parsed.map((row) => {
      if (!Array.isArray(row)) throw new Error("按钮行不是数组");
      return (row as { text?: unknown; url?: unknown }[]).map((button) => ({
        text: String(button?.text ?? ""),
        url: String(button?.url ?? ""),
      }));
    });
  } catch (error) {
    console.error(`[ad] 广告 #${String(campaignId)} buttons_json 解析失败：`, error);
    return [];
  }
}

function mapAdCampaign(row: Record<string, unknown>): AdCampaignRow {
  const id = toBigInt(row.id);
  const contentTypeRaw = String(row.content_type ?? "text");
  const scheduleModeRaw = String(row.schedule_mode ?? "manual");
  return {
    id,
    title: (row.title as string) ?? "",
    contentType: contentTypeRaw === "media" ? "media" : "text",
    contentHtml: (row.content_html as string) ?? "",
    media: parseAdMedia(row.media_json, id),
    pin: toBoolean(row.pin),
    buttons: parseAdButtons(row.buttons_json, id),
    scheduleMode:
      scheduleModeRaw === "once" || scheduleModeRaw === "interval" ? scheduleModeRaw : "manual",
    scheduledAt: toDateOrNull(row.scheduled_at),
    intervalMinutes:
      row.interval_minutes === null || row.interval_minutes === undefined
        ? null
        : Number(row.interval_minutes),
    nextRunAt: toDateOrNull(row.next_run_at),
    enabled: toBoolean(row.enabled),
    lastRunAt: toDateOrNull(row.last_run_at),
    lastError: (row.last_error as string | null) ?? null,
    startAt: toDateOrNull(row.start_at),
    endAt: toDateOrNull(row.end_at),
    price:
      row.price === null || row.price === undefined || row.price === ""
        ? null
        : Number(row.price),
    allianceEnabled: toBoolean(row.alliance_enabled),
    allianceId: row.alliance_id === null || row.alliance_id === undefined ? null : toBigInt(row.alliance_id),
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

function mapAdPublishLog(row: Record<string, unknown>): AdPublishLogRow {
  return {
    id: toBigInt(row.id),
    campaignId: toBigInt(row.campaign_id),
    chatId: String(row.chat_id ?? ""),
    chatTitle: (row.chat_title as string | null) ?? null,
    messageId:
      row.message_id === null || row.message_id === undefined ? null : Number(row.message_id),
    pinned: toBoolean(row.pinned),
    unpinnedAt: toDateOrNull(row.unpinned_at),
    status: String(row.status ?? ""),
    errorText: (row.error_text as string | null) ?? null,
    publishedAt: toDate(row.published_at),
  };
}

export async function listAdCampaigns(): Promise<AdCampaignRow[]> {
  await ensureAdTables();
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT ${AD_CAMPAIGNS_COLUMNS} FROM ad_campaigns ORDER BY id DESC`,
  );
  return rows.map(mapAdCampaign);
}

export async function listDueAdCampaigns(nowIso: string): Promise<AdCampaignRow[]> {
  await ensureAdTables();
  // v4.0.3 发布时段窗口：start_at/end_at 任一可空 = 不限；
  // 窗口内才到期（窗口外静默跳过，interval 任务保留 next_run_at 不受污染）
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT ${AD_CAMPAIGNS_COLUMNS} FROM ad_campaigns
     WHERE enabled = 1 AND schedule_mode IN ('once', 'interval')
       AND next_run_at IS NOT NULL AND next_run_at <= ?
       AND (start_at IS NULL OR start_at <= ?)
       AND (end_at IS NULL OR end_at >= ?)
     ORDER BY next_run_at ASC LIMIT 20`,
    [nowIso, nowIso, nowIso],
  );
  return rows.map(mapAdCampaign);
}

export async function getAdCampaign(id: bigint): Promise<AdCampaignRow | null> {
  await ensureAdTables();
  const row = await queryOne<Record<string, unknown>>(
    `SELECT ${AD_CAMPAIGNS_COLUMNS} FROM ad_campaigns WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapAdCampaign(row) : null;
}

export async function createAdCampaign(input: AdCampaignInput): Promise<AdCampaignRow | null> {
  await ensureAdTables();
  const now = dateText(new Date());
  const result = await executeRun(
    `INSERT INTO ad_campaigns
       (title, content_type, content_html, media_json, pin, buttons_json, schedule_mode,
        scheduled_at, interval_minutes, next_run_at, enabled,
        start_at, end_at, price, alliance_enabled, alliance_id, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.title,
      input.contentType,
      input.contentHtml,
      JSON.stringify(input.media),
      input.pin ? 1 : 0,
      JSON.stringify(input.buttons),
      input.scheduleMode,
      input.scheduledAt ? dateText(input.scheduledAt) : null,
      input.intervalMinutes,
      input.nextRunAt ? dateText(input.nextRunAt) : null,
      input.enabled ? 1 : 0,
      input.startAt ? dateText(input.startAt) : null,
      input.endAt ? dateText(input.endAt) : null,
      input.price,
      input.allianceEnabled ? 1 : 0,
      input.allianceId === null ? null : Number(input.allianceId),
      now,
      now,
    ],
  );
  if (result.changes !== 1) return null;
  return getAdCampaign(BigInt(result.lastInsertRowid));
}

export async function updateAdCampaign(
  id: bigint,
  input: AdCampaignInput,
): Promise<AdCampaignRow | null> {
  await ensureAdTables();
  await executeRun(
    `UPDATE ad_campaigns SET
       title = ?, content_type = ?, content_html = ?, media_json = ?, pin = ?, buttons_json = ?,
       schedule_mode = ?, scheduled_at = ?, interval_minutes = ?, next_run_at = ?,
       enabled = ?, start_at = ?, end_at = ?, price = ?,
       alliance_enabled = ?, alliance_id = ?, updated_time = ?
     WHERE id = ?`,
    [
      input.title,
      input.contentType,
      input.contentHtml,
      JSON.stringify(input.media),
      input.pin ? 1 : 0,
      JSON.stringify(input.buttons),
      input.scheduleMode,
      input.scheduledAt ? dateText(input.scheduledAt) : null,
      input.intervalMinutes,
      input.nextRunAt ? dateText(input.nextRunAt) : null,
      input.enabled ? 1 : 0,
      input.startAt ? dateText(input.startAt) : null,
      input.endAt ? dateText(input.endAt) : null,
      input.price,
      input.allianceEnabled ? 1 : 0,
      input.allianceId === null ? null : Number(input.allianceId),
      dateText(new Date()),
      Number(id),
    ],
  );
  return getAdCampaign(id);
}

export async function setAdCampaignEnabled(id: bigint, enabled: boolean): Promise<boolean> {
  await ensureAdTables();
  const result = await executeRun(
    `UPDATE ad_campaigns SET enabled = ?, updated_time = ? WHERE id = ?`,
    [enabled ? 1 : 0, dateText(new Date()), Number(id)],
  );
  return result.changes > 0;
}

export async function markAdCampaignRun(input: {
  id: bigint;
  lastRunAt: Date;
  nextRunAt: Date | null;
  lastError: string | null;
}): Promise<void> {
  await ensureAdTables();
  await executeRun(
    `UPDATE ad_campaigns SET last_run_at = ?, next_run_at = ?, last_error = ?, updated_time = ?
     WHERE id = ?`,
    [
      dateText(input.lastRunAt),
      input.nextRunAt ? dateText(input.nextRunAt) : null,
      input.lastError,
      dateText(new Date()),
      Number(input.id),
    ],
  );
}

export async function deleteAdCampaign(id: bigint): Promise<boolean> {
  await ensureAdTables();
  await executeRun(`DELETE FROM ad_publish_logs WHERE campaign_id = ?`, [Number(id)]);
  await executeRun(`DELETE FROM ad_click_logs WHERE campaign_id = ?`, [Number(id)]);
  const result = await executeRun(`DELETE FROM ad_campaigns WHERE id = ?`, [Number(id)]);
  return result.changes > 0;
}

export async function insertAdPublishLog(input: {
  campaignId: bigint;
  chatId: string;
  chatTitle: string | null;
  messageId: number | null;
  pinned: boolean;
  status: string;
  errorText: string | null;
  publishedAt: Date;
}): Promise<AdPublishLogRow | null> {
  await ensureAdTables();
  const result = await executeRun(
    `INSERT INTO ad_publish_logs
       (campaign_id, chat_id, chat_title, message_id, pinned, status, error_text, published_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(input.campaignId),
      input.chatId,
      input.chatTitle,
      input.messageId,
      input.pinned ? 1 : 0,
      input.status,
      input.errorText,
      dateText(input.publishedAt),
    ],
  );
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM ad_publish_logs WHERE id = ?`,
    [result.lastInsertRowid],
  );
  return row ? mapAdPublishLog(row) : null;
}

export async function listAdPublishLogs(
  campaignId?: bigint,
  limit = 100,
): Promise<AdPublishLogRow[]> {
  await ensureAdTables();
  const safeLimit = Math.min(Math.max(limit, 1), 500);
  const rows = campaignId
    ? await queryAll<Record<string, unknown>>(
        `SELECT * FROM ad_publish_logs WHERE campaign_id = ?
         ORDER BY id DESC LIMIT ?`,
        [Number(campaignId), safeLimit],
      )
    : await queryAll<Record<string, unknown>>(
        `SELECT * FROM ad_publish_logs ORDER BY id DESC LIMIT ?`,
        [safeLimit],
      );
  return rows.map(mapAdPublishLog);
}

export async function markAdPublishLogUnpinned(id: bigint): Promise<boolean> {
  await ensureAdTables();
  const result = await executeRun(
    `UPDATE ad_publish_logs SET unpinned_at = ? WHERE id = ? AND pinned = 1 AND unpinned_at IS NULL`,
    [dateText(new Date()), Number(id)],
  );
  return result.changes > 0;
}

/**
 * v4.0.4 指定广告在指定会话当前仍置顶的发布日志（至多 1 条，取最新）。
 * 重复发布置顶广告前先查本条 → unpin 旧消息再 pin 新消息，
 * 保证同一广告在同一会话始终只有一条置顶（不同广告互不影响）。
 */
export async function getActivePinnedAdLog(
  campaignId: bigint,
  chatId: string,
): Promise<AdPublishLogRow | null> {
  await ensureAdTables();
  const row = await queryOne<Record<string, unknown>>(
    `SELECT * FROM ad_publish_logs
     WHERE campaign_id = ? AND chat_id = ? AND pinned = 1
       AND unpinned_at IS NULL AND message_id IS NOT NULL
     ORDER BY id DESC LIMIT 1`,
    [Number(campaignId), chatId],
  );
  return row ? mapAdPublishLog(row) : null;
}

// —— v4.0.3 佣金联盟（ad_alliances）CRUD ——

const AD_ALLIANCE_COLUMNS =
  "id, name, icon_key, description, commission_type, commission_value, settlement_info, " +
  "created_time, updated_time";

function mapAdAlliance(row: Record<string, unknown>): AdAllianceRow {
  const commissionTypeRaw = String(row.commission_type ?? "rate");
  return {
    id: toBigInt(row.id),
    name: (row.name as string) ?? "",
    iconKey: (row.icon_key as string) ?? "",
    description: (row.description as string) ?? "",
    commissionType: commissionTypeRaw === "fixed" ? "fixed" : "rate",
    commissionValue: Number(row.commission_value ?? 0),
    settlementInfo: (row.settlement_info as string) ?? "",
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

export async function listAdAlliances(): Promise<AdAllianceRow[]> {
  await ensureAdTables();
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT ${AD_ALLIANCE_COLUMNS} FROM ad_alliances ORDER BY id DESC`,
  );
  return rows.map(mapAdAlliance);
}

export async function getAdAlliance(id: bigint): Promise<AdAllianceRow | null> {
  await ensureAdTables();
  const row = await queryOne<Record<string, unknown>>(
    `SELECT ${AD_ALLIANCE_COLUMNS} FROM ad_alliances WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapAdAlliance(row) : null;
}

export async function createAdAlliance(input: AdAllianceInput): Promise<AdAllianceRow | null> {
  await ensureAdTables();
  const now = dateText(new Date());
  const result = await executeRun(
    `INSERT INTO ad_alliances
       (name, icon_key, description, commission_type, commission_value, settlement_info,
        created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.name,
      input.iconKey,
      input.description,
      input.commissionType,
      input.commissionValue,
      input.settlementInfo,
      now,
      now,
    ],
  );
  if (result.changes !== 1) return null;
  const row = await queryOne<Record<string, unknown>>(
    `SELECT ${AD_ALLIANCE_COLUMNS} FROM ad_alliances WHERE id = ?`,
    [result.lastInsertRowid],
  );
  return row ? mapAdAlliance(row) : null;
}

export async function updateAdAlliance(
  id: bigint,
  input: AdAllianceInput,
): Promise<AdAllianceRow | null> {
  await ensureAdTables();
  await executeRun(
    `UPDATE ad_alliances SET
       name = ?, icon_key = ?, description = ?, commission_type = ?,
       commission_value = ?, settlement_info = ?, updated_time = ?
     WHERE id = ?`,
    [
      input.name,
      input.iconKey,
      input.description,
      input.commissionType,
      input.commissionValue,
      input.settlementInfo,
      dateText(new Date()),
      Number(id),
    ],
  );
  return getAdAlliance(id);
}

export async function deleteAdAlliance(id: bigint): Promise<boolean> {
  await ensureAdTables();
  const result = await executeRun(`DELETE FROM ad_alliances WHERE id = ?`, [Number(id)]);
  return result.changes > 0;
}

/** 引用某佣金联盟的广告数（alliance_enabled=1 且 alliance_id=id；删除前守卫用） */
export async function countAdCampaignsByAlliance(id: bigint): Promise<number> {
  await ensureAdTables();
  const row = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ad_campaigns WHERE alliance_enabled = 1 AND alliance_id = ?`,
    [Number(id)],
  );
  return Number(row?.total ?? 0);
}

// —— v4.0.3 广告统计（发布流水/点击流水全量聚合） ——

export interface AdPublishStats {
  /** 全部发布记录数（含失败） */
  total: number;
  /** 成功送达的目标会话数 */
  success: number;
  lastPublishedAt: Date | null;
}

export async function getAdPublishStatsMap(): Promise<Map<string, AdPublishStats>> {
  await ensureAdTables();
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT campaign_id,
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success,
       MAX(published_at) AS last_published_at
     FROM ad_publish_logs GROUP BY campaign_id`,
  );
  const map = new Map<string, AdPublishStats>();
  for (const row of rows) {
    map.set(String(row.campaign_id), {
      total: Number(row.total ?? 0),
      success: Number(row.success ?? 0),
      lastPublishedAt: toDateOrNull(row.last_published_at),
    });
  }
  return map;
}

export interface AdClickStats {
  clicks: number;
  lastClickedAt: Date | null;
}

export async function getAdClickStatsMap(): Promise<Map<string, AdClickStats>> {
  await ensureAdTables();
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT campaign_id, COUNT(*) AS clicks, MAX(created_time) AS last_clicked_at
     FROM ad_click_logs GROUP BY campaign_id`,
  );
  const map = new Map<string, AdClickStats>();
  for (const row of rows) {
    map.set(String(row.campaign_id), {
      clicks: Number(row.clicks ?? 0),
      lastClickedAt: toDateOrNull(row.last_clicked_at),
    });
  }
  return map;
}

export async function insertAdClickLog(campaignId: bigint, url: string): Promise<void> {
  await ensureAdTables();
  await executeRun(
    `INSERT INTO ad_click_logs (campaign_id, url, created_time) VALUES (?, ?, ?)`,
    [Number(campaignId), url, dateText(new Date())],
  );
}

// —— v4.0.3 外部发布 API Key（api_keys）CRUD ——

const API_KEY_COLUMNS =
  "id, name, key_hash, key_plain, key_prefix, key_suffix, enabled, last_used_at, created_time, updated_time";

function mapApiKey(row: Record<string, unknown>): ApiKeyRow {
  return {
    id: toBigInt(row.id),
    name: (row.name as string) ?? "",
    keyHash: (row.key_hash as string) ?? "",
    keyPlain: (row.key_plain as string | null) ?? null,
    keyPrefix: (row.key_prefix as string) ?? "",
    keySuffix: (row.key_suffix as string) ?? "",
    enabled: toBoolean(row.enabled),
    lastUsedAt: toDateOrNull(row.last_used_at),
    createdTime: toDate(row.created_time),
    updatedTime: toDate(row.updated_time),
  };
}

export async function listApiKeys(): Promise<ApiKeyRow[]> {
  await ensureAdTables();
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT ${API_KEY_COLUMNS} FROM api_keys ORDER BY id DESC`,
  );
  return rows.map(mapApiKey);
}

export async function getApiKeyByHash(keyHash: string): Promise<ApiKeyRow | null> {
  await ensureAdTables();
  const row = await queryOne<Record<string, unknown>>(
    `SELECT ${API_KEY_COLUMNS} FROM api_keys WHERE key_hash = ?`,
    [keyHash],
  );
  return row ? mapApiKey(row) : null;
}

export async function getApiKey(id: bigint): Promise<ApiKeyRow | null> {
  await ensureAdTables();
  const row = await queryOne<Record<string, unknown>>(
    `SELECT ${API_KEY_COLUMNS} FROM api_keys WHERE id = ?`,
    [Number(id)],
  );
  return row ? mapApiKey(row) : null;
}

export async function createApiKeyRecord(input: {
  name: string;
  keyHash: string;
  keyPlain: string;
  keyPrefix: string;
  keySuffix: string;
}): Promise<ApiKeyRow | null> {
  await ensureAdTables();
  const now = dateText(new Date());
  const result = await executeRun(
    `INSERT INTO api_keys (name, key_hash, key_plain, key_prefix, key_suffix, enabled, created_time, updated_time)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    [input.name, input.keyHash, input.keyPlain, input.keyPrefix, input.keySuffix, now, now],
  );
  if (result.changes !== 1) return null;
  return getApiKey(BigInt(result.lastInsertRowid));
}

export async function setApiKeyEnabled(id: bigint, enabled: boolean): Promise<boolean> {
  await ensureAdTables();
  const result = await executeRun(
    `UPDATE api_keys SET enabled = ?, updated_time = ? WHERE id = ?`,
    [enabled ? 1 : 0, dateText(new Date()), Number(id)],
  );
  return result.changes > 0;
}

export async function touchApiKeyUsed(id: bigint): Promise<void> {
  await ensureAdTables();
  await executeRun(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`, [
    dateText(new Date()),
    Number(id),
  ]);
}

export async function deleteApiKey(id: bigint): Promise<boolean> {
  await ensureAdTables();
  const result = await executeRun(`DELETE FROM api_keys WHERE id = ?`, [Number(id)]);
  return result.changes > 0;
}

// —— v4.0.5 API Key 调用统计（api_key_call_logs，外部发布接口每次调用一行） ——

/**
 * 记录一次外部接口调用（鉴权成功后的所有结果均记录：发布全部成功 success=1，
 * 其余 —— 参数错误/广告不存在/发布异常/部分目标失败 —— success=0）。
 */
export async function recordApiKeyCall(
  keyId: bigint,
  input: {
    success: boolean;
    statusCode: number;
    latencyMs: number;
    ip: string | null;
    detail: string | null;
  },
): Promise<void> {
  await ensureAdTables();
  await executeRun(
    `INSERT INTO api_key_call_logs (key_id, success, status_code, latency_ms, ip, detail, created_time)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(keyId),
      input.success ? 1 : 0,
      input.statusCode,
      input.latencyMs,
      input.ip,
      input.detail,
      dateText(new Date()),
    ],
  );
}

export interface ApiKeyCallStats {
  keyId: string;
  total: number;
  successCount: number;
  failedCount: number;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastIp: string | null;
  lastCallAt: Date | null;
}

/** 全部 Key 的调用统计聚合（GROUP BY key_id，管理列表展开区一次取齐） */
export async function getApiKeyCallStatsMap(): Promise<Map<string, ApiKeyCallStats>> {
  await ensureAdTables();
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT key_id,
       COUNT(*) AS total,
       SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS success_count,
       SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failed_count,
       AVG(latency_ms) AS avg_latency_ms
     FROM api_key_call_logs GROUP BY key_id`,
  );
  const map = new Map<string, ApiKeyCallStats>();
  for (const row of rows) {
    map.set(String(row.key_id), {
      keyId: String(row.key_id),
      total: Number(row.total ?? 0),
      successCount: Number(row.success_count ?? 0),
      failedCount: Number(row.failed_count ?? 0),
      avgLatencyMs: row.avg_latency_ms === null || row.avg_latency_ms === undefined ? null : Math.round(Number(row.avg_latency_ms)),
      lastLatencyMs: null,
      lastIp: null,
      lastCallAt: null,
    });
  }
  // 最近一次调用的时长/IP/时间（每 key 一条，keys 数量有限）
  const latest = await queryAll<Record<string, unknown>>(
    `SELECT l.key_id, l.latency_ms, l.ip, l.created_time
     FROM api_key_call_logs l
     JOIN (
       SELECT key_id, MAX(id) AS max_id FROM api_key_call_logs GROUP BY key_id
     ) m ON m.key_id = l.key_id AND m.max_id = l.id`,
  );
  for (const row of latest) {
    const stats = map.get(String(row.key_id));
    if (!stats) continue;
    stats.lastLatencyMs = row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms);
    stats.lastIp = (row.ip as string | null) ?? null;
    stats.lastCallAt = toDateOrNull(row.created_time);
  }
  return map;
}

export interface ApiKeyCallLogItem {
  success: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  ip: string | null;
  detail: string | null;
  createdTime: Date;
}

/** 单个 Key 的最近调用明细（管理列表展开区展示，默认最近 10 条） */
export async function listRecentApiKeyCalls(keyId: bigint, limit = 10): Promise<ApiKeyCallLogItem[]> {
  await ensureAdTables();
  const rows = await queryAll<Record<string, unknown>>(
    `SELECT success, status_code, latency_ms, ip, detail, created_time
     FROM api_key_call_logs WHERE key_id = ? ORDER BY id DESC LIMIT ?`,
    [Number(keyId), limit],
  );
  return rows.map((row) => ({
    success: toBoolean(row.success),
    statusCode: row.status_code === null || row.status_code === undefined ? null : Number(row.status_code),
    latencyMs: row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
    ip: (row.ip as string | null) ?? null,
    detail: (row.detail as string | null) ?? null,
    createdTime: toDate(row.created_time),
  }));
}
