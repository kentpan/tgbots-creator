#!/usr/bin/env bash
# ============================================================================
# deploy.sh — TG Bots Creator 一键构建部署包(可选携带 SQLite 数据库最新数据)
# ----------------------------------------------------------------------------
# 用途: 在项目根目录一键 `bash deploy.sh`:
#   1. npm run build(Next.js output:"standalone", 产物 .next/standalone/,
#      scripts/post-build.mjs 自动内嵌 .next/static + public, 无需 node_modules)
#      (DEPLOY_SKIP_BUILD=1 bash deploy.sh 可跳过 build, 直接用现有产物重组装)
#   2. 全部复制到 dist/ 目录(.next/standalone 原样内嵌)
#      + 部署包安全兜底: 产物内绝不允许出现 .env*(密钥/内部配置)
#   3. 生成 dist/package.json(start 脚本适配 dist 结构) +
#      dist/ecosystem.config.cjs(pm2 持久化配置) + dist/.env.example(最小可跑配置)
#   4. 数据库(由 --db 参数决定):
#      · 带 --db: 打包数据库最新数据 → dist/prisma/tgbots-creator.db.snapshot
#        优先用 node:sqlite 的 VACUUM INTO 生成一致性快照(自动合并 WAL,
#        服务运行中也可安全打包), 快照通过 integrity_check + 核心表核验后才进包
#      · 不带 --db: 不打数据库(适合已有库的正式环境更新代码)
#   5. 带 dist/ 目录一起打包为 zip(输出到 download/):
#      · 不带 --db → download/tgbots-creator-年月日.zip
#      · 带  --db → download/tgbots-creator-db-年月日.zip
#
# 用法:
#   bash deploy.sh          # 纯代码部署包(不含数据库)
#   bash deploy.sh --db     # 代码 + 数据库最新数据(一致性快照)
#   DEPLOY_SKIP_BUILD=1 bash deploy.sh [--db]   # 跳过 build, 直接重组装+打包
#
# 服务器部署(pm2 持久化; 服务器要求 Node ≥22.5, 建议 ≥22.9):
#   unzip tgbots-creator[-db]-YYYYMMDD.zip -d /目标路径   # 解压直接得到 /目标路径/dist/
#   cd /目标路径/dist
#   cp .env.example .env         # 首次部署: 设 PORT / DATABASE_URI(不设则 prestart 自动用 example)
#   pm2 start ecosystem.config.cjs             # pm2 启动 npm start 并守护
#   pm2 save && pm2 startup                    # 开机自启(一次性, 按提示执行输出命令)
#   pm2 logs tgbots-creator / pm2 restart tgbots-creator   # 日常运维
#   (--db 包: 数据库在 dist/prisma/tgbots-creator.db, 起服即带最新数据;
#    纯代码包: 起服后沿用服务器已有库, 或自配 .env 的 DATABASE_URI)
#
# 环境要求: npm 项目; Node ≥22.5(node:sqlite 内置 SQLite 驱动, 用于 --db 快照
# 与运行时 SQLite), 建议 ≥22.9(--env-file-if-exists)。
# ============================================================================
set -euo pipefail
# ---- 失败可见化(防静默中断): 任何一步失败立即打印行号与续跑方式, 绝不无声退出 ----
trap 'echo "!! deploy.sh 在第 ${LINENO} 行附近失败(exit=$?), 已中止; dist/ 保留现状。修复后可 DEPLOY_SKIP_BUILD=1 bash deploy.sh 重跑(跳过 build 直接重组装+打包)" >&2' ERR

usage() {
  echo "deploy.sh — TG Bots Creator 构建打包脚本"
  echo "用法: bash deploy.sh [--db]"
  echo "  (不带参数)  纯代码部署包, 不含数据库 —— 适合已有库的正式环境更新"
  echo "  --db        额外打包数据库最新数据(prisma/tgbots-creator.db 一致性快照)"
  echo "  DEPLOY_SKIP_BUILD=1 bash deploy.sh [--db]   # 跳过 next build 直接重组装+打包"
}

# ---- 参数解析: --db = 携带数据库最新数据 ----
WITH_DB=0
for arg in "$@"; do
  case "$arg" in
    --db) WITH_DB=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "!! 未知参数: $arg" >&2; usage; exit 1 ;;
  esac
done

# ---- 定位项目根(脚本必须在项目根目录) ----
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

if [ "${DEPLOY_SKIP_BUILD:-0}" = "1" ]; then
  echo "==> [1/6] 跳过 next build(DEPLOY_SKIP_BUILD=1, 使用现有 .next/standalone)..."
else
  echo "==> [1/6] npm run build(Next.js standalone, 产物 .next/standalone/)..."
  npm run build
fi

STANDALONE=".next/standalone"
if [ ! -f "$STANDALONE/server.js" ]; then
  echo "!! 构建失败: 未找到 $STANDALONE/server.js" >&2
  echo "   (output:\"standalone\" 未生效? 检查是否误注入了 NEXT_ON_PAGES=1 / CF_PAGES=1)" >&2
  exit 1
fi

echo "==> [2/6] 组装 dist/ + 安全兜底..."
# 优先 rm -rf(服务器/CI 正常); 受管沙箱(如 WorkBuddy shim)拦截大目录批量删除时
# 回落 mv 挪走旧 dist —— 本地打包不受阻, 垃圾目录可随手清理。
if [ -d dist ]; then
  rm -rf dist 2>/dev/null || mv dist "dist.trash-$(date +%Y%m%d%H%M%S)"
fi
mkdir -p dist
# .next/standalone 自包含(server.js + 追踪的 node_modules + 内嵌 static/public,
# 由 scripts/post-build.mjs 完成), 保持原始目录结构:
# `node .next/standalone/server.js` 约定, 不做展平, 避免破坏产物内部相对路径。
mkdir -p dist/.next
cp -a "$STANDALONE" dist/.next/standalone

# ---- 部署包安全兜底(绝不进部署包) ----
# 产物内绝不允许出现 .env*(密钥/数据库连接一律由部署侧 .env 提供);
# 也不允许出现任何 SQLite 数据库文件(数据库只经 --db 快照通道进包)。
rm -f dist/.env dist/.env.* 2>/dev/null || true
find dist -name '*.db' -o -name '*.db-wal' -o -name '*.db-shm' 2>/dev/null | while read -r f; do rm -f "$f"; done
echo "    已组装 dist/(.next/standalone 自包含运行时), .env* / *.db 红线兜底完成"

echo "==> [3/6] 生成 dist/package.json + pm2 配置 + .env.example..."
# ---- dist/package.json(start 脚本适配 dist 结构: .next/standalone/server.js) ----
node - <<'NODEEOF'
const fs = require("fs");
let root = {};
try { root = JSON.parse(fs.readFileSync("package.json", "utf8")); } catch {}
const pkg = {
  name: "tgbots-creator",
  version: root.version || "1.0.0",
  private: true,
  engines: { node: ">=22.5" },
  scripts: {
    start: "node prestart.mjs && NODE_ENV=production node --env-file-if-exists=.env .next/standalone/server.js",
  },
};
fs.writeFileSync("dist/package.json", JSON.stringify(pkg, null, 2) + "\n");
console.log("    dist/package.json start → prestart.mjs && node .next/standalone/server.js(.env 可配 PORT/DATABASE_URI)");
NODEEOF
# ---- pm2 持久化配置 ----
cat > dist/ecosystem.config.cjs <<'PM2EOF'
// ============================================================================
// ecosystem.config.cjs — pm2 持久化配置(在 dist/ 目录内使用)
//   启动:     pm2 start ecosystem.config.cjs
//   开机自启:  pm2 save && pm2 startup   (一次性, 按提示执行输出的命令)
//   日常运维:  pm2 logs tgbots-creator | pm2 restart tgbots-creator
//              | pm2 stop tgbots-creator | pm2 delete tgbots-creator
// 说明: script=npm + args=start → 执行 package.json 的 start;
//       instances=1 强制单实例(SQLite 单写者, 绝不能 cluster 多实例同写一个库);
//       PORT / DATABASE_URI 不在 pm2 层注入 —— 由 dist/.env(如 'PORT=4100')
//       或 shell 环境决定, 否则 pm2 注入会覆盖 .env 导致用户配置永远不生效。
// ============================================================================
module.exports = {
  apps: [{
    name: 'tgbots-creator',
    cwd: __dirname,
    script: 'npm',
    args: 'start',
    instances: 1,
    exec_mode: 'fork',
    autorestart: true,
    max_memory_restart: '1G',
    env: { NODE_ENV: 'production' },
  }],
}
PM2EOF
# ---- .env.example(最小可跑配置; prestart 在 .env 缺失时自动复制为 .env) ----
cat > dist/.env.example <<'ENVEOF'
# TG Bots Creator 部署最小配置(dist/ 目录内 .env)
# 监听端口(服务器上 4100 为默认约定端口, 按需修改)
PORT=4100
# SQLite 数据库路径(file: 相对路径按 dist/ 目录解析; --db 包首次起服自动生成此文件)
DATABASE_URI=file:./prisma/tgbots-creator.db
# Server Actions 允许的来源(按实际域名修改; 不配置则仅本机可用后台写操作)
# SERVER_ACTIONS_ALLOWED_ORIGINS=*.your-domain.com
ENVEOF
# ---- config.toml 随包（instrumentation/config 模块从 dist 根目录读取，
#      缺失会 "Configuration file not found: config.toml" 500）。
#      仓库内 config.toml 为无密钥模板（token 为空串），可安全随包；
#      服务器上的真实 Token 经 dist/.env / 后台配置提供，不被此模板覆盖语义 ----
if [ -f config.toml ]; then
  cp -f config.toml dist/config.toml
  echo "    已随包 config.toml(无密钥模板)"
else
  echo "!! 项目根缺少 config.toml(Node 形态运行时必需), 打包中止" >&2
  exit 1
fi
echo "    已生成 dist/package.json / ecosystem.config.cjs / .env.example"

echo "==> [4/6] 数据库处理..."
if [ "$WITH_DB" = "1" ]; then
  # ---- 定位数据库: 默认 prisma/bot-groups.db; .env 的 DATABASE_URI(file:) 可覆盖 ----
  DB_FILE="prisma/bot-groups.db"
  if [ -f .env ]; then
    ENV_DB="$(awk -F= '/^DATABASE_URI=/{val=$0; sub(/^DATABASE_URI=/,"",val); print val; exit}' .env | tr -d '"' | tr -d "'" | sed 's/^file://')"
    if [ -n "$ENV_DB" ] && [ -f "$ENV_DB" ]; then
      DB_FILE="$ENV_DB"
    fi
  fi
  if [ ! -f "$DB_FILE" ]; then
    echo "!! 未找到数据库 $DB_FILE(全局唯一 SQLite 库; 若经 .env DATABASE_URI 自定义过路径请检查)" >&2
    exit 1
  fi
  echo "    --db: 打包数据库最新数据($DB_FILE → dist/prisma/tgbots-creator.db.snapshot)"
  mkdir -p dist/prisma
  if command -v node >/dev/null 2>&1 && node -e 'require("node:sqlite")' 2>/dev/null; then
    # ---- 一致性快照: VACUUM INTO 会读取主库+WAL 生成合并后的完整快照,
    #      服务运行中(WAL 活跃)也可安全打包 —— 源头上杜绝「打到的库缺最新写入」;
    #      快照必须通过 integrity_check + 核心表核验后才重命名为正式文件 ----
    # 注意: SQLite 把 VACUUM INTO 的相对路径解析到「数据库文件所在目录」下,
    # 必须转绝对路径, 否则 disk I/O error(errcode 2570)。
    DB_FILE_ABS="$(cd "$(dirname "$DB_FILE")" && pwd)/$(basename "$DB_FILE")"
    DB_FILE="$DB_FILE_ABS" node - <<'NODEEOF'
const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const SRC = process.env.DB_FILE;
const TMP = "dist/prisma/tgbots-creator.db.snapshot.tmp";
const DST = "dist/prisma/tgbots-creator.db.snapshot";
fs.rmSync(TMP, { force: true });
fs.rmSync(DST, { force: true });
const src = new DatabaseSync(SRC);
src.exec("PRAGMA busy_timeout = 10000");
src.exec("VACUUM INTO '" + TMP + "'");
src.close();
const snap = new DatabaseSync(TMP, { readOnly: true });
const ic = snap.prepare("PRAGMA integrity_check").get();
if (!ic || ic.integrity_check !== "ok") {
  snap.close();
  throw new Error("integrity_check 未通过: " + JSON.stringify(ic));
}
const tables = snap.prepare("SELECT name, type FROM sqlite_master").all().filter((r) => r.type === "table").length;
const must = ["admin_users", "app_settings", "roles"];
const missing = [];
for (const t of must) {
  try { snap.prepare('SELECT COUNT(*) c FROM "' + t + '"').get(); } catch { missing.push(t); }
}
snap.close();
if (missing.length) {
  throw new Error("快照缺核心表: " + missing.join(","));
}
fs.renameSync(TMP, DST);
console.log("    数据库快照核验通过: " + tables + " 张表, integrity_check=ok, 核心表齐全(admin_users/app_settings/roles)");
NODEEOF
  else
    # ---- 无 node:sqlite(<22.5)的兜底: 原样复制 .db + -wal + -shm(打开时会自动重放),
    #      尽力而为; 一致性快照请升级 Node ≥22.5 后重打包 ----
    cp -f "$DB_FILE" dist/prisma/tgbots-creator.db.snapshot
    for ext in -wal -shm; do
      if [ -f "$DB_FILE$ext" ]; then cp -f "$DB_FILE$ext" "dist/prisma/tgbots-creator.db.snapshot$ext"; fi
    done
    echo "    (当前 Node 无内置 node:sqlite(需 ≥22.5), 已按 .db+-wal+-shm 原样复制为快照, 建议升级 Node 后重打包以获得一致性快照)"
  fi
else
  echo "    未带 --db, 不打包数据库(纯代码包; 起服后沿用服务器已有库, 或自配 .env)"
fi

# ---- 生成 prestart.mjs(dist 启动前置, 两种包型统一):
#      1) --db 包内快照在首次 npm start 时一次性晋升为正式库。
#         根修 "database disk image is malformed": 直接把快照命名为正式库时,
#         服务器上一代部署遗留的 -wal/-shm 边车不在包内、不会被覆盖, SQLite
#         打开新主库会重放异源 WAL 把旧代页面写进新库 → malformed。晋升动作 =
#         「整库换代」这一时刻: 先移除旧代边车再改名快照, 且晋升只在快照文件
#         在场时发生(消费后即消失, 后续重启/崩溃自启不再触发)。
#      2) .env 缺失时自动从 .env.example 复制(开箱即跑)。
#      纯代码包无快照文件, 晋升段零动作直通。 ----
SNAPSHOT_REL="prisma/tgbots-creator.db.snapshot"
TARGET_REL="prisma/tgbots-creator.db"
cat > dist/prestart.mjs <<'PRESTART_EOF'
// prestart.mjs — dist 启动前置(npm start 首段): --db 快照一次性晋升 + .env 兜底。
// 由 deploy.sh 在打包时生成; 纯代码包同样携带(无快照文件时晋升段零动作直通)。
import fs from 'node:fs'
import path from 'node:path'
const ROOT = path.resolve()

// 目标路径解析真源 = dist/.env 的 DATABASE_URI(file: 相对路径按 dist/ 解析),
// 兼顾服务器自定义库名; 非 SQLite 或包外绝对路径绝不自动覆盖。
function resolveTarget() {
  let url = ''
  try {
    const envPath = path.join(ROOT, '.env')
    if (fs.existsSync(envPath)) {
      for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const m = line.match(/^\s*DATABASE_URI\s*=\s*(.+?)\s*$/)
        if (m) {
          url = m[1].replace(/^["']|["']$/g, '')
          break
        }
      }
    }
  } catch (e) {
    console.warn('[prestart] 读取 dist/.env 失败, 回落打包时库路径:', e && e.message)
  }
  if (url && !url.startsWith('file:')) return null // 非 SQLite: 不晋升
  const rel = url ? url.replace(/^file:/, '') : '__TARGET_REL__'
  if (path.isAbsolute(rel)) return null // 包外绝对路径: 绝不自动覆盖
  const p = path.resolve(ROOT, rel)
  if (!p.startsWith(ROOT + path.sep)) return null // 越界防护: 只允许 dist 内路径
  return p
}

// 1) .env 缺失时自动从 .env.example 复制(开箱即跑; 已有 .env 绝不覆盖)
const envFile = path.join(ROOT, '.env')
const envExample = path.join(ROOT, '.env.example')
if (!fs.existsSync(envFile) && fs.existsSync(envExample)) {
  fs.copyFileSync(envExample, envFile)
  console.log('[prestart] .env 缺失, 已从 .env.example 生成(可按需修改 PORT/DATABASE_URI)')
}

// 2) --db 快照一次性晋升
const SNAPSHOT = path.join(ROOT, '__SNAPSHOT_REL__')
if (!fs.existsSync(SNAPSHOT)) process.exit(0) // 无快照(纯代码包/已晋升): 零动作直通
const target = resolveTarget()
if (!target) {
  console.warn('[prestart] DATABASE_URI 非 SQLite 或指向包外, 快照未自动晋升(请手动处理):', SNAPSHOT)
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
try {
  fs.mkdirSync(path.dirname(target), { recursive: true })
} catch {}
// 顺序铁律: 1) 先移除旧代边车(重放异源 WAL 是 malformed 根因), 2) 旧主库改名保留现场,
// 3) 快照整体晋升。
for (const ext of ['-wal', '-shm']) {
  const p = target + ext
  if (fs.existsSync(p)) {
    fs.rmSync(p, { force: true })
    console.log('[prestart] 已移除旧代边车:', path.relative(ROOT, p))
  }
}
if (fs.existsSync(target)) {
  const dst = target + '.replaced-' + stamp
  fs.renameSync(target, dst)
  console.log('[prestart] 旧主库已保留:', path.relative(ROOT, target), '→', path.relative(ROOT, dst))
}
for (const ext of ['', '-wal', '-shm']) {
  const src = SNAPSHOT + ext
  if (fs.existsSync(src)) {
    fs.renameSync(src, target + ext)
    console.log('[prestart] 快照已晋升:', path.relative(ROOT, src), '→', path.relative(ROOT, target + ext))
  }
}
console.log('[prestart] --db 快照晋升完成:', path.relative(ROOT, target), '(一次性动作, 后续重启不再触发)')
PRESTART_EOF
node -e 'const fs = require("fs"); const p = "dist/prestart.mjs"; fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/__SNAPSHOT_REL__/g, process.argv[1]).replace(/__TARGET_REL__/g, process.argv[2]));' "$SNAPSHOT_REL" "$TARGET_REL"
if [ ! -f dist/prestart.mjs ]; then
  echo "!! prestart.mjs 生成失败" >&2
  exit 1
fi
echo "    已生成 dist/prestart.mjs(启动前置: --db 快照一次性晋升 + .env 兜底; 无快照直通)"

# ---- 体积分布报告(便于每次打包自查体积去向) ----
# ⚠ 管线末端禁用 head: head 取够行数即提前关管道 → 上游 SIGPIPE 在 pipefail 下
# 非零 → 脚本在打包步骤之前被中止。改用 sed -n '1,Np' + || true 双保险。
if command -v du >/dev/null 2>&1; then
  echo "    dist 体积分布(top8):"
  du -sh dist/* dist/.next 2>/dev/null | sort -rh | sed -n '1,8p' | sed 's/^/      /' || true
fi

# ---- zip 打包函数(带 python3 zipfile 回退) ----
zip_dir() {
  if command -v zip >/dev/null 2>&1; then
    zip -r -q "$1" "$2"
  elif command -v python3 >/dev/null 2>&1; then
    echo "    (未找到 zip 命令, 回落 python3 zipfile 打包)"
    python3 - "$1" "$2" <<'PYEOF'
import os, sys, zipfile
out, src = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, _dirs, files in os.walk(src):
        for f in files:
            p = os.path.join(root, f)
            z.write(p, os.path.relpath(p))
PYEOF
  else
    echo "!! 系统既无 zip 也无 python3, 无法打包(请安装: apt install zip / brew install zip)" >&2
    exit 1
  fi
}

if [ "$WITH_DB" = "1" ]; then
  echo "==> [5/6] 打包 dist/ → tgbots-creator-db-$(TZ=Asia/Shanghai date +%Y%m%d).zip ..."
  ZIP="download/tgbots-creator-db-$(TZ=Asia/Shanghai date +%Y%m%d).zip"
else
  echo "==> [5/6] 打包 dist/ → tgbots-creator-$(TZ=Asia/Shanghai date +%Y%m%d).zip ..."
  ZIP="download/tgbots-creator-$(TZ=Asia/Shanghai date +%Y%m%d).zip"
fi
mkdir -p download
# 包名日期固定按东八区(用户时区), 避免机器时区差异导致包名日期对不上
rm -f "$ZIP"
# 带 dist/ 目录一起打包 → 解压直接得到 dist/ 目录
zip_dir "$ZIP" dist

echo "==> [6/6] 完成!"
echo "    产物: $ZIP ($(du -h "$ZIP" | cut -f1))"
if [ "$WITH_DB" = "1" ]; then
  echo "    数据库已随包: dist/prisma/tgbots-creator.db.snapshot → 首次 npm start 由 prestart.mjs 一次性晋升为 prisma/tgbots-creator.db(一致性快照, 起服即带最新数据)"
else
  echo "    纯代码包(不含数据库): 起服后沿用服务器已有库, 或自配 dist/.env"
fi
echo "    部署(pm2 持久化):"
echo "      unzip $ZIP -d /目标路径"
echo "      cd /目标路径/dist"
echo "      pm2 start ecosystem.config.cjs   # pm2 启动 npm start 并守护"
echo "      pm2 save && pm2 startup          # 开机自启(一次性)"
echo "    (临时前台运行: npm start; 默认端口见 .env.example 的 PORT)"
echo "    (自定义端口/数据库: 编辑 dist/.env 的 PORT / DATABASE_URI)"
