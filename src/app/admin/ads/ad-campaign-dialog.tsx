"use client";

import { useRef, useState } from "react";
import { Loader2, Plus, Trash2, Upload } from "lucide-react";
import { FormDialog } from "@/components/admin/form-dialog";
import { inputClass, labelClass, selectClass } from "@/components/admin/form-styles";
import { Switch } from "@/components/ui/switch";
import { RichEditor } from "@/components/admin/rich-editor";
import { formatBeijingDateTimeMinute } from "@/utils/datetime";
import {
  AD_MEDIA_MAX_ITEMS,
  adButtonsToText,
  adMediaUrl,
  allianceCommissionLabel,
} from "@/services/ad-campaigns";
import type { AdButtonItem, AdMediaItem } from "@/database/operations";
import type { AdAllianceItem } from "./alliance-dialog";
import { saveAdAction } from "./actions";

export interface AdCampaignDialogData {
  id: string;
  title: string;
  contentType: string;
  contentHtml: string;
  media: AdMediaItem[];
  pin: boolean;
  /** v4.0.4 内嵌按钮（行列结构；空 = 无按钮） */
  buttons: AdButtonItem[][];
  scheduleMode: string;
  scheduledAtText: string;
  intervalMinutes: number | null;
  enabled: boolean;
  startAtText: string;
  endAtText: string;
  price: number | null;
  allianceEnabled: boolean;
  allianceId: string | null;
}

function toDateTimeInputValue(dateText: string): string {
  if (!dateText || dateText === "-") return "";
  return dateText.replace(" ", "T");
}

/** 媒体宫格预览 + 上传（v4.0.2）：最多 9 件图片/视频混合，发布时直传 Telegram 服务器 */
function MediaUploader({
  media,
  onChange,
  disabled,
}: {
  media: AdMediaItem[];
  onChange: (items: AdMediaItem[]) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  const uploadFiles = async (files: FileList): Promise<void> => {
    setError("");
    const remaining = AD_MEDIA_MAX_ITEMS - media.length;
    const picked = Array.from(files).slice(0, remaining);
    if (picked.length === 0) {
      setError(`最多上传 ${AD_MEDIA_MAX_ITEMS} 件媒体`);
      return;
    }
    setUploading(true);
    const uploaded: AdMediaItem[] = [];
    try {
      for (const file of picked) {
        const form = new FormData();
        form.append("file", file);
        const response = await fetch("/api/admin/ads/upload-media", { method: "POST", body: form });
        const payload = (await response.json().catch(() => null)) as
          | { ok: boolean; media?: { type: string; key: string; name: string; size: number }; error?: string }
          | null;
        if (!response.ok || !payload?.ok || !payload.media) {
          setError(`${file.name}：${payload?.error ?? `上传失败（${response.status}）`}`);
          break;
        }
        uploaded.push({
          type: payload.media.type === "video" ? "video" : "photo",
          key: payload.media.key,
          name: payload.media.name,
          size: payload.media.size,
        });
      }
      if (uploaded.length > 0) onChange([...media, ...uploaded]);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : String(uploadError));
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={disabled || uploading || media.length >= AD_MEDIA_MAX_ITEMS}
          onClick={() => inputRef.current?.click()}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-primary/50 px-3 text-sm text-primary hover:bg-primary/10 disabled:opacity-50"
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          上传图片/视频
        </button>
        <span className="text-xs text-muted-foreground">
          {media.length}/{AD_MEDIA_MAX_ITEMS} 件 · 1 件 = 单图文/单视频 + 说明文案；多件 = 宫格相册（图片+视频可混合）
        </span>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/x-matroska"
          multiple
          className="hidden"
          onChange={(event) => {
            const files = event.target.files;
            if (files && files.length > 0) void uploadFiles(files);
          }}
        />
      </div>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      {media.length > 0 ? (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {media.map((item, index) => (
            <div
              key={`${item.key}-${index}`}
              className="group relative aspect-square overflow-hidden rounded-lg border bg-muted"
            >
              {item.type === "photo" ? (
                <img
                  src={adMediaUrl(item.key)}
                  alt={item.name}
                  className="h-full w-full object-cover"
                />
              ) : (
                <video
                  src={adMediaUrl(item.key)}
                  muted
                  playsInline
                  controls
                  className="h-full w-full bg-black object-cover"
                />
              )}
              <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                {item.type === "photo" ? "图片" : "视频"}
              </span>
              {!disabled ? (
                <button
                  type="button"
                  aria-label={`删除 ${item.name}`}
                  onClick={() => onChange(media.filter((_, i) => i !== index))}
                  className="absolute right-1 top-1 hidden rounded bg-red-600 p-1 text-white group-hover:block"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-md border border-dashed px-4 py-6 text-sm text-muted-foreground">
          <Plus className="h-4 w-4" />
          还没有上传媒体：上传后发布为「媒体 + 说明文案」消息
        </div>
      )}
    </div>
  );
}

export function AdCampaignDialog({
  campaign,
  alliances,
  trigger,
  triggerClassName,
}: {
  campaign?: AdCampaignDialogData | null;
  /** v4.0.3 佣金联盟下拉（广告配置页服务端预加载） */
  alliances: AdAllianceItem[];
  trigger: React.ReactNode;
  triggerClassName?: string;
}) {
  const [contentType, setContentType] = useState(campaign?.contentType ?? "text");
  const [pin, setPin] = useState(campaign?.pin ?? false);
  const [scheduleMode, setScheduleMode] = useState(campaign?.scheduleMode ?? "manual");
  const [contentHtml, setContentHtml] = useState(campaign?.contentHtml ?? "");
  const [media, setMedia] = useState<AdMediaItem[]>(campaign?.media ?? []);
  const [allianceEnabled, setAllianceEnabled] = useState(campaign?.allianceEnabled ?? false);
  const [allianceId, setAllianceId] = useState(campaign?.allianceId ?? "");

  return (
    <FormDialog
      trigger={trigger}
      triggerClassName={triggerClassName}
      title={campaign ? `编辑广告配置 · ${campaign.title}` : "新建广告配置"}
      description="广告配置只管理广告本身：名称、内容（富文本 / 媒体+说明文案）、置顶开关、发布时段与价格、佣金联盟与发布时间。发布账号由「机器人管理 → 功能配置 → 广告配置」关联（每个广告机器人可选多条广告、可排序），广告机器人把所选广告发布到其登记的全部群组/频道。"
      action={saveAdAction}
      submitLabel="保存配置"
      contentClassName="sm:max-w-5xl"
    >
      <input type="hidden" name="id" value={campaign?.id ?? ""} />
      <input type="hidden" name="content_html" value={contentHtml} />
      <input type="hidden" name="media_json" value={JSON.stringify(media)} />
      <input type="hidden" name="pin" value={pin ? "1" : "0"} />
      <input type="hidden" name="alliance_enabled" value={allianceEnabled ? "1" : "0"} />

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1">
          <span className={labelClass}>广告名称</span>
          <input
            name="title"
            defaultValue={campaign?.title ?? ""}
            maxLength={120}
            required
            className={inputClass}
            placeholder="例如：本周社群活动广告"
          />
        </label>
        <div className="space-y-1">
          <span className={labelClass}>内容类型</span>
          <select
            name="content_type"
            value={contentType}
            onChange={(event) => setContentType(event.target.value)}
            className={selectClass}
          >
            <option value="text">纯文字</option>
            <option value="media">媒体+说明文案</option>
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-6">
        <label className="flex items-center gap-2">
          <Switch checked={pin} onCheckedChange={setPin} aria-label="置顶广告" />
          <span className="text-sm">置顶广告（开启 = 发布后置顶消息，关闭 = 普通消息）</span>
        </label>
        <label className="flex items-center gap-2">
          <Switch checked={allianceEnabled} onCheckedChange={setAllianceEnabled} aria-label="佣金联盟" />
          <span className="text-sm">佣金联盟（未开启 = 普通广告；开启后选择联盟，发布时携带联盟标识）</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            name="enabled"
            value="1"
            defaultChecked={campaign ? campaign.enabled : true}
          />
          <span className="text-sm">启用（停用后定时任务不再触发，仍可手动发布）</span>
        </label>
      </div>

      {allianceEnabled ? (
        <div className="space-y-2 rounded-md border border-violet-200 bg-violet-50/40 p-3">
          <label className="block space-y-1">
            <span className="text-sm font-medium">选择已配置的联盟</span>
            <select
              name="alliance_id"
              value={allianceId}
              onChange={(event) => setAllianceId(event.target.value)}
              required
              className={selectClass}
            >
              <option value="">请选择联盟…</option>
              {alliances.map((alliance) => (
                <option key={alliance.id} value={alliance.id}>
                  {alliance.name}（{allianceCommissionLabel(alliance)}）
                </option>
              ))}
            </select>
          </label>
          {alliances.length === 0 ? (
            <p className="text-xs text-amber-600">
              还没有已配置的联盟：请先点击页面右上角「🤝 佣金联盟」创建。
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              开启后发布消息头部将展示「🤝 联盟名称 + 联盟介绍」，广告列表与仿真预览同步显示联盟标识。
            </p>
          )}
        </div>
      ) : null}

      {contentType === "media" ? (
        <div className="space-y-2">
          <span className={labelClass}>媒体（最多 {AD_MEDIA_MAX_ITEMS} 件，图片/视频混合）</span>
          <MediaUploader media={media} onChange={setMedia} />
        </div>
      ) : null}

      <div className="space-y-1">
        <span className={labelClass}>
          {contentType === "text" ? "广告内容（富文本）" : "说明文案（媒体消息的 caption，富文本）"}
        </span>
        <RichEditor
          value={contentHtml}
          onChange={(html) => setContentHtml(html)}
          placeholder={contentType === "text" ? "输入广告正文…" : "输入媒体说明文案…"}
          height={contentType === "text" ? 300 : 200}
        />
        <p className="text-xs text-muted-foreground">
          发布到 Telegram 时富文本按 Telegram 消息格式渲染（加粗/斜体/下划线/删除线/链接/代码/引用/列表），
          {contentType === "text" ? "纯文字消息上限 4096 字。" : "说明文案上限 1024 字。"}
        </p>
      </div>

      <div className="space-y-1">
        <label className="block space-y-1">
          <span className={labelClass}>内嵌按钮（可选，Telegram 消息底部蓝色按钮行）</span>
          <textarea
            name="buttons_text"
            rows={3}
            defaultValue={adButtonsToText(campaign?.buttons ?? [])}
            className={`${inputClass} font-mono text-xs`}
            placeholder={"VIEW BOT | https://t.me/yourbot\n加入游戏 | https://example.com/game ;; 为Ta助力 | https://example.com/vote"}
          />
        </label>
        <p className="text-xs text-muted-foreground">
          每行一个按钮行；行内多个按钮用 ` ;; ` 分隔；每个按钮写作「按钮文字 | 链接」
          （@username 自动转 t.me 链接）。最多 8 行、每行 4 个；纯文字与单件媒体消息携带按钮，
          相册消息（2-9 件媒体）由 Telegram 限制不支持；置顶消息的首按钮会显示在群/频道顶部的置顶栏。
          按钮点击计入点击统计（需配置 api.base_url）。
        </p>
      </div>

      <div className="space-y-3 rounded-md border p-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className={`${labelClass} shrink-0`}>发布时间</span>
          <select
            name="schedule_mode"
            value={scheduleMode}
            onChange={(event) => setScheduleMode(event.target.value)}
            className={`${selectClass} max-w-64`}
          >
            <option value="manual">手动发布</option>
            <option value="once">定时单次</option>
            <option value="interval">定时重复</option>
          </select>
        </div>
        {scheduleMode !== "manual" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className={labelClass}>首次发布时间（北京时间）</span>
              <input
                type="datetime-local"
                name="scheduled_at"
                defaultValue={toDateTimeInputValue(campaign?.scheduledAtText ?? "")}
                required
                className={inputClass}
              />
            </label>
            {scheduleMode === "interval" ? (
              <label className="space-y-1">
                <span className={labelClass}>重复间隔（分钟）</span>
                <input
                  type="number"
                  name="interval_minutes"
                  min={1}
                  max={43200}
                  defaultValue={campaign?.intervalMinutes ?? 60}
                  required
                  className={inputClass}
                />
              </label>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            手动发布：保存后在列表点击「立即发布」；定时调度器不会自动触发。
          </p>
        )}
      </div>

      <div className="space-y-3 rounded-md border p-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className={`${labelClass} shrink-0`}>发布时长（可选）</span>
          <span className="text-xs text-muted-foreground">
            开始 - 结束时间内才允许发布（定时与手动同规则），留空 = 不限
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1">
            <span className={labelClass}>开始时间（北京时间）</span>
            <input
              type="datetime-local"
              name="start_at"
              defaultValue={toDateTimeInputValue(campaign?.startAtText ?? "")}
              className={inputClass}
            />
          </label>
          <label className="space-y-1">
            <span className={labelClass}>结束时间（北京时间）</span>
            <input
              type="datetime-local"
              name="end_at"
              defaultValue={toDateTimeInputValue(campaign?.endAtText ?? "")}
              className={inputClass}
            />
          </label>
          <label className="space-y-1">
            <span className={labelClass}>发布价格（元，可选）</span>
            <input
              type="number"
              name="price"
              min={0}
              max={999999}
              step="0.01"
              defaultValue={campaign?.price ?? ""}
              className={inputClass}
              placeholder="例如：88.00"
            />
          </label>
        </div>
      </div>
    </FormDialog>
  );
}
