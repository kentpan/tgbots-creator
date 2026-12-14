import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getStorage } from "@/database/bindings";
import { getCurrentAdmin, hasPermission } from "@/lib/auth";
import { buildAdMediaItem, buildAllianceIconItem } from "@/services/ad-campaigns";

/**
 * 广告域媒体上传（v4.0.2 / v4.0.3）：`POST /api/admin/ads/upload-media`
 * （multipart，字段 file；可选字段 kind，缺省 = media）：
 * - kind=media（默认）：广告媒体件 —— jpg/png/webp 图片（≤10MB）、mp4/mov/mkv
 *   视频（≤50MB，Bot API 上传上限）。文件字节存入 StorageDriver（本机 /
 *   Cloudflare R2，经 /api/media/<key> 公开访问）；发布时由广告机器人把字节经
 *   Bot API multipart（InputFile）直接上传 Telegram 服务器 —— 与在 APP 中发布
 *   图文/视频一致。
 * - kind=icon（v4.0.3 佣金联盟图标）：仅 jpg/png/webp 图片，≤2MB，存
 *   alliance-icons/；仅供管理端展示，不参与 Telegram 直传。
 */
const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/x-matroska": "mkv",
};

export async function POST(request: Request): Promise<NextResponse> {
  const admin = await getCurrentAdmin();
  if (!admin || !hasPermission(admin, "ads:manage")) {
    return NextResponse.json({ ok: false, error: "无权限" }, { status: 401 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch (error) {
    console.error("[ad-upload] 表单解析失败：", error);
    return NextResponse.json({ ok: false, error: "上传请求不合法" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: "缺少文件" }, { status: 400 });
  }
  const kind = String(form.get("kind") ?? "media").trim() || "media";
  if (kind !== "media" && kind !== "icon") {
    return NextResponse.json({ ok: false, error: "不支持的上传类型" }, { status: 400 });
  }
  const ext = EXT_BY_TYPE[file.type.toLowerCase().split(";")[0].trim()];
  if (!ext) {
    return NextResponse.json(
      { ok: false, error: "不支持的文件类型（仅 jpg/png/webp 图片与 mp4/mov/mkv 视频）" },
      { status: 400 },
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (kind === "icon") {
    // v4.0.3 佣金联盟图标：仅图片、≤2MB
    const built = buildAllianceIconItem({
      contentType: file.type,
      size: bytes.byteLength,
      key: "placeholder",
      name: file.name || `icon.${ext}`,
    });
    if (!built.item) {
      return NextResponse.json({ ok: false, error: built.error }, { status: 400 });
    }
    const key = `alliance-icons/${randomUUID()}.${ext}`;
    const storage = getStorage();
    try {
      await storage.put(key, bytes, file.type);
    } catch (error) {
      console.error("[ad-upload] 图标存储写入失败：", error);
      return NextResponse.json(
        { ok: false, error: `存储写入失败：${error instanceof Error ? error.message : String(error)}` },
        { status: 500 },
      );
    }
    return NextResponse.json({
      ok: true,
      icon: { key, name: built.item.name, size: built.item.size },
      url: `/api/media/${key}`,
    });
  }
  const built = buildAdMediaItem({
    contentType: file.type,
    size: bytes.byteLength,
    key: `placeholder`,
    name: file.name || `media.${ext}`,
  });
  if (!built.item) {
    return NextResponse.json({ ok: false, error: built.error }, { status: 400 });
  }
  const key = `ad-media/${randomUUID()}.${ext}`;
  const storage = getStorage();
  try {
    await storage.put(key, bytes, file.type);
  } catch (error) {
    console.error("[ad-upload] 存储写入失败：", error);
    return NextResponse.json(
      { ok: false, error: `存储写入失败：${error instanceof Error ? error.message : String(error)}` },
      { status: 500 },
    );
  }
  return NextResponse.json({
    ok: true,
    media: { type: built.item.type, key, name: built.item.name, size: built.item.size },
    url: `/api/media/${key}`,
  });
}
