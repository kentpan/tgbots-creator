import type { BotTextDef } from "@/services/bot-messages";

/**
 * 加群验证文案（/start join_ 深链入群申请、入群私聊提示、审批与结果消息）。
 * 变量：{{var}} 取运行时值；{{#var}}…{{/var}} = 该变量非空时才输出其中的行。
 */
function d(key: string, label: string, defaultValue: string, en: string, description = ""): BotTextDef {
  return { key, group: "join", label, defaultValue, en, description };
}

export const JOIN_TEXTS: BotTextDef[] = [
  d("join_link_invalid", "加群深链不合法", "⚠️ 加群链接不合法，请联系管理员获取新的入群链接。", "⚠️ This invite link is invalid. Please ask an administrator for a new one.", "场景：用户点击损坏的 /start join_ 深链。置空 = 不回复。"),
  d("join_group_disabled", "群组未启用加群验证", "⚠️ 该群组未启用加群验证，暂不接受入群申请。", "⚠️ Join verification is not enabled for this group, so join requests are not accepted at the moment.", "场景：深链指向的群组已关闭加群验证。置空 = 不回复。"),
  d("join_link_failed", "生成入群链接失败", "⚠️ 生成入群链接失败，请稍后重试；若持续失败请联系管理员重新部署该群组。", "⚠️ Failed to generate an invite link. Please try again later; if the problem persists, ask an administrator to redeploy the group.", "场景：创建/修复入群邀请链接失败。置空 = 不回复。"),
  d("join_link_unavailable", "群组暂无入群链接", "⚠️ 该群组暂无可用的入群链接，请联系管理员后再试。", "⚠️ This group has no invite link available yet. Please contact an administrator and try again.", "场景：群组没有任何可用邀请链接。置空 = 不回复。"),
  d("join_default_group_title", "群组默认名称", "群组", "Group", "场景：群组没有标题时入群申请消息显示的名称。"),
  d("join_apply_flow_group", "入群申请说明 · 群内验证模式", "• 提交申请后将自动批准进群，并在群内完成验证\n• 在群内点击验证按钮即可（输入内容其他成员不可见）", "• Once you request to join, you will be approved automatically and verified inside the group\n• Simply tap the verification button in the group (your input stays invisible to other members)", "场景：群内验证模式的群组，/start join_ 深链申请消息中的流程说明。"),
  d("join_apply_flow_private", "入群申请说明 · 私聊验证模式", "• 验证提示将由本机器人私聊发送（群里看不到）\n• 按私聊提示输入验证码，校验通过后自动进群", "• The verification prompt is sent by this bot in a private chat (nothing is posted in the group)\n• Enter the code as instructed in the private chat; you will be admitted automatically once it passes", "场景：私聊验证模式的群组，/start join_ 深链申请消息中的流程说明。"),
  d("join_apply_message", "入群申请消息", "🔐 点击下方按钮申请加入「{{title}}」。\n\n{{flow}}", "🔐 Tap the button below to request joining “{{title}}”.\n\n{{flow}}", "场景：用户点击 /start join_ 深链后机器人的回复，底部附「申请加入群组」按钮。变量：{{title}} 群组名、{{flow}} 流程说明。"),
  d("join_apply_button", "「申请加入群组」按钮文案", "🔄 申请加入群组", "🔄 Request to join", "场景：入群申请消息底部的链接按钮文字。"),
];

/** 群内验证提示 / 回调应答 / 超时与结果消息（v4.0.9 追加） */
const GROUP_JOIN_TEXTS: BotTextDef[] = [
  d("join_group_prompt_captcha", "群内验证提示 · 人机验证", "👋 欢迎 {{mention}} 加入「{{title}}」！\n\n请在 {{minutes}} 分钟内点击下方按钮完成人机验证，验证通过前你将无法发言。\n\n🔒 验证过程在验证页面完成，群里其他成员不可见。", "👋 Welcome {{mention}} to “{{title}}”!\n\nPlease tap the button below within {{minutes}} minute(s) to complete the human verification. You will not be able to send messages until it is passed.\n\n🔒 The verification takes place on the verification page and is invisible to other group members.", "场景：新成员入群、验证方式为人机验证时群内提示。HTML 标记；变量：{{mention}}（提及）、{{title}}、{{minutes}}。"),
  d("join_group_prompt_code_api", "群内验证提示 · 外部验证码", "👋 欢迎 {{mention}} 加入「{{title}}」！\n\n请在 {{minutes}} 分钟内点击下方按钮，在打开的页面中输入验证码完成验证，验证通过前你将无法发言。\n\n🔒 验证码在验证页面输入，群里其他成员不可见。", "👋 Welcome {{mention}} to “{{title}}”!\n\nPlease tap the button below within {{minutes}} minute(s) and enter the verification code on the page that opens. You will not be able to send messages until it is passed.\n\n🔒 The code is entered on the verification page and is invisible to other group members.", "场景：新成员入群、验证方式为外部验证 API 时群内提示。HTML 标记；变量：{{mention}}、{{title}}、{{minutes}}。"),
  d("join_group_prompt_code_self", "群内验证提示 · 自动验证码点选", "👋 欢迎 {{mention}} 加入「{{title}}」！\n\n请在 {{minutes}} 分钟内点击下方按钮，从 4 个候选验证码中点选正确的一项完成验证，验证通过前你将无法发言。\n\n🔒 点选结果仅机器人可见，群里其他成员不可见。", "👋 Welcome {{mention}} to “{{title}}”!\n\nPlease tap the button below within {{minutes}} minute(s) and pick the correct one of the 4 candidate codes. You will not be able to send messages until it is passed.\n\n🔒 Only the bot can see your choice; it is invisible to other group members.", "场景：新成员入群、验证方式为自动验证码时群内提示。HTML 标记；变量：{{mention}}、{{title}}、{{minutes}}。"),
  d("join_group_prompt_default", "群内验证提示 · 通用", "👋 欢迎 {{mention}} 加入「{{title}}」！\n\n请在 {{minutes}} 分钟内点击下方按钮完成验证，验证通过前你将无法发言。\n\n🔒 验证过程群里其他成员不可见。", "👋 Welcome {{mention}} to “{{title}}”!\n\nPlease tap the button below within {{minutes}} minute(s) to complete verification. You will not be able to send messages until it is passed.\n\n🔒 The verification is invisible to other group members.", "场景：新成员入群、验证方式未识别时的群内提示。HTML 标记；变量：{{mention}}、{{title}}、{{minutes}}。"),
  d("join_group_reply_prompt", "群内回复输码提示", "👋 欢迎 {{mention}} 加入「{{title}}」！\n\n{{prompt}}{{#code}}\n\n您的入群验证码：<b>{{code}}</b>{{/code}}\n\n⏱ 验证码 {{minutes}} 分钟内有效：输入框已自动定位到回复本消息，直接输入验证码发送即可。\n🧹 验证结束后机器人将自动删除本提示与验证码消息。", "👋 Welcome {{mention}} to “{{title}}”!\n\n{{prompt}}{{#code}}\n\nYour join verification code: <b>{{code}}</b>{{/code}}\n\n⏱ The code is valid for {{minutes}} minute(s): the input box is already focused on replying to this message — just type the code and send it.\n🧹 The bot will automatically delete this prompt and your code message once verification ends.", "场景：群设置开启「群内回复输码」时的群内提示。HTML 标记；变量：{{mention}}、{{title}}、{{prompt}}（群提示文案）、{{code}}（自动验证码时有）、{{minutes}}。"),
  d("join_code_choice_button", "自动验证码候选按钮文案", "🔐 {{code}}", "🔐 {{code}}", "场景：群内 4 选 1 点选按钮的文字。变量：{{code}}。"),
  d("join_captcha_dm_prompt", "私聊人机验证提示", "欢迎加入群组{{title}}！请点击下方链接完成人机验证", "Welcome to {{title}}! Tap the link below to complete the human verification", "场景：验证方式为人机验证、渠道为私聊时，机器人私聊发送的提示，底部附验证网页按钮。变量：{{title}}（群组名）。"),
  d("join_verify_button_default", "验证网页按钮默认文案", "验证", "Verify", "场景：群设置未提供验证按钮文案时，群内提示底部网页按钮的文字。"),
  d("join_cb_data_error", "回调应答 · 验证数据异常", "验证数据异常", "Invalid verification data", "场景：验证按钮回调数据无法解析时的应答提示。"),
  d("join_cb_not_your_task", "回调应答 · 不是本人的验证任务", "这不是你的验证任务：请先申请加入群组，再点击按钮完成验证", "This is not your verification task: please request to join the group first, then tap the button to verify", "场景：没有待验证会话的成员点击验证按钮。"),
  d("join_cb_captcha_only", "回调应答 · 人机验证需在网页完成", "该验证为人机验证，请点击「开始验证」在验证网页完成", "This is a human verification: please tap “Start verification” and complete it on the web page", "场景：人机验证方式下点击了输码类按钮。"),
  d("join_cb_verify_button_misconfigured", "回调应答 · 验证按钮配置异常", "验证按钮配置异常，请联系管理员检查消息内嵌按钮配置", "The verification button is misconfigured. Please ask an administrator to check the inline button settings", "场景：验证按钮缺少验证方式配置。"),
  d("join_cb_input_hint_default", "回调应答 · 默认输入引导语", "✍🏻 请在下方的输入框进行输入:", "✍🏻 Please type in the input box below:", "场景：验证按钮未配置输入引导语时，私聊提示的首行。"),
  d("join_cb_dm_notice", "私聊输码提示 · 末行说明", "🔒 私聊对话中回复验证码完成验证，群内其他成员不可见。", "🔒 Reply with the verification code in this private chat; other group members cannot see it.", "场景：验证按钮开启「私聊回复」时私聊提示的末行说明。"),
  d("join_cb_dm_placeholder", "私聊输码框占位文字", "输入验证码", "Enter the code", "场景：私聊输码提示的输入框占位文字。"),
  d("join_cb_dm_sent", "回调应答 · 已发送到私聊", "已发送到你的私聊，请在私聊中回复验证码", "Sent to your private chat — please reply with the code there", "场景：私聊输码提示发送成功后。"),
  d("join_cb_dm_unavailable", "回调应答 · 无法私聊", "无法私聊你：请先私聊本机器人发送任意一句话（如 /start），再回来点击按钮", "Unable to message you privately: please open a private chat with this bot and send any message (e.g. /start) first, then tap the button again", "场景：机器人无法主动私聊点击者。"),
  d("join_group_reply_hint", "群内输码提示 · 末行说明", "⏱ 输入框已定位到回复本消息，直接输入验证码发送即可。", "⏱ The input box is already focused on replying to this message — just type the verification code and send it.", "场景：群内直接回复输码时的提示末行。"),
  d("join_cb_group_reply_hint", "回调应答 · 请在输入框回复验证码", "请在输入框回复验证码完成验证", "Please reply with the verification code in the input box", "场景：群内输码提示发送成功后。"),
  d("join_cb_expired", "点选应答 · 验证已失效", "⏰ 验证已失效，请重新申请加群", "⏰ This verification has expired. Please request to join the group again", "场景：点选候选验证码时会话已失效。"),
  d("join_cb_not_your_choice", "点选应答 · 无法代为点选", "这不是你的验证任务，无法代为点选", "This is not your verification task, so you cannot choose for someone else", "场景：其他成员点击了候选验证码按钮。"),
  d("join_cb_channel_changed", "点选应答 · 验证渠道已切换", "验证渠道已切换，请重新申请加群", "The verification channel has changed. Please request to join the group again", "场景：群验证渠道被管理员切换后点选旧按钮。"),
  d("join_cb_success", "点选应答 · 验证通过", "✅ 验证通过，欢迎加入！", "✅ Verification passed — welcome!", "场景：候选验证码点选正确。"),
  d("join_cb_wrong_code", "点选应答 · 验证码错误", "❌ 验证码错误，剩余 {{remaining}} 次机会", "❌ Wrong code. {{remaining}} attempt(s) left", "场景：候选验证码点选错误。变量：{{remaining}}。"),
  d("join_cb_exhausted_stay", "点选应答 · 次数用尽（保留在群）", "❌ 尝试次数已用完，本次验证已失效（你仍保留在群组中）", "❌ No attempts left. This verification has expired (you are still in the group)", "场景：次数用尽且群设置保留未验证成员。"),
  d("join_cb_exhausted_kicked", "点选应答 · 次数用尽（已移出）", "❌ 尝试次数已用完，你已被移出群组", "❌ No attempts left. You have been removed from the group", "场景：次数用尽且成员已被移出群组。"),
  d("join_cb_network_error", "点选应答 · 网络波动", "🌐 网络波动，本次未消耗次数，请稍后再试", "🌐 Network fluctuation — no attempt was consumed. Please try again later", "场景：外部核验网络错误。"),
  d("join_cb_state_error", "点选应答 · 验证状态异常", "验证状态异常，请重新申请加群", "The verification state is invalid. Please request to join the group again", "场景：点选后出现未知的验证结果。"),
];
JOIN_TEXTS.push(...GROUP_JOIN_TEXTS);

/** 超时 / 审批 / 群内结果消息（v4.0.9 追加） */
JOIN_TEXTS.push(
  d("join_go_to_group_button", "「前往群组」按钮文案", "🚀 前往群组", "🚀 Go to group", "场景：验证通过后的私聊祝贺消息底部按钮文字。"),
  d("join_timeout_stay", "验证超时 · 保留在群内", "⏰ 验证超时：超时未完成验证，本次验证已失效。你仍保留在群组中，无需重新申请。", "⏰ Verification timed out: it was not completed in time and has expired. You are still in the group — no need to apply again.", "场景：直连入群用户超时且群设置不踢出时的私聊通知。置空 = 不发送。"),
  d("join_timeout_kicked", "超时结果 · 已移出群组", "你已被移出群组", "you have been removed from the group", "场景：超时通知中「{{action}}」的取值（成员已被移出）。"),
  d("join_timeout_qualification_expired", "超时结果 · 入群资格已失效", "你的入群资格已失效", "your eligibility to join has expired", "场景：超时通知中「{{action}}」的取值（群内渠道但未能移出）。"),
  d("join_timeout_request_rejected", "超时结果 · 申请被拒绝", "你的加群申请已被拒绝", "your join request was declined", "场景：超时通知中「{{action}}」的取值（申请制且已拒绝）。"),
  d("join_timeout_request_expired", "超时结果 · 申请已失效", "你的加群申请已失效", "your join request has expired", "场景：超时通知中「{{action}}」的取值（申请制且未能拒绝）。"),
  d("join_timeout_message", "验证超时 · 重新申请提示", "⏰ 验证超时：超时未完成验证，{{action}}。\n请点击下方按钮重新申请加群。", "⏰ Verification timed out: it was not completed in time, {{action}}.\nTap the button below to request to join again.", "场景：验证超时后的私聊通知，底部附「申请加群」按钮。变量：{{action}}（结果）。"),
  d("join_member_fallback_name", "群内通知的成员默认称呼", "该成员", "Member", "场景：群内超时通知中无法显示成员姓名时的称呼。"),
  d("join_group_timeout_stay", "群内超时通知 · 成员资格保留", "⏰ {{mention}} 未在规定时间内完成验证，本次验证已失效（成员资格保留）。", "⏰ {{mention}} did not complete verification in time. The verification has expired (membership kept).", "场景：群内验证超时且成员保留在群内时的群内通知。HTML 标记；变量：{{mention}}。置空 = 不发送。"),
  d("join_group_timeout_kicked", "群内超时通知 · 已移出群组", "⏰ {{mention}} 未在规定时间内完成验证，已被移出群组。可重新申请加群。", "⏰ {{mention}} did not complete verification in time and was removed from the group. They may request to join again.", "场景：群内验证超时且成员已被移出时的群内通知。HTML 标记；变量：{{mention}}。置空 = 不发送。"),
);
