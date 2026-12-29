import type { BotTextDef } from "@/services/bot-messages";

/**
 * 内置指令回复文案（/about /id /info /ping /time /cancel /rules /report /admin /settings
 * 与群组管理指令 /ban /unban /mute /unmute /kick /warn /warns /pin）。
 * 变量：{{var}} 取运行时值；{{#var}}…{{/var}} = 该变量非空时才输出其中的行。
 */
function d(key: string, label: string, defaultValue: string, en: string, description = ""): BotTextDef {
  return { key, group: "commands", label, defaultValue, en, description };
}

export const COMMAND_TEXTS: BotTextDef[] = [
  d("cmd_private_only", "指令仅限私聊提示", "⚠️ 该指令请在与机器人的私聊中使用。", "⚠️ Please use this command in a private chat with the bot.", "场景：带「仅私聊」限制的指令在群组中被发送时。置空 = 不回复。"),
  d("cmd_admin_only", "指令仅管理员可用提示", "⚠️ 该指令仅管理员可用。", "⚠️ This command is available to administrators only.", "场景：普通用户通过菜单按钮触发管理员指令时。置空 = 不回复。"),
  d("cmd_intro_fallback", "未实现内置指令的默认名称", "内置指令", "Built-in command", "场景：指令库中存在但运行端没有实现代码的内置条目，回复介绍时的名称兜底。"),
  d("cmd_intro", "未实现内置指令的回复", "⌨️ /{{command}}\n\n{{intro}}", "⌨️ /{{command}}\n\n{{intro}}", "场景：指令库中存在但运行端没有实现代码的内置条目被触发时。变量：{{command}} 指令名、{{intro}} 指令库中的介绍。置空 = 不回复。"),

  d("cmd_about", "/about 关于本机器人", "🤖 *关于本机器人*\n\n• 名称：{{bot_name}}{{#bot_username}} ({{bot_username}}){{/bot_username}}\n• 引擎：grammY + Telegram Bot API\n• 框架：TGuard v{{version}}\n• 能力：入群验证 / 群组管理 / AI 客服 / 指令菜单\n\n由 [TGuard](https://github.com/SideCloudGroup/TGuard) 强力驱动", "🤖 *About this bot*\n\n• Name: {{bot_name}}{{#bot_username}} ({{bot_username}}){{/bot_username}}\n• Engine: grammY + Telegram Bot API\n• Framework: TGuard v{{version}}\n• Features: join verification / group management / AI support / command menu\n\nPowered by [TGuard](https://github.com/SideCloudGroup/TGuard)", "场景：用户发送 /about。变量：{{bot_name}}、{{bot_username}}、{{version}}。MarkdownV2 标记。置空 = 不回复。"),
  d("cmd_id", "/id ID 信息", "🆔 *ID 信息*\n\n{{#user_id}}• 你的用户 ID：`{{user_id}}`\n{{/user_id}}{{#chat_id}}• 当前聊天 ID：`{{chat_id}}`\n• 聊天类型：{{chat_type}}\n{{/chat_id}}{{#group_title}}• 群组名称：{{group_title}}\n{{/group_title}}{{#thread_id}}• 话题 ID：`{{thread_id}}`{{/thread_id}}", "🆔 *ID info*\n\n{{#user_id}}• Your user ID: `{{user_id}}`\n{{/user_id}}{{#chat_id}}• Current chat ID: `{{chat_id}}`\n• Chat type: {{chat_type}}\n{{/chat_id}}{{#group_title}}• Group name: {{group_title}}\n{{/group_title}}{{#thread_id}}• Topic ID: `{{thread_id}}`{{/thread_id}}", "场景：用户发送 /id。变量：{{user_id}}、{{chat_id}}、{{chat_type}}、{{group_title}}（仅群组）、{{thread_id}}（仅话题）。置空 = 不回复。"),
  d("cmd_info_no_user", "/info 无法识别用户", "⚠️ 无法识别用户。", "⚠️ Unable to identify the user.", "场景：/info 找不到目标用户时。置空 = 不回复。"),
  d("cmd_info", "/info 用户信息", "👤 *用户信息*\n\n• 用户 ID：`{{target_id}}`\n• 姓名：{{target_name}}\n• 用户名：{{target_username}}\n• 是否机器人：{{target_is_bot}}{{#member_status}}\n• 群内身份：{{member_status}}{{/member_status}}", "👤 *User info*\n\n• User ID: `{{target_id}}`\n• Name: {{target_name}}\n• Username: {{target_username}}\n• Bot: {{target_is_bot}}{{#member_status}}\n• Role in this group: {{member_status}}{{/member_status}}", "场景：用户发送 /info（可回复目标消息）。变量：{{target_id}}、{{target_name}}、{{target_username}}、{{target_is_bot}}、{{member_status}}（仅群组）。置空 = 不回复。"),
  d("cmd_ping", "/ping 延迟", "🏓 Pong！\n\n• Bot API 往返延迟：`{{latency}} ms`", "🏓 Pong!\n\n• Bot API round-trip latency: `{{latency}} ms`", "场景：用户发送 /ping 且 API 探测成功。变量：{{latency}}。置空 = 不回复。"),
  d("cmd_ping_fail", "/ping 探测失败", "🏓 Pong（API 探测失败：{{error}}）", "🏓 Pong (API probe failed: {{error}})", "场景：用户发送 /ping 但 API 探测失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_time", "/time 服务器时间", "🕐 *服务器时间*\n\n• 北京时间：`{{time}}`\n• 时区：`{{timezone}}`", "🕐 *Server time*\n\n• Beijing time: `{{time}}`\n• Time zone: `{{timezone}}`", "场景：用户发送 /time。变量：{{time}}、{{timezone}}。置空 = 不回复。"),
  d("cmd_cancel", "/cancel 已取消", "✅ 已取消当前操作。如需重新开始，请发送 /start。", "✅ The current operation has been cancelled. To start over, send /start.", "场景：用户发送 /cancel。置空 = 不回复（会话仍会重置）。"),
  d("cmd_rules_no_chat", "/rules 无法识别聊天", "⚠️ 无法识别当前聊天。", "⚠️ Unable to identify the current chat.", "场景：/rules 在无法识别的聊天中发送。置空 = 不回复。"),
  d("cmd_rules_group_only", "/rules 仅群组可用", "⚠️ 群规仅在群组中提供，请进入群组后使用 /rules。", "⚠️ Group rules are only available in groups. Use /rules inside the group.", "场景：在私聊中发送 /rules。置空 = 不回复。"),
  d("cmd_rules_default_title", "/rules 默认标题", "群规", "Rules", "场景：群组没有标题时 /rules 消息使用的标题。"),
  d("cmd_rules", "/rules 群规内容", "📜 *{{rules_title}}* 群规\n\n{{rules}}", "📜 *{{rules_title}}* rules\n\n{{rules}}", "场景：群组已设置描述时 /rules 的回复。变量：{{rules_title}}、{{rules}}（群描述）。置空 = 不回复。"),
  d("cmd_rules_empty", "/rules 未设置群规", "📜 本群尚未设置群规。\n\n提示：管理员可在 Telegram 群组设置 →「描述」中填写群规，成员使用 /rules 即可查看。", "📜 This group has no rules yet.\n\nTip: admins can add the rules under Telegram group settings → “Description”; members can then read them with /rules.", "场景：群组描述为空时 /rules 的回复。置空 = 不回复。"),
  d("cmd_rules_fail", "/rules 获取失败", "❌ 获取群规失败：{{error}}", "❌ Failed to get the group rules: {{error}}", "场景：读取群组信息失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_report_group_only", "/report 仅群组可用", "⚠️ 举报功能仅在群组中可用：请回复要举报的消息使用 /report。", "⚠️ Reports can only be made in groups: reply to the message you want to report and use /report.", "场景：在私聊中发送 /report。置空 = 不回复。"),
  d("cmd_report_need_reply", "/report 需要回复消息", "⚠️ 请先回复要举报的消息，再发送 /report。", "⚠️ Please reply to the message you want to report first, then send /report.", "场景：/report 未回复任何消息。置空 = 不回复。"),
  d("cmd_report_admin_notice", "/report 管理员通知", "🚨 收到群组举报\n\n• 群组：{{chat_title}}\n• 举报人：{{reporter}}\n• 被举报用户：{{reported}}", "🚨 Group report received\n\n• Group: {{chat_title}}\n• Reporter: {{reporter}}\n• Reported user: {{reported}}", "场景：成员 /report 后机器人私聊群管理员的通知。变量：{{chat_title}}、{{reporter}}、{{reported}}。置空 = 不通知管理员。"),
  d("cmd_report_done", "/report 已通知管理员", "🚨 已收到举报，并私下通知了 {{count}} 位群管理员，感谢你的贡献。", "🚨 Report received. {{count}} group admin(s) were notified privately — thank you for helping.", "场景：举报成功且至少通知到一位管理员。变量：{{count}}。置空 = 不回复。"),
  d("cmd_report_done_no_admin", "/report 未能通知管理员", "🚨 已收到举报（管理员私聊通知失败，请管理员检查隐私设置）。", "🚨 Report received (admins could not be notified by private message — admins, please check your privacy settings).", "场景：举报成功但没有任何管理员收到私聊。置空 = 不回复。"),
  d("cmd_report_fail", "/report 处理失败", "❌ 举报处理失败：{{error}}", "❌ Failed to process the report: {{error}}", "场景：获取管理员列表等步骤失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_admin_panel_default", "/admin 默认入口名称", "TGuard 管理后台（/admin）", "TGuard admin panel (/admin)", "场景：未配置站点地址时 /admin 消息中的入口名称。"),
  d("cmd_admin_panel", "/admin 管理面板", "🛠 *管理面板*\n\n• 入口：{{panel}}\n• 凭据：管理员账号登录\n\n支持机器人管理、群组配置、验证方式与数据统计。", "🛠 *Admin panel*\n\n• URL: {{panel}}\n• Sign-in: administrator account\n\nManage bots, group settings, verification methods and statistics.", "场景：管理员发送 /admin。变量：{{panel}}。MarkdownV2 标记。置空 = 不回复。"),
  d("cmd_settings", "/settings 设置摘要", "⚙️ *机器人设置摘要*\n\n• 验证超时：{{verification_timeout}} 秒\n• 验证按钮文案：{{verification_button}}\n• 人机验证：{{captcha_provider}}\n• 外部 API：{{external_api}}\n• 管理员数量：{{admin_count}}{{#stats}}\n• 验证总量：{{total_requests}}（通过率 {{approval_rate}}%）{{/stats}}\n\n更多配置请登录 TGuard 管理后台修改。", "⚙️ *Bot settings summary*\n\n• Verification timeout: {{verification_timeout}} s\n• Verification button text: {{verification_button}}\n• Captcha: {{captcha_provider}}\n• External API: {{external_api}}\n• Administrators: {{admin_count}}{{#stats}}\n• Total verifications: {{total_requests}} (approval rate {{approval_rate}}%){{/stats}}\n\nSign in to the TGuard admin panel to change more settings.", "场景：管理员发送 /settings。变量：{{verification_timeout}}、{{verification_button}}、{{captcha_provider}}、{{external_api}}、{{admin_count}}、{{total_requests}}、{{approval_rate}}。MarkdownV2 标记。置空 = 不回复。"),

  d("cmd_stats_unavailable", "/stats 无法获取统计", "❌ *无法获取统计数据*\n\n请检查数据库连接状态", "❌ *Statistics unavailable*\n\nPlease check the database connection.", "场景：管理员发送 /stats 但统计不可用。MarkdownV2 标记。置空 = 不回复。"),
  d("cmd_stats", "/stats 统计信息", "📊 *TGuard 统计信息*\n⏰ 更新时间：`{{updated}}`\n\n📈 *总体统计*\n• 总验证请求：`{{total_requests}}`\n• 已通过：`{{approved}}`\n• 已拒绝：`{{rejected}}`\n• 待处理：`{{pending}}`\n• 已过期：`{{expired}}`\n• 通过率：`{{approval_rate}}%`\n\n📅 *今日统计*\n• 今日请求：`{{today_total}}`\n• 今日通过：`{{today_approved}}`\n• 今日通过率：`{{today_approval_rate}}%`", "📊 *TGuard statistics*\n⏰ Updated: `{{updated}}`\n\n📈 *Overall*\n• Total verification requests: `{{total_requests}}`\n• Approved: `{{approved}}`\n• Rejected: `{{rejected}}`\n• Pending: `{{pending}}`\n• Expired: `{{expired}}`\n• Approval rate: `{{approval_rate}}%`\n\n📅 *Today*\n• Requests today: `{{today_total}}`\n• Approved today: `{{today_approved}}`\n• Approval rate today: `{{today_approval_rate}}%`", "场景：管理员发送 /stats。变量：{{updated}}（北京时间）、{{total_requests}}、{{approved}}、{{rejected}}、{{pending}}、{{expired}}、{{approval_rate}}、{{today_total}}、{{today_approved}}、{{today_approval_rate}}。MarkdownV2 标记。置空 = 不回复。"),
  d("cmd_stats_fail", "/stats 读取失败", "❌ *获取统计数据时发生错误*\n\n请稍后重试", "❌ *Failed to load statistics*\n\nPlease try again later.", "场景：读取统计时出错。MarkdownV2 标记。置空 = 不回复。"),
  d("cmd_api_private_only", "/api 仅私聊可用", "⚠️ 为避免泄露 API Key，请在与机器人的私聊中使用此命令", "⚠️ To avoid leaking the API key, please use this command in a private chat with the bot.", "场景：在群组中发送 /api。置空 = 不回复。"),
  d("cmd_api_enabled", "/api 已启用", "🔌 *API 状态：已启用*\n\n🌐 *服务器地址：*\n`{{base_url}}`\n\n🔑 *API Key：*\n`{{api_key}}`\n\n⚠️ *注意：请妥善保管您的 API Key*", "🔌 *API status: enabled*\n\n🌐 *Server URL:*\n`{{base_url}}`\n\n🔑 *API key:*\n`{{api_key}}`\n\n⚠️ *Keep your API key safe*", "场景：管理员私聊发送 /api 且 API 已启用。变量：{{base_url}}、{{api_key}}。MarkdownV2 标记。置空 = 不回复。"),
  d("cmd_api_disabled", "/api 未启用", "🔌 *API 状态：未启用*\n\n请在配置文件中设置 `api.enable = true` 来启用 API 功能", "🔌 *API status: disabled*\n\nSet `api.enable = true` in the configuration file to enable the API.", "场景：管理员私聊发送 /api 且 API 未启用。MarkdownV2 标记。置空 = 不回复。"),
  d("cmd_api_fail", "/api 读取失败", "❌ *获取 API 信息时发生错误*\n\n请稍后重试", "❌ *Failed to load API information*\n\nPlease try again later.", "场景：读取 API 配置时出错。MarkdownV2 标记。置空 = 不回复。"),

  // 通用取值标签
  d("cmd_value_none", "取值标签 · 无", "无", "none", "场景：/info 中目标用户没有用户名时显示。"),
  d("cmd_value_unknown", "取值标签 · 未知", "未知", "Unknown", "场景：举报通知中无法识别举报人/被举报人时显示。"),
  d("cmd_value_yes", "取值标签 · 是", "是", "Yes", "场景：/info 中「是否机器人」为是时显示。"),
  d("cmd_value_no", "取值标签 · 否", "否", "No", "场景：/info 中「是否机器人」为否时显示。"),
  d("cmd_value_enabled", "取值标签 · 已启用", "已启用", "Enabled", "场景：/settings 中外部 API 已启用时显示。"),
  d("cmd_value_disabled", "取值标签 · 未启用", "未启用", "Disabled", "场景：/settings 中外部 API 未启用时显示。"),
  d("cmd_role_creator", "群内身份 · 群主", "群主", "Owner", "场景：/info 中目标用户是群主。"),
  d("cmd_role_administrator", "群内身份 · 管理员", "管理员", "Administrator", "场景：/info 中目标用户是群管理员。"),
  d("cmd_role_member", "群内身份 · 普通成员", "普通成员", "Member", "场景：/info 中目标用户是普通成员。"),
  d("cmd_role_restricted", "群内身份 · 受限成员", "受限成员", "Restricted member", "场景：/info 中目标用户是受限成员。"),
  d("cmd_role_left", "群内身份 · 未入群", "未入群", "Not in the group", "场景：/info 中目标用户已离开群组。"),
  d("cmd_role_kicked", "群内身份 · 已被封禁", "已被封禁", "Banned", "场景：/info 中目标用户已被封禁。"),
  d("cmd_role_fetch_failed", "群内身份 · 获取失败", "获取失败", "Failed to fetch", "场景：/info 读取群成员身份失败时显示。"),

  // 群组管理指令
  d("cmd_mod_group_only", "管理指令仅群组可用", "⚠️ 该指令仅在群组中可用，且需要对目标用户的消息回复使用。", "⚠️ This command can only be used in groups, as a reply to the target user's message.", "场景：/ban /unban /mute /unmute /kick /warn /warns /pin 在私聊中发送。置空 = 不回复。"),
  d("cmd_mod_need_reply", "管理指令需要回复目标消息", "⚠️ 请先回复目标用户的消息，再使用：\n{{usage}}", "⚠️ Please reply to the target user's message first, then use:\n{{usage}}", "场景：管理指令没有回复目标用户消息。变量：{{usage}}（对应指令的用法提示）。置空 = 不回复。"),
  d("cmd_usage_ban", "用法提示 · /ban", "/ban（回复目标消息）", "/ban (reply to the target message)", "场景：/ban 缺少回复目标时的用法提示。"),
  d("cmd_usage_unban", "用法提示 · /unban", "/unban（回复目标消息，或直接输入用户 ID）", "/unban (reply to the target message, or enter the user ID directly)", "场景：/unban 缺少回复目标时的用法提示。"),
  d("cmd_usage_mute", "用法提示 · /mute", "/mute [分钟]（回复目标消息，默认 60 分钟）", "/mute [minutes] (reply to the target message, 60 minutes by default)", "场景：/mute 缺少回复目标时的用法提示。"),
  d("cmd_usage_unmute", "用法提示 · /unmute", "/unmute（回复目标消息）", "/unmute (reply to the target message)", "场景：/unmute 缺少回复目标时的用法提示。"),
  d("cmd_usage_kick", "用法提示 · /kick", "/kick（回复目标消息）", "/kick (reply to the target message)", "场景：/kick 缺少回复目标时的用法提示。"),
  d("cmd_usage_warn", "用法提示 · /warn", "/warn [原因]（回复目标消息）", "/warn [reason] (reply to the target message)", "场景：/warn 缺少回复目标时的用法提示。"),
  d("cmd_usage_warns", "用法提示 · /warns", "/warns（回复目标消息）", "/warns (reply to the target message)", "场景：/warns 缺少回复目标时的用法提示。"),
  d("cmd_usage_pin", "用法提示 · /pin", "/pin（回复要置顶的消息）", "/pin (reply to the message to pin)", "场景：/pin 缺少回复目标时的用法提示。"),
  d("cmd_ban_done", "/ban 已封禁", "🔨 已封禁 {{target_name}}（{{target_id}}），该用户将无法再加入群组。", "🔨 Banned {{target_name}} ({{target_id}}). This user can no longer join the group.", "场景：/ban 成功。变量：{{target_name}}、{{target_id}}。置空 = 不回复。"),
  d("cmd_ban_fail", "/ban 失败", "❌ 封禁失败：{{error}}\n\n请确认机器人拥有「封禁用户」管理员权限。", "❌ Failed to ban: {{error}}\n\nMake sure the bot has the “Ban users” administrator permission.", "场景：/ban 失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_unban_done", "/unban 已解封", "✅ 已解除 {{target_name}}（{{target_id}}）的封禁，对方现在可以重新申请入群。", "✅ {{target_name}} ({{target_id}}) has been unbanned and can request to join again.", "场景：/unban 成功。变量：{{target_name}}、{{target_id}}。置空 = 不回复。"),
  d("cmd_unban_fail", "/unban 失败", "❌ 解封失败：{{error}}", "❌ Failed to unban: {{error}}", "场景：/unban 失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_mute_done", "/mute 已禁言", "🔇 已禁言 {{target_name}}（{{target_id}}）{{minutes}} 分钟。", "🔇 Muted {{target_name}} ({{target_id}}) for {{minutes}} minute(s).", "场景：/mute 成功。变量：{{target_name}}、{{target_id}}、{{minutes}}。置空 = 不回复。"),
  d("cmd_mute_fail", "/mute 失败", "❌ 禁言失败：{{error}}\n\n请确认机器人拥有「限制用户」管理员权限。", "❌ Failed to mute: {{error}}\n\nMake sure the bot has the “Restrict users” administrator permission.", "场景：/mute 失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_unmute_done", "/unmute 已解除禁言", "🔊 已解除 {{target_name}}（{{target_id}}）的禁言。", "🔊 {{target_name}} ({{target_id}}) has been unmuted.", "场景：/unmute 成功。变量：{{target_name}}、{{target_id}}。置空 = 不回复。"),
  d("cmd_unmute_fail", "/unmute 失败", "❌ 解除禁言失败：{{error}}", "❌ Failed to unmute: {{error}}", "场景：/unmute 失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_kick_done", "/kick 已移出", "👢 已将 {{target_name}}（{{target_id}}）移出群组（可重新申请入群）。", "👢 Removed {{target_name}} ({{target_id}}) from the group (they may request to join again).", "场景：/kick 成功。变量：{{target_name}}、{{target_id}}。置空 = 不回复。"),
  d("cmd_kick_fail", "/kick 失败", "❌ 踢出失败：{{error}}\n\n请确认机器人拥有「封禁用户」管理员权限。", "❌ Failed to kick: {{error}}\n\nMake sure the bot has the “Ban users” administrator permission.", "场景：/kick 失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_warn_banned", "/warn 达到上限自动封禁", "⚠️ {{target_name}}（{{target_id}}）已被第 {{count}} 次警告，达到 {{limit}} 次上限，已自动封禁。{{#reason}}\n原因：{{reason}}{{/reason}}", "⚠️ {{target_name}} ({{target_id}}) has been warned {{count}} time(s), reaching the limit of {{limit}} and was banned automatically.{{#reason}}\nReason: {{reason}}{{/reason}}", "场景：/warn 累计达到上限并自动封禁成功。变量：{{target_name}}、{{target_id}}、{{count}}、{{limit}}、{{reason}}（可选）。置空 = 不回复。"),
  d("cmd_warn_ban_fail", "/warn 自动封禁失败", "⚠️ 警告已达上限但自动封禁失败：{{error}}", "⚠️ The warning limit was reached but the automatic ban failed: {{error}}", "场景：累计达到上限但自动封禁失败。变量：{{error}}。置空 = 不回复。"),
  d("cmd_warn_done", "/warn 已警告", "⚠️ {{target_name}}（{{target_id}}）被警告（第 {{count}}/{{limit}} 次）。{{#reason}}\n原因：{{reason}}{{/reason}}", "⚠️ {{target_name}} ({{target_id}}) has been warned ({{count}}/{{limit}}).{{#reason}}\nReason: {{reason}}{{/reason}}", "场景：/warn 成功。变量：{{target_name}}、{{target_id}}、{{count}}、{{limit}}、{{reason}}（可选）。置空 = 不回复。"),
  d("cmd_warns", "/warns 警告次数", "📋 {{target_name}}（{{target_id}}）当前警告：{{count}}/{{limit}} 次。", "📋 {{target_name}} ({{target_id}}) currently has {{count}}/{{limit}} warning(s).", "场景：/warns 查询。变量：{{target_name}}、{{target_id}}、{{count}}、{{limit}}。置空 = 不回复。"),
  d("cmd_pin_done", "/pin 已置顶", "📌 已置顶该消息。", "📌 The message has been pinned.", "场景：/pin 成功。置空 = 不回复。"),
  d("cmd_pin_fail", "/pin 失败", "❌ 置顶失败：{{error}}\n\n请确认机器人拥有「置顶消息」管理员权限。", "❌ Failed to pin: {{error}}\n\nMake sure the bot has the “Pin messages” administrator permission.", "场景：/pin 失败。变量：{{error}}。置空 = 不回复。"),
];
