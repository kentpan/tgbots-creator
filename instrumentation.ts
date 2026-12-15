export async function register(): Promise<() => Promise<void>> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return async () => {};
  }

  // v1.1.5: Cloudflare Workers/Pages(OpenNext + nodejs_compat) 下 NEXT_RUNTIME
  // 恒为 "nodejs", 但 workerd 是无常驻进程的 serverless 环境 —— 与既有 Edge
  // 行为保持一致: 不启动 bot 运行时(长轮询)/清理循环/Node 出站代理补丁,
  // bot 通过 Webhook(/api/telegram/webhook/[botId]) 接收更新。
  // v4.0.4: 广告定时器在 Edge 由 pages-adapter/worker.ts 驱动(请求伴跑 + workers
  // Cron Triggers → POST /api/cron/ads, 同一条到期扫描管道), 不依赖本调度器。
  // workerd 运行时 navigator.userAgent 固定为 "Cloudflare-Workers"。
  if (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") {
    return async () => {};
  }

  const { loadDotEnv } = await import("@/lib/dotenv");
  loadDotEnv();

  // Node 24 fetch（undici）Happy Eyeballs 默认每地址仅 250ms 连接尝试窗口，
  // 高延迟出站网络（实测 IPv4 握手 ~240ms 擦边必输、IPv6 ENETUNREACH）下所有
  // fetch 全部 ETIMEDOUT——外部验证接口因此「一直网络异常」（2026-11-03 实测，
  // 修复后同一路径 2/3 成功）。2000ms 是 Node 官方 API 的合法取值范围。
  // v2.1.0: 改用 process.getBuiltinModule —— 静态 await import("node:net") 会被
  // Turbopack 打进 Edge 产物（每次编译刷「node:net is not supported in the Edge
  // Runtime」告警 + Ecmascript file had an error）；getBuiltinModule 无法被静态
  // 追踪，仅在 Node 22.3+ 运行时取用，缺失时安全跳过（仅损失该调优）。
  const getBuiltinModule = (
    process as unknown as {
      getBuiltinModule?: (
        id: string,
      ) => { setDefaultAutoSelectFamilyAttemptTimeout: (timeout: number) => void } | undefined;
    }
  ).getBuiltinModule;
  if (typeof getBuiltinModule === "function") {
    getBuiltinModule.call(process, "node:net")?.setDefaultAutoSelectFamilyAttemptTimeout(2000);
  }

  // Node 出站代理补丁：必须在任何 Bot 实例 / Telegram 请求之前装载
  const { installTelegramProxyFetch } = await import("@/lib/telegram/transport");
  installTelegramProxyFetch();

  // v4.0.5 空库启动自愈：git clone / 新环境没有 prisma/tgbots-creator.db（.gitignore
  // 排除 *.db），node:sqlite 对不存在的文件会新建空库 —— 此前启动任务直接查表会
  // 一片 no such table。检测到空库（admin_users 表缺失）时自动建表 + 种子
  // （与 npm run db:init 同一管道），已初始化的库零开销直接通过。
  try {
    const { ensureDatabaseBootstrap } = await import("@/database/bootstrap");
    await ensureDatabaseBootstrap();
  } catch (error) {
    console.error("Database bootstrap failed:", error);
  }

  const { startBotRuntime, stopBotRuntime } = await import("@/bot/runtime");
  const { startMenuBots, stopAllMenuBots } = await import("@/bot/multi-runtime");
  const { startAdScheduler, stopAdScheduler } = await import("@/services/ad-publisher");

  try {
    await startBotRuntime();
  } catch (error) {
    console.error("Failed to start bot runtime:", error);
  }

  try {
    await startMenuBots();
  } catch (error) {
    console.error("Failed to start menu bots:", error);
  }

  try {
    startAdScheduler();
  } catch (error) {
    console.error("Failed to start ad scheduler:", error);
  }

  return async () => {
    try {
      await stopBotRuntime();
    } catch (error) {
      console.error("Failed to stop bot runtime:", error);
    }
    try {
      await stopAllMenuBots();
    } catch (error) {
      console.error("Failed to stop menu bots:", error);
    }
    try {
      stopAdScheduler();
    } catch (error) {
      console.error("Failed to stop ad scheduler:", error);
    }
  };
}
