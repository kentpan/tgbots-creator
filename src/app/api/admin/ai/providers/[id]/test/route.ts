import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getCurrentAdmin, hasPermission, logOperation } from "@/lib/auth";
import { aiChatCompletion } from "@/services/ai-client";
import { getAiProvider } from "@/services/ai-config";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * AI 提供方连通性测试：向该 provider 发起一次真实的最小化 chat/completions 请求。
 *
 * 前端 ai-page-client.tsx 的「测试」按钮调用本路由，期望响应体：
 * { ok, data?: { model, content, total_tokens, duration_ms } | null, error?: string }
 *
 * 注意：本文件必须存在 —— 缺失时请求会落到 /api/[...path] 兜底路由，
 * 返回 { ok:false, error:"Not Found" }，与「API 不可用」语义混淆。
 * （历史上 .gitignore 的无锚点 `test` 规则曾把本目录静默忽略，导致无法提交部署。）
 */
export async function POST(_request: Request, context: RouteContext): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  if (!hasPermission(admin, "ai:manage")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 403 });
  }

  const { id } = await context.params;
  let providerId: bigint;
  try {
    providerId = BigInt(id);
  } catch {
    return NextResponse.json({ ok: false, error: "ID 不合法" }, { status: 400 });
  }

  const provider = await getAiProvider(providerId);
  if (!provider) {
    return NextResponse.json({ ok: false, error: "AI 提供方不存在" }, { status: 404 });
  }

  const result = await aiChatCompletion({
    providerId,
    messages: [
      { role: "system", content: "You are a connectivity check assistant. Reply with the exact text: OK" },
      { role: "user", content: "Reply with the exact text: OK" },
    ],
    scene: "test",
    maxTokens: 16,
    temperature: 0,
    timeoutMs: 20000,
  });

  if (!result.ok) {
    return NextResponse.json({ ok: false, data: null, error: result.error ?? "测试失败" });
  }

  const requestHeaders = await headers();
  await logOperation(admin, {
    action: "测试 AI 提供方",
    target: provider.name,
    detail: `模型 ${result.model} 响应成功（${result.durationMs}ms / ${result.totalTokens} tokens）`,
    headers: requestHeaders,
  });

  return NextResponse.json({
    ok: true,
    data: {
      model: result.model,
      content: result.content,
      total_tokens: result.totalTokens,
      duration_ms: result.durationMs,
    },
  });
}
