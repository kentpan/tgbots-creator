import type { BotTextDef } from "@/services/bot-messages";

/**
 * 群管家套件文案：签到积分 / 关键词自动回复 / 违规词防护（指令回复与提示）。
 * 变量：{{var}} 取运行时值；{{#var}}…{{/var}} = 该变量非空时才输出其中的内容。
 */
function d(key: string, label: string, defaultValue: string, en: string, description = ""): BotTextDef {
  return { key, group: "groupops", label, defaultValue, en, description };
}

export const GROUPOPS_TEXTS: BotTextDef[] = [
  d("go_gate_disabled", "群管家 · 功能未启用", "⚠️ 该功能暂未启用。", "⚠️ This feature is not enabled.", "场景：机器人实例没有加载群管家能力时使用相关指令。置空 = 不回复。"),
  d("go_gate_panel_off", "群管家 · 面板未开启", "⚠️ 本机器人未开启该功能面板：请联系管理员在后台「功能配置」中开启。", "⚠️ This feature panel is not enabled for this bot. Please ask an administrator to enable it in the admin panel.", "场景：对应功能面板关闭时使用相关指令。置空 = 不回复。"),
  d("go_admin_only", "群管家 · 指令仅群管理员可用", "⚠️ 该指令仅群管理员可用。", "⚠️ This command is available to group administrators only.", "场景：普通成员使用群管家管理指令。置空 = 不回复。"),
  d("go_user_fallback", "群管家 · 用户默认称呼", "用户", "User", "场景：无法取得用户姓名时的称呼。"),

  // 签到积分
  d("go_checkin_group_only", "签到 · 仅群组可用", "⚠️ 签到仅在群组中可用。", "⚠️ Check-in is only available in groups.", "场景：在私聊中签到。置空 = 不回复。"),
  d("go_checkin_already", "签到 · 今日已签到", "📅 你今天已经签到过啦（{{day}}）。\n\n• 当前积分：{{points}}\n• 连续签到：{{streak}} 天", "📅 You have already checked in today ({{day}}).\n\n• Points: {{points}}\n• Streak: {{streak}} day(s)", "场景：同一天重复签到。变量：{{day}}（北京时间日期）、{{points}}、{{streak}}。置空 = 不回复。"),
  d("go_checkin_done", "签到 · 签到成功", "✅ 签到成功（{{day}}）！\n\n• 今日获得：+{{awarded}} 分{{#bonus}}（含连续奖励 +{{bonus}}）{{/bonus}}\n• 当前积分：{{points}}\n• 连续签到：{{streak}} 天{{#fire}} 🔥{{/fire}}", "✅ Checked in ({{day}})!\n\n• Earned today: +{{awarded}} point(s){{#bonus}} (incl. streak bonus +{{bonus}}){{/bonus}}\n• Points: {{points}}\n• Streak: {{streak}} day(s){{#fire}} 🔥{{/fire}}", "场景：签到成功。变量：{{day}}、{{awarded}}、{{bonus}}（有连续奖励时）、{{points}}、{{streak}}、{{fire}}（连续 ≥3 天时有值）。置空 = 不回复。"),
  d("go_points_group_only", "积分查询 · 仅群组可用", "⚠️ 积分查询仅在群组中可用。", "⚠️ Points lookup is only available in groups.", "场景：在私聊中查询积分。置空 = 不回复。"),
  d("go_points_empty", "积分查询 · 暂无记录", "📊 你还没有积分记录，发送「签到」或 /checkin 开始积累积分。", "📊 You have no points yet. Send “签到” (check-in) or /checkin to start earning points.", "场景：用户没有任何签到记录。置空 = 不回复。"),
  d("go_points", "积分查询 · 个人积分", "📊 {{name}} 的积分\n\n• 积分：{{points}}\n• 连续签到：{{streak}} 天\n• 最佳连续：{{best}} 天\n• 最近签到：{{last}}", "📊 Points for {{name}}\n\n• Points: {{points}}\n• Current streak: {{streak}} day(s)\n• Best streak: {{best}} day(s)\n• Last check-in: {{last}}", "场景：查询个人积分。变量：{{name}}、{{points}}、{{streak}}、{{best}}、{{last}}。置空 = 不回复。"),
  d("go_rank_group_only", "排行榜 · 仅群组可用", "⚠️ 排行榜仅在群组中可用。", "⚠️ The leaderboard is only available in groups.", "场景：在私聊中查看排行。置空 = 不回复。"),
  d("go_rank_empty", "排行榜 · 暂无数据", "🏆 暂无积分数据，发送「签到」抢沙发。", "🏆 No points yet — be the first to check in (“签到”).", "场景：群内还没有任何积分记录。置空 = 不回复。"),
  d("go_rank", "排行榜 · 列表", "🏆 积分排行榜\n\n{{lines}}", "🏆 Points leaderboard\n\n{{lines}}", "场景：群内积分排行。变量：{{lines}}（逐行，见「排行榜 · 单行」）。置空 = 不回复。"),
  d("go_rank_line", "排行榜 · 单行", "{{#medal}}{{medal}} {{/medal}}{{name}}：{{points}} 分{{#streak}}（连续 {{streak}} 天，最佳 {{best}} 天）{{/streak}}", "{{#medal}}{{medal}} {{/medal}}{{name}}: {{points}} point(s){{#streak}} (streak {{streak}} day(s), best {{best}}){{/streak}}", "场景：排行榜中每位成员的一行。变量：{{medal}}（前三名）、{{name}}、{{points}}、{{streak}}（连续 >1 天时有）、{{best}}。"),
  d("go_rank_user_fallback", "排行榜 · 成员默认称呼", "用户 {{id}}", "User {{id}}", "场景：成员没有姓名与用户名时的称呼。变量：{{id}}。"),
  d("go_addpoints_need_reply", "调整积分 · 需要回复目标消息", "⚠️ 请先回复目标用户的消息，再使用：/addpoints [±积分]（如 /addpoints 50 或 /addpoints -10）", "⚠️ Please reply to the target user's message first, then use: /addpoints [±points] (e.g. /addpoints 50 or /addpoints -10)", "场景：/addpoints 没有回复目标消息。置空 = 不回复。"),
  d("go_addpoints_invalid", "调整积分 · 增量无效", "⚠️ 积分增量无效：/addpoints [±积分]（如 /addpoints 50 或 /addpoints -10）", "⚠️ Invalid points amount: /addpoints [±points] (e.g. /addpoints 50 or /addpoints -10)", "场景：/addpoints 的数值无法解析或为 0。置空 = 不回复。"),
  d("go_addpoints_done", "调整积分 · 已调整", "✅ 已调整 {{name}} 的积分 {{delta}}，当前 {{points}} 分。", "✅ Adjusted {{name}}'s points by {{delta}}. Current total: {{points}}.", "场景：/addpoints 成功。变量：{{name}}、{{delta}}（带正负号）、{{points}}。置空 = 不回复。"),

  // 关键词自动回复
  d("kw_group_only_add", "关键词 · /addkw 仅群组可用", "⚠️ 关键词规则按群组维护，请在群组中使用 /addkw。", "⚠️ Keyword rules are maintained per group. Please use /addkw in the group.", "场景：在私聊中使用 /addkw。置空 = 不回复。"),
  d("kw_add_usage", "关键词 · /addkw 用法", "⚠️ 用法：/addkw [exact|contains|regex] 关键词 | 回复文本\n\n• 省略匹配方式默认 contains（包含匹配）\n• exact = 完全一致；regex = 正则（忽略大小写）\n• 回复文本支持变量：{{name}} 用户名、{{id}} 用户 ID、{{chat}} 群名\n• 示例：/addkw contains 购买 | 请联系管理员 @admin", "⚠️ Usage: /addkw [exact|contains|regex] keyword | reply text\n\n• The match type defaults to contains\n• exact = exact match; regex = regular expression (case-insensitive)\n• The reply supports variables: {{name}} user name, {{id}} user ID, {{chat}} group name\n• Example: /addkw contains buy | Please contact the admin @admin", "场景：/addkw 没有带参数。置空 = 不回复。"),
  d("kw_add_missing_reply", "关键词 · 缺少回复文本", "⚠️ 缺少「|」分隔的回复文本：/addkw [exact|contains|regex] 关键词 | 回复文本", "⚠️ Missing the reply text after “|”: /addkw [exact|contains|regex] keyword | reply text", "场景：/addkw 参数中没有「|」。置空 = 不回复。"),
  d("kw_add_empty", "关键词 · 关键词或回复为空", "⚠️ 关键词与回复文本均不能为空：/addkw [exact|contains|regex] 关键词 | 回复文本", "⚠️ Keyword and reply text cannot be empty: /addkw [exact|contains|regex] keyword | reply text", "场景：/addkw 的关键词或回复文本为空。置空 = 不回复。"),
  d("kw_add_bad_regex", "关键词 · 正则无效", "⚠️ 正则表达式无效，请检查后重试。", "⚠️ Invalid regular expression. Please check it and try again.", "场景：/addkw regex 的正则无法解析。置空 = 不回复。"),
  d("kw_add_done", "关键词 · 规则已添加", "✅ 关键词规则 #{{id}} 已添加\n\n• 关键词：{{keyword}}\n• 匹配：{{match}}\n• 回复：{{reply}}", "✅ Keyword rule #{{id}} added\n\n• Keyword: {{keyword}}\n• Match: {{match}}\n• Reply: {{reply}}", "场景：/addkw 成功。变量：{{id}}、{{keyword}}、{{match}}、{{reply}}。置空 = 不回复。"),
  d("kw_group_only_del", "关键词 · /delkw 仅群组可用", "⚠️ 关键词规则按群组维护，请在群组中使用 /delkw。", "⚠️ Keyword rules are maintained per group. Please use /delkw in the group.", "场景：在私聊中使用 /delkw。置空 = 不回复。"),
  d("kw_del_usage", "关键词 · /delkw 用法", "⚠️ 用法：/delkw 关键词 或 /delkw #规则ID（先用 /listkw 查看）", "⚠️ Usage: /delkw keyword or /delkw #ruleID (use /listkw to find the ID)", "场景：/delkw 没有带参数。置空 = 不回复。"),
  d("kw_del_done", "关键词 · 规则已删除", "✅ 已删除规则 #{{id}}。", "✅ Rule #{{id}} deleted.", "场景：按 ID 删除成功。变量：{{id}}。置空 = 不回复。"),
  d("kw_del_not_found", "关键词 · 规则不存在", "⚠️ 未找到规则 #{{id}}（用 /listkw 查看）。", "⚠️ Rule #{{id}} not found (use /listkw to list rules).", "场景：按 ID 删除但规则不存在。变量：{{id}}。置空 = 不回复。"),
  d("kw_del_keyword_missing", "关键词 · 本群没有该关键词规则", "⚠️ 本群没有关键词「{{keyword}}」的规则（用 /listkw 查看）。", "⚠️ This group has no rule for the keyword “{{keyword}}” (use /listkw to list rules).", "场景：按关键词删除但规则不存在。变量：{{keyword}}。置空 = 不回复。"),
  d("kw_del_keyword_done", "关键词 · 已按关键词删除", "✅ 已删除关键词「{{keyword}}」的规则。", "✅ The rule for the keyword “{{keyword}}” was deleted.", "场景：按关键词删除成功。变量：{{keyword}}。置空 = 不回复。"),
  d("kw_group_only_list", "关键词 · /listkw 仅群组可用", "⚠️ 关键词规则按群组维护，请在群组中使用 /listkw。", "⚠️ Keyword rules are maintained per group. Please use /listkw in the group.", "场景：在私聊中使用 /listkw。置空 = 不回复。"),
  d("kw_list_empty", "关键词 · 暂无规则", "📋 本群暂无关键词规则，管理员可用 /addkw 添加。", "📋 This group has no keyword rules yet. Administrators can add them with /addkw.", "场景：本群与全局都没有关键词规则。置空 = 不回复。"),
  d("kw_list_line", "关键词 · 列表单行", "#{{id}} [{{match}}] {{keyword}} → {{reply}}{{#global}}（全局）{{/global}}{{#disabled}}（停用）{{/disabled}}", "#{{id}} [{{match}}] {{keyword}} → {{reply}}{{#global}} (global){{/global}}{{#disabled}} (disabled){{/disabled}}", "场景：关键词规则列表中的一行。变量：{{id}}、{{match}}、{{keyword}}、{{reply}}、{{global}}（全局规则时有值）、{{disabled}}（停用时有值）。"),
  d("kw_list", "关键词 · 规则列表", "📋 关键词规则\n\n{{lines}}\n\n删除：/delkw 关键词 或 /delkw #ID", "📋 Keyword rules\n\n{{lines}}\n\nDelete: /delkw keyword or /delkw #ID", "场景：/listkw 的回复。变量：{{lines}}（逐行）。置空 = 不回复。"),
  d("kw_name_fallback", "关键词回复 · 用户名变量默认值", "朋友", "friend", "场景：关键词回复使用 {{name}} 变量而用户没有姓名时的取值。"),

  // 违规词防护
  d("bad_warn_default", "违规词 · 默认警告", "⚠️ {{offender}} 的消息包含违规内容，已被{{action}}。请遵守群规。", "⚠️ A message from {{offender}} contained prohibited content and was {{action}}. Please follow the group rules.", "场景：命中违规词且面板未配置警告文案。变量：{{offender}}、{{action}}（移除/记录）。置空 = 不警告。"),
  d("bad_action_removed", "违规词 · 处置结果 · 已移除", "移除", "removed", "场景：违规消息已被删除时 {{action}} 的取值。"),
  d("bad_action_logged", "违规词 · 处置结果 · 已记录", "记录", "logged", "场景：违规消息未被删除时 {{action}} 的取值。"),
  d("bad_warn_note_suffix", "违规词 · 警告附带的规则备注", "\n（规则备注：{{note}}）", "\n(Rule note: {{note}})", "场景：命中的违规词配置了备注时接在警告之后。变量：{{note}}。"),
  d("bad_offender_fallback", "违规词 · 用户默认称呼", "该用户", "This user", "场景：无法识别发言者时 {{offender}} 的取值。"),
  d("bad_group_only_add", "违规词 · /addbad 仅群组可用", "⚠️ 违规词规则按群组维护，请在群组中使用 /addbad。", "⚠️ Badword rules are maintained per group. Please use /addbad in the group.", "场景：在私聊中使用 /addbad。置空 = 不回复。"),
  d("bad_add_usage", "违规词 · /addbad 用法", "⚠️ 用法：/addbad 违规词 [备注]\n\n• 默认子串匹配（忽略大小写）\n• 正则：以 re: 前缀书写，如 /addbad re:(加|卖)微[信药] 引流广告\n• 生效需机器人具备「删除消息」管理员权限（按配置动作执行）", "⚠️ Usage: /addbad badword [note]\n\n• Substring match by default (case-insensitive)\n• Regular expressions: prefix with re:, e.g. /addbad re:(buy|sell)coins spam\n• Deleting messages requires the “Delete messages” administrator permission; other actions run as configured", "场景：/addbad 没有带参数。置空 = 不回复。"),
  d("bad_add_done", "违规词 · 已添加", "✅ 违规词 #{{id}} 已添加：{{pattern}}{{#note}}（备注：{{note}}）{{/note}}", "✅ Badword #{{id}} added: {{pattern}}{{#note}} (note: {{note}}){{/note}}", "场景：/addbad 成功。变量：{{id}}、{{pattern}}、{{note}}（可选）。置空 = 不回复。"),
  d("bad_group_only_del", "违规词 · /delbad 仅群组可用", "⚠️ 违规词规则按群组维护，请在群组中使用 /delbad。", "⚠️ Badword rules are maintained per group. Please use /delbad in the group.", "场景：在私聊中使用 /delbad。置空 = 不回复。"),
  d("bad_del_usage", "违规词 · /delbad 用法", "⚠️ 用法：/delbad 违规词 或 /delbad #ID（先用 /listbad 查看）", "⚠️ Usage: /delbad badword or /delbad #ID (use /listbad to find the ID)", "场景：/delbad 没有带参数。置空 = 不回复。"),
  d("bad_del_done", "违规词 · 已按 ID 删除", "✅ 已删除违规词 #{{id}}。", "✅ Badword #{{id}} deleted.", "场景：按 ID 删除成功。变量：{{id}}。置空 = 不回复。"),
  d("bad_del_not_found", "违规词 · 规则不存在", "⚠️ 未找到违规词 #{{id}}（用 /listbad 查看）。", "⚠️ Badword #{{id}} not found (use /listbad to list rules).", "场景：按 ID 删除但规则不存在。变量：{{id}}。置空 = 不回复。"),
  d("bad_del_pattern_missing", "违规词 · 本群没有该违规词", "⚠️ 本群没有违规词「{{pattern}}」（用 /listbad 查看）。", "⚠️ This group has no badword “{{pattern}}” (use /listbad to list rules).", "场景：按违规词删除但规则不存在。变量：{{pattern}}。置空 = 不回复。"),
  d("bad_del_pattern_done", "违规词 · 已按违规词删除", "✅ 已删除违规词「{{pattern}}」。", "✅ Badword “{{pattern}}” deleted.", "场景：按违规词删除成功。变量：{{pattern}}。置空 = 不回复。"),
  d("bad_group_only_list", "违规词 · /listbad 仅群组可用", "⚠️ 违规词规则按群组维护，请在群组中使用 /listbad。", "⚠️ Badword rules are maintained per group. Please use /listbad in the group.", "场景：在私聊中使用 /listbad。置空 = 不回复。"),
  d("bad_list_empty", "违规词 · 暂无规则", "📋 本群暂无违规词，管理员可用 /addbad 添加。", "📋 This group has no badwords yet. Administrators can add them with /addbad.", "场景：本群与全局都没有违规词。置空 = 不回复。"),
  d("bad_list_line_local", "违规词 · 列表单行（本群）", "#{{id}} {{pattern}}{{#note}}（{{note}}）{{/note}}{{#disabled}}（停用）{{/disabled}}", "#{{id}} {{pattern}}{{#note}} ({{note}}){{/note}}{{#disabled}} (disabled){{/disabled}}", "场景：本群违规词列表中的一行。变量：{{id}}、{{pattern}}、{{note}}（可选）、{{disabled}}（停用时有值）。"),
  d("bad_list_line_global", "违规词 · 列表单行（全局）", "#{{id}} {{pattern}}（全局）{{#disabled}}（停用）{{/disabled}}", "#{{id}} {{pattern}} (global){{#disabled}} (disabled){{/disabled}}", "场景：全局违规词列表中的一行。变量：{{id}}、{{pattern}}、{{disabled}}（停用时有值）。"),
  d("bad_list", "违规词 · 规则列表", "📋 违规词库\n\n{{lines}}\n\n删除：/delbad 违规词 或 /delbad #ID", "📋 Badword list\n\n{{lines}}\n\nDelete: /delbad badword or /delbad #ID", "场景：/listbad 的回复。变量：{{lines}}（逐行）。置空 = 不回复。"),
];
