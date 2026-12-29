import type { BotTextDef } from "@/services/bot-messages";

/** 运行期错误/不可用提示文案 */
function d(key: string, label: string, defaultValue: string, en: string, description = ""): BotTextDef {
  return { key, group: "errors", label, defaultValue, en, description };
}

export const ERROR_TEXTS: BotTextDef[] = [
  d("ai_unavailable", "AI 客服 · 服务不可用", "🤖 AI 服务暂时不可用，请稍后再试或联系管理员。", "🤖 The AI service is temporarily unavailable. Please try again later or contact the admin.", "场景：AI 客服调用失败（非限流）时的回复。置空 = 不回复。"),
];
