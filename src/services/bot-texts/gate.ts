import type { BotTextDef } from "@/services/bot-messages";

/**
 * 门禁解锁（内嵌按钮 / 自定义键盘 / 指令菜单前置验证）与「外部验证 API」按钮流程文案。
 * 变量：{{var}} 取运行时值；{{#var}}…{{/var}} = 该变量非空时才输出其中的行。
 */
function d(key: string, label: string, defaultValue: string, en: string, description = ""): BotTextDef {
  return { key, group: "gate", label, defaultValue, en, description };
}

export const GATE_TEXTS: BotTextDef[] = [
  d("gate_default_prompt", "门禁挑战默认提示正文", "🔐 请完成验证后加入", "🔐 Please complete the verification to continue", "场景：门禁绑定的验证方式未单独设置提示正文时，私聊挑战消息的正文。"),
  d("gate_placeholder", "门禁挑战输入框占位文字", "输入验证码", "Enter the code", "场景：门禁挑战 force_reply 输入框的占位文字。"),
  d("gate_after_pass_hint", "门禁挑战 · 通过后的引导", "🔐 验证通过后，请返回并重新点击刚才的按钮。", "🔐 Once verified, go back and tap the button again.", "场景：门禁挑战发出后紧随的说明。置空 = 不发送。"),
  d("gate_unavailable", "门禁验证暂不可用", "⚠️ 门禁验证暂不可用，请稍后重试。", "⚠️ Gate verification is temporarily unavailable. Please try again later.", "场景：门禁已开启但绑定的验证方式不可用。置空 = 不回复。"),
  d("gate_need_private", "门禁 · 需要先私聊机器人", "⚠️ 请先私聊我（点击我的头像 → 开始）再点击此按钮完成解锁。", "⚠️ Please open a private chat with me first (tap my avatar → Start), then tap this button again to unlock.", "场景：机器人无法主动私聊点击者。置空 = 不回复。"),
  d("gate_send_failed", "门禁 · 验证消息发送失败", "⚠️ 发送验证消息失败，请稍后重试。", "⚠️ Failed to send the verification message. Please try again later.", "场景：门禁挑战私聊发送失败。置空 = 不回复。"),
  d("gate_no_challenge", "门禁 · 没有进行中的验证", "未找到进行中的验证，请重新点击入口按钮。", "No verification in progress. Please tap the entry button again.", "场景：回复验证消息但会话中没有进行中的门禁挑战。置空 = 不回复。"),
  d("gate_empty_code", "门禁 · 未输入验证码", "请输入验证码。", "Please enter the verification code.", "场景：门禁回复内容为空。置空 = 不回复。"),
  d("gate_method_unavailable", "门禁 · 验证方式不可用", "⚠️ 验证暂不可用，请稍后重试。", "⚠️ Verification is temporarily unavailable. Please try again later.", "场景：门禁绑定的验证方式已停用或配置损坏。置空 = 不回复。"),
  d("gate_network_error", "门禁 · 网络异常", "🌐 网络异常，本次未消耗机会，请重新发送验证码。", "🌐 Network error — no attempt was consumed. Please send the code again.", "场景：外部核验网络错误。置空 = 不回复。"),
  d("gate_wrong_code", "门禁 · 验证码错误", "❌ {{reason}}", "❌ {{reason}}", "场景：外部核验返回失败。变量：{{reason}}（核验接口返回的原因）。置空 = 不回复。"),
  d("gate_ban_triggered", "门禁 · 连续失败触发限制", "⚠️ 连续 3 次验证失败，请 30 分钟后再试。", "⚠️ Verification failed 3 times in a row. Please try again in 30 minutes.", "场景：连续 3 次核验失败触发 30 分钟限制。置空 = 不回复。"),
  d("gate_ban_active", "门禁 · 限制中", "⚠️ 验证失败次数过多，请约 {{minutes}} 分钟后再试。", "⚠️ Too many failed attempts. Please try again in about {{minutes}} minute(s).", "场景：限制期内再次尝试验证。变量：{{minutes}}（剩余分钟）。置空 = 不回复。"),
  d("gate_persist_failed", "门禁 · 解锁状态保存失败", "⚠️ 解锁状态保存失败，请重试。", "⚠️ Failed to save the unlock state. Please try again.", "场景：核验通过但解锁状态未能写入。置空 = 不回复。"),
  d("gate_unlocked", "门禁 · 解锁成功", "✅ 解锁成功！请返回并重新点击刚才的按钮。", "✅ Unlocked! Please go back and tap the button again.", "场景：门禁核验通过并已保存解锁状态。置空 = 不回复。"),

  // 「外部验证 API」按钮（消息内嵌按钮 / 自定义键盘 verify 动作）
  d("mv_unavailable", "验证按钮 · 验证暂不可用", "⚠️ 该验证暂不可用，请稍后重试。", "⚠️ This verification is temporarily unavailable. Please try again later.", "场景：按钮绑定的验证方式缺失/停用/配置损坏。置空 = 不回复。"),
  d("mv_init_failed", "验证按钮 · 会话初始化失败", "⚠️ 验证会话初始化失败，请稍后重试。", "⚠️ Failed to start the verification session. Please try again later.", "场景：无法建立私聊回复会话。置空 = 不回复。"),
  d("mv_input_hint_default", "验证按钮 · 默认输入引导语", "✍🏻 请在下方的输入框进行输入:", "✍🏻 Please type in the input box below:", "场景：按钮未配置「输入引导语」时，点击后先发送的提示。置空 = 不发送。"),
  d("mv_dm_notice", "验证按钮 · 私聊提示末行说明", "🔒 私聊对话中回复验证码，群内其他成员不可见。", "🔒 Reply with the code in this private chat; other group members cannot see it.", "场景：按钮开启「私聊回复」时私聊提示的末行说明。"),
  d("mv_dm_placeholder", "验证按钮 · 私聊输入框占位文字", "输入验证码", "Enter the code", "场景：私聊回复验证提示的输入框占位文字。"),
  d("mv_dm_unavailable", "验证按钮 · 无法私聊", "⚠️ 无法向你发送私聊消息：请先私聊本机器人发送任意一句话（如 /start），再回来点击按钮。", "⚠️ Unable to message you privately: please open a private chat with this bot and send any message (e.g. /start) first, then tap the button again.", "场景：机器人无法主动私聊点击者。置空 = 不回复。"),
  d("mv_dm_sent_group", "验证按钮 · 群内已发送私聊提示", "{{mention}} 已发送验证提示到你的私聊，请在私聊中回复验证码完成验证。", "{{mention}} The verification prompt was sent to your private chat — please reply with the code there to complete verification.", "场景：群内点击按钮、私聊提示发送成功后的群内回复。HTML 标记；变量：{{mention}}。置空 = 不回复。"),
  d("mv_locked_other", "验证按钮 · 仅发起者可回复", "🔒 该验证由其他用户发起，只有发起者回复验证码才有效。", "🔒 This verification was started by another user; only that user's reply is accepted.", "场景：开启「锁定用户回复」时其他成员回复。置空 = 不回复。"),
  d("mv_expired", "验证按钮 · 会话已过期", "⚠️ 验证会话已过期，请重新点击菜单中的验证按钮发起验证。", "⚠️ This verification session has expired. Please tap the verification button in the menu again.", "场景：回复验证提示时会话状态已丢失。置空 = 不回复。"),
  d("mv_method_gone", "验证按钮 · 验证已失效", "⚠️ 该验证已失效，请重新点击按钮发起验证。", "⚠️ This verification is no longer valid. Please tap the button again to start over.", "场景：回复时按钮绑定的验证方式已停用。置空 = 不回复。"),
  d("mv_network_error", "验证按钮 · 网络错误回执", "{{message}}{{#detail}}\n原因：{{detail}}{{/detail}}\n请回复上方验证提示消息重新输入验证码。", "{{message}}{{#detail}}\nReason: {{detail}}{{/detail}}\nPlease reply to the verification prompt above and enter the code again.", "场景：外部核验网络错误（不计入次数）。变量：{{message}}、{{detail}}（可选）。置空 = 不回复。"),
  d("mv_exhausted", "验证按钮 · 次数用尽", "{{fail}}\n\n验证尝试次数已达上限（{{limit}} 次），请重新点击菜单中的验证按钮发起验证。", "{{fail}}\n\nThe maximum number of attempts ({{limit}}) was reached. Please tap the verification button in the menu again.", "场景：错误次数达到上限。变量：{{fail}}（按钮配置的失败文案或默认）、{{limit}}。置空 = 不回复。"),
  d("mv_retry", "验证按钮 · 请重新输入", "{{fail}}\n\n请回复上方验证提示消息重新输入验证码（剩余 {{remaining}} 次）。", "{{fail}}\n\nPlease reply to the verification prompt above and enter the code again ({{remaining}} attempt(s) left).", "场景：验证码错误且仍有剩余次数。变量：{{fail}}、{{remaining}}。置空 = 不回复。"),
  d("mv_success_default", "验证按钮 · 默认成功文案", "✅ 验证成功！", "✅ Verification passed!", "场景：按钮未配置「成功文案」时验证通过的回复。置空 = 不回复。"),
  d("mv_fail_default", "验证按钮 · 默认失败文案", "❌ {{message}}", "❌ {{message}}", "场景：按钮未配置「失败文案」时验证失败的回复首行。变量：{{message}}（核验接口返回的原因）。"),
];
