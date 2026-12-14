import { parseBotFeatureConfig } from "@/services/bot-feature-config";

export type BotKind = "normal" | "ad";

/**
 * 读取机器人类型（v4.0.3）：bots.config.adBot.enabled = true 表示「广告机器人」。
 * 广告机器人沿用通用「新增机器人」流程创建，在「机器人管理 → 功能配置 → 广告配置」
 * 面板开启并选择多条广告（adBot.campaignIds，数组顺序 = 发布顺序）；
 * 发布时由该机器人把所选广告发布到其登记的群组（group_bot_admins）。
 * 缺省/旧数据一律视为普通机器人。
 */
export function readBotKind(config: string): BotKind {
  return parseBotFeatureConfig(config, false).adBot.enabled ? "ad" : "normal";
}

export function isAdBot(bot: { config: string }): boolean {
  return readBotKind(bot.config) === "ad";
}

/**
 * 机器人关联的广告 id 有序列表（ad_campaigns.id 十进制字符串；
 * 未开启广告模式或未选择 = 空数组）。v4.0.2 旧单值 campaignId 由解析层兼容展开。
 */
export function readAdCampaignIds(config: string): string[] {
  const adBot = parseBotFeatureConfig(config, false).adBot;
  return adBot.enabled ? adBot.campaignIds : [];
}
