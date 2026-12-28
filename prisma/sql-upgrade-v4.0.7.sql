INSERT OR IGNORE INTO bot_commands (type, name, description, intro, enabled, sort_order, created_time, updated_time)
VALUES ('builtin', 'empty', '无指令菜单', '官方指令，选择后无任何指令菜单列表，包括 /start 启动机器人。', 1, 34, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
