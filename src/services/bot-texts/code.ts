import type { BotTextDef } from "@/services/bot-messages";

/**
 * 验证码输入（私聊 / 群内回复输码）与验证结果文案。
 * 变量：{{var}} 取运行时值；{{#var}}…{{/var}} = 该变量非空时才输出其中的行。
 */
function d(key: string, label: string, defaultValue: string, en: string, description = ""): BotTextDef {
  return { key, group: "code", label, defaultValue, en, description };
}

export const CODE_TEXTS: BotTextDef[] = [
  d("group_prompt_default", "验证提示默认正文", "🔐 请输入验证码完成验证\n\n请直接在下方输入框发送验证码，无需回复本消息。", "🔐 Please enter the verification code\n\nJust type the code in the input box below — no need to reply to this message.", "场景：群组未单独设置「提示文案」时，私聊/群内验证提示使用的正文。"),
  d("code_line", "验证码展示行", "您的入群验证码：<b>{{code}}</b>", "Your join verification code: <b>{{code}}</b>", "场景：自动验证码方式下提示中展示验证码的一行。HTML 标记；变量：{{code}}。"),
  d("code_self_dm_prompt", "私聊验证码提示（自动验证码）", "{{prompt}}\n\n您的入群验证码：<b>{{code}}</b>\n\n⏱ 验证码 {{minutes}} 分钟内有效，请在下方输入框直接发送上述验证码，无需回复本消息。验证通过后将自动批准入群。请勿把验证码泄露给他人。", "{{prompt}}\n\nYour join verification code: <b>{{code}}</b>\n\n⏱ The code is valid for {{minutes}} minute(s). Just type it in the input box below — no need to reply to this message. Your join request will be approved automatically once it passes. Please do not share the code with anyone.", "场景：自动验证码方式下机器人私聊发送的完整提示。HTML 标记；变量：{{prompt}}（群提示正文）、{{code}}、{{minutes}}。"),
  d("code_network_retry", "网络波动重试提示", "🌐 网络波动，正在重试...", "🌐 Network fluctuation, retrying...", "场景：外部验证接口网络错误、服务端自动重试时立即私聊发送。置空 = 不发送。"),
  d("code_state_error", "验证状态异常", "验证状态异常，请重新申请加群", "The verification state is invalid. Please request to join the group again", "场景：验证结果未知时的回执。置空 = 不发送。"),
  d("code_empty_input", "未输入验证码", "请输入验证码", "Please enter the verification code", "场景：提交内容为空时的回执。置空 = 不发送。"),
  d("code_self_mismatch_reason", "自动验证码不匹配原因", "验证码不正确", "Incorrect verification code", "场景：自动验证码错误时失败文案中的「错误原因」。"),
  d("code_method_unavailable", "验证方式不可用", "当前验证方式不可用，请联系管理员", "The current verification method is unavailable. Please contact an administrator", "场景：会话绑定的验证方式缺失或已停用。置空 = 不发送。"),
  d("code_bad_config", "验证配置异常", "验证配置异常，请联系管理员", "The verification configuration is invalid. Please contact an administrator", "场景：外部验证 API 配置无法解析。置空 = 不发送。"),
  d("code_network_error_reason", "网络错误回执", "{{reason}}\n本次未消耗尝试次数，请稍后重新发送验证码。", "{{reason}}\nNo attempt was consumed. Please send the code again later.", "场景：外部验证接口网络错误（已自动重试仍失败）。变量：{{reason}}。置空 = 不发送。"),
  d("code_failure_detail", "验证码错误 · 原因与剩余次数", "错误原因：{{reason}}\n剩余尝试次数：{{remaining}}", "Reason: {{reason}}\nAttempts remaining: {{remaining}}", "场景：验证码错误回执中附在群组失败文案之后的两行。变量：{{reason}}、{{remaining}}。"),
  d("code_wrong_code", "验证码错误默认文案", "❌ 验证码错误，请重试。", "❌ Wrong verification code. Please try again.", "场景：群组未单独设置「失败文案」时验证码错误的回执首行。"),
  d("code_success_default", "验证成功默认文案", "✅ 验证成功，欢迎加入！", "✅ Verification passed — welcome!", "场景：群组未单独设置「成功文案」时验证通过的回执。置空 = 不发送。"),
  d("code_attempts_stay_suffix", "次数用尽 · 保留在群内后缀", "（你仍保留在群组中）", " (you are still in the group)", "场景：次数用尽且成员仍保留在群内时，接在次数用尽提示之后。"),
  d("code_session_stale", "验证会话已失效", "验证会话已失效，请重新申请加群", "This verification session has expired. Please request to join the group again", "场景：提交时会话已被处理。置空 = 不发送。"),
  d("code_approve_failed", "验证码正确但批准失败", "验证码正确，但自动批准入群失败：{{note}}。请联系群管理员处理。", "The code is correct, but the join request could not be approved automatically: {{note}}. Please contact a group administrator.", "场景：验证码正确但入群审批未完成。变量：{{note}}（原因）。置空 = 不发送。"),
  d("code_approve_failed_default_note", "批准失败默认原因", "Telegram 审批未完成", "Telegram approval not completed", "场景：批准失败且没有具体原因时 {{note}} 的取值。"),
  d("code_reapply_message", "验证失效 · 重新申请提示", "本次验证已失效，请点击下方按钮重新申请加群。", "This verification has expired. Tap the button below to request to join again.", "场景：验证失效后私聊发送，底部附「申请加群」按钮。"),
  d("join_reapply_button", "「申请加群」按钮文案", "🔄 申请加群", "🔄 Request to join", "场景：验证失效/超时私聊消息底部的链接按钮文字。"),
  d("code_stay_in_group", "验证失效 · 保留在群内", "本次验证已失效，你仍保留在群组中，无需重新申请。", "This verification has expired. You are still in the group — no need to apply again.", "场景：直连入群用户验证失效且群设置不踢出。置空 = 不发送。"),
  d("code_reapply_after_kick", "验证失效 · 已移出群组", "本次验证已失效，你已被移出群组。请点击下方按钮重新申请加群。", "This verification has expired and you have been removed from the group. Tap the button below to request to join again.", "场景：直连入群用户验证失效且已被移出群组，底部附「申请加群」按钮。"),
  d("code_resumed_ok", "中断恢复 · 已恢复审批", "✅ 验证已完成，入群申请已恢复审批。", "✅ Verification completed. Your join request has been approved.", "场景：验证成功后审批被中断，下一条消息时恢复审批成功。置空 = 不发送。"),
  d("code_resume_failed", "中断恢复 · 恢复审批失败", "⚠️ 验证已通过，但恢复审批失败：{{error}}", "⚠️ Verification passed, but the approval could not be resumed: {{error}}", "场景：恢复审批失败。变量：{{error}}（原因）。置空 = 不发送。"),
  d("code_resume_failed_default_error", "恢复审批失败默认原因", "请联系管理员处理", "Please contact an administrator", "场景：恢复审批失败且没有具体原因时 {{error}} 的取值。"),
  d("code_stale_rejected", "失效回执 · 申请已被取消", "❌ 本次验证已失效（验证码错误次数达到上限或被管理员拒绝），入群申请已被取消。\n\n请重新提交加群申请发起新的验证；如需帮助请联系群管理员。", "❌ This verification has expired (too many wrong codes, or it was rejected by an administrator) and the join request was cancelled.\n\nPlease submit a new join request to start a new verification; contact a group administrator if you need help.", "场景：会话已失效/被拒绝后用户再次发送验证码。置空 = 不发送。"),
  d("code_stale_expired", "失效回执 · 会话超时", "⏳ 本次验证会话已超时失效，验证码不再接受提交。\n\n请重新提交加群申请获取新的验证会话；如需帮助请联系群管理员。", "⏳ This verification session has timed out and no longer accepts codes.\n\nPlease submit a new join request to get a new verification session; contact a group administrator if you need help.", "场景：会话超时后用户再次发送验证码。置空 = 不发送。"),
  d("code_already_verified", "失效回执 · 已完成验证", "✅ 你已完成验证，无需重复验证。", "✅ You have already completed verification. No need to verify again.", "场景：用户回复了已失效的验证提示，但其加群验证已经完成。置空 = 不回复。"),
  d("code_stale_reapply_plain", "失效回执 · 重新申请（无按钮）", "❌ 本次验证已失效，请重新申请加群。", "❌ This verification has expired. Please request to join the group again.", "场景：用户回复了已失效的验证提示且没有可用的入群链接时。置空 = 不回复。"),
  d("code_service_error", "验证服务异常", "⚠️ 验证服务暂时异常，本次没有确认验证结果。请稍后重新发送验证码；如果持续出现，请联系管理员。", "⚠️ The verification service is temporarily unavailable and no result was confirmed. Please send the code again later; if the problem persists, contact an administrator.", "场景：验证处理过程出现未预期异常。置空 = 不发送。"),
];
