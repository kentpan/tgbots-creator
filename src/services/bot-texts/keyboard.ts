import type { BotTextDef } from "@/services/bot-messages";

/**
 * 消息内嵌按钮 / 自定义键盘按钮点击后的系统提示（按钮动作无法执行、指令不可用、菜单过期等）。
 * 变量：{{var}} 取运行时值；{{#var}}…{{/var}} = 该变量非空时才输出其中的行。
 */
function d(key: string, label: string, defaultValue: string, en: string, description = ""): BotTextDef {
  return { key, group: "keyboard", label, defaultValue, en, description };
}

export const KEYBOARD_TEXTS: BotTextDef[] = [
  d("kb_command_private_only", "指令按钮 · 群组私有指令", "⚠️ /{{command}} 是群组私有指令，仅在绑定的群组（ID {{chat_id}}）内可用。", "⚠️ /{{command}} is a group-private command and can only be used in its bound group (ID {{chat_id}}).", "场景：在绑定群组之外点击群组私有指令按钮。变量：{{command}}、{{chat_id}}。置空 = 不回复。"),
  d("kb_config_read_failed", "按钮 · 机器人配置读取失败", "⚠️ 机器人配置读取失败，请稍后重试。", "⚠️ Failed to read the bot configuration. Please try again later.", "场景：点击带门禁的按钮时无法读取机器人配置。置空 = 不回复。"),
  d("kb_url_invalid", "按钮 · 链接不可用", "⚠️ 该按钮链接地址暂不可用，请稍后重试。", "⚠️ This button's link is currently unavailable. Please try again later.", "场景：按钮配置的链接不合法。置空 = 不回复。"),
  d("kb_button_unavailable", "按钮 · 暂不可用", "⚠️ 该按钮暂不可用，请稍后重试。", "⚠️ This button is currently unavailable. Please try again later.", "场景：WebApp 按钮地址不合法等无法执行的情况。置空 = 不回复。"),
  d("kb_submenu_missing", "按钮 · 子菜单不存在", "⚠️ 该按钮指向的子菜单不存在", "⚠️ The submenu this button points to no longer exists", "场景：「进入子菜单」按钮没有子菜单内容。置空 = 不回复。"),
  d("kb_command_unspecified", "指令按钮 · 未指定指令", "（未指定）", "(not set)", "场景：执行指令按钮没有配置指令名时，提示中的指令名占位。"),
  d("kb_command_unavailable", "指令按钮 · 指令不可用", "⚠️ 指令 /{{command}} 暂不可用，请稍后重试。", "⚠️ The command /{{command}} is currently unavailable. Please try again later.", "场景：按钮对应的指令未启用或不存在。变量：{{command}}。置空 = 不回复。"),
  d("kb_tgapi_only", "按钮 · 仅 TGAPI 机器人支持", "⚠️ TGAPI 功能按钮仅 TGAPI 申请机器人支持：请在机器人配置中启用 TGAPI 申请。", "⚠️ TGAPI function buttons are only supported by the TGAPI bot: enable TGAPI in the bot settings.", "场景：非 TGAPI 机器人点击了 TGAPI 功能按钮。置空 = 不回复。"),
  d("kb_back_at_root", "按钮 · 已在主菜单", "已在主菜单", "You are already in the main menu", "场景：在根菜单点击「返回上一级菜单」按钮。置空 = 不回复。"),
  d("kb_album_buttons_hint", "相册消息的按钮提示", "请使用下方按钮", "Please use the buttons below", "场景：相册消息无法携带内嵌按钮时，在相册后补发的一条带按钮消息的正文。"),
  d("kb_content_empty", "消息内容为空占位", "（未配置内容）", "(no content configured)", "场景：按钮「发送一条消息」的内容为空时发送的占位文字。"),
  d("kb_menu_outdated", "菜单已过期提示", "此菜单已过期，请发送 /start 获取最新菜单", "This menu is outdated. Please send /start to get the latest one", "场景：点击了旧初始消息上已过期的 TGAPI 菜单按钮。置空 = 不提示（仍拦截点击）。"),
  d("kb_conversation_reset", "会话状态失效提示", "⚠️ 会话状态已失效，请重新发送 /start 开始。", "⚠️ The conversation state was lost. Please send /start to start over.", "场景：TGAPI 对话流程状态损坏被重置后。置空 = 不提示。"),
  d("kb_menu_button_default", "聊天菜单按钮默认文字", "打开应用", "Open app", "场景：机器人配置了聊天菜单按钮但未填写文字时的默认文字。"),
];
