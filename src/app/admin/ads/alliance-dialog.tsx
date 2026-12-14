"use client";

import { useRef, useState } from "react";
import { Loader2, Pencil, Plus, Trash2, Upload } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { inputClass, labelClass, selectClass } from "@/components/admin/form-styles";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { SubmitButton } from "@/components/admin/submit-button";
import { allianceCommissionLabel } from "@/services/ad-campaigns";
import { saveAllianceAction, deleteAllianceAction } from "./actions";

/** 服务端传入的佣金联盟列表项（ad_alliances 行的安全视图） */
export interface AdAllianceItem {
  id: string;
  name: string;
  iconKey: string;
  description: string;
  commissionType: "rate" | "fixed";
  commissionValue: number;
  settlementInfo: string;
}

function allianceIconUrl(iconKey: string): string {
  return `/api/media/${iconKey}`;
}

/**
 * v4.0.3 佣金联盟管理弹窗（广告配置页「🤝 佣金联盟」按钮）：
 * 上半区 = 已配置联盟列表（编辑/删除）；下半区 = 新建/编辑表单
 * （名称 + 图标上传 + 介绍 + 佣金比例或固定佣金 + 结算方式/结算时长说明）。
 * 删除被广告引用的联盟会被服务端拒绝（提示先关闭广告的联盟开关）。
 */
export function AllianceManagerDialog({
  alliances,
  trigger,
  triggerClassName,
}: {
  alliances: AdAllianceItem[];
  trigger: React.ReactNode;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<AdAllianceItem | null>(null);
  const [iconKey, setIconKey] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [commissionType, setCommissionType] = useState<"rate" | "fixed">("rate");
  const inputRef = useRef<HTMLInputElement | null>(null);

  const startCreate = (): void => {
    setEditing(null);
    setIconKey("");
    setCommissionType("rate");
    setUploadError("");
  };

  const startEdit = (alliance: AdAllianceItem): void => {
    setEditing(alliance);
    setIconKey(alliance.iconKey);
    setCommissionType(alliance.commissionType);
    setUploadError("");
  };

  const uploadIcon = async (file: File): Promise<void> => {
    setUploadError("");
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("kind", "icon");
      const response = await fetch("/api/admin/ads/upload-media", {
        method: "POST",
        body: form,
      });
      const payload = (await response.json().catch(() => null)) as
        | { ok: boolean; icon?: { key: string }; error?: string }
        | null;
      if (!response.ok || !payload?.ok || !payload.icon) {
        setUploadError(payload?.error ?? `上传失败（${response.status}）`);
        return;
      }
      setIconKey(payload.icon.key);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) startCreate();
      }}
    >
      <DialogTrigger asChild>
        <button type="button" className={triggerClassName}>
          {trigger}
        </button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[88vh] flex-col overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 border-b px-6 py-4">
          <DialogTitle>🤝 佣金联盟配置</DialogTitle>
          <DialogDescription>
            配置联盟名称、图标、介绍、佣金（比例或固定金额）与结算方式/结算时长说明；
            在广告配置中开启「佣金联盟」开关后选择联盟，广告发布时将携带联盟标识。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
          {/* 已配置联盟列表 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">已配置联盟（{alliances.length}）</span>
              <button
                type="button"
                onClick={startCreate}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-primary/50 px-3 text-sm text-primary hover:bg-primary/10"
              >
                <Plus className="h-3.5 w-3.5" />
                新建联盟
              </button>
            </div>
            {alliances.length === 0 ? (
              <div className="flex items-center gap-2 rounded-md border border-dashed px-4 py-4 text-sm text-muted-foreground">
                还没有配置佣金联盟：使用下方表单创建第一个联盟。
              </div>
            ) : (
              <div className="space-y-2">
                {alliances.map((alliance) => (
                  <div
                    key={alliance.id}
                    className="flex items-start gap-3 rounded-lg border bg-card p-3"
                  >
                    {alliance.iconKey ? (
                      <img
                        src={allianceIconUrl(alliance.iconKey)}
                        alt={alliance.name}
                        className="h-10 w-10 shrink-0 rounded-full object-cover"
                      />
                    ) : (
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-lg">
                        🤝
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{alliance.name}</span>
                        <span className="inline-flex rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs text-violet-700">
                          {allianceCommissionLabel(alliance)}
                        </span>
                      </div>
                      {alliance.description ? (
                        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                          {alliance.description}
                        </p>
                      ) : null}
                      {alliance.settlementInfo ? (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          结算：{alliance.settlementInfo}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => startEdit(alliance)}
                        className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm hover:bg-accent"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        编辑
                      </button>
                      <ConfirmDialog
                        trigger={<Trash2 className="h-3.5 w-3.5" />}
                        triggerClassName="inline-flex h-8 items-center gap-1 rounded-md border border-red-200 px-3 text-sm font-medium text-red-600 hover:bg-red-50"
                        title={`删除佣金联盟 · ${alliance.name}`}
                        description="被广告引用（联盟开关开启）时删除会被拒绝。确定删除该联盟配置？"
                        action={deleteAllianceAction}
                        fields={{ id: alliance.id }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 新建/编辑表单 */}
          <form
            action={async (formData: FormData) => {
              await saveAllianceAction(formData);
            }}
            className="space-y-4 rounded-lg border bg-muted/20 p-4"
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">
                {editing ? `编辑联盟 · ${editing.name}` : "新建联盟"}
              </span>
              {editing ? (
                <button
                  type="button"
                  onClick={startCreate}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  切换为新建
                </button>
              ) : null}
            </div>
            <input type="hidden" name="id" value={editing?.id ?? ""} />
            <input type="hidden" name="icon_key" value={iconKey} />

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1">
                <span className={labelClass}>联盟名称</span>
                <input
                  name="name"
                  key={`name-${editing?.id ?? "new"}`}
                  defaultValue={editing?.name ?? ""}
                  maxLength={60}
                  required
                  className={inputClass}
                  placeholder="例如：星链推广联盟"
                />
              </label>
              <div className="space-y-1">
                <span className={labelClass}>联盟图标（jpg/png/webp，≤2MB）</span>
                <div className="flex items-center gap-3">
                  {iconKey ? (
                    <img
                      src={allianceIconUrl(iconKey)}
                      alt="联盟图标"
                      className="h-12 w-12 shrink-0 rounded-full border object-cover"
                    />
                  ) : (
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border bg-muted text-lg">
                      🤝
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => inputRef.current?.click()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md border border-primary/50 px-3 text-sm text-primary hover:bg-primary/10 disabled:opacity-50"
                  >
                    {uploading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Upload className="h-4 w-4" />
                    )}
                    上传图标
                  </button>
                  <input
                    ref={inputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void uploadIcon(file);
                    }}
                  />
                </div>
                {uploadError ? <p className="text-xs text-red-600">{uploadError}</p> : null}
              </div>
            </div>

            <label className="block space-y-1">
              <span className={labelClass}>联盟介绍（发布时随联盟头展示）</span>
              <textarea
                name="description"
                key={`desc-${editing?.id ?? "new"}`}
                defaultValue={editing?.description ?? ""}
                maxLength={500}
                className={`${inputClass} min-h-16 resize-y`}
                placeholder="联盟的业务介绍，例如：专注电商推广的官方联盟，提供素材与数据支持"
              />
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1">
                <span className={labelClass}>佣金类型</span>
                <select
                  name="commission_type"
                  value={commissionType}
                  onChange={(event) =>
                    setCommissionType(event.target.value === "fixed" ? "fixed" : "rate")
                  }
                  className={selectClass}
                >
                  <option value="rate">佣金比例（%）</option>
                  <option value="fixed">固定佣金（元）</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className={labelClass}>
                  {commissionType === "fixed" ? "固定佣金（元/次成交）" : "佣金比例（%）"}
                </span>
                <input
                  type="number"
                  name="commission_value"
                  key={`value-${editing?.id ?? "new"}`}
                  defaultValue={editing?.commissionValue ?? ""}
                  min={0}
                  max={commissionType === "fixed" ? 999999 : 100}
                  step="0.01"
                  required
                  className={inputClass}
                  placeholder={commissionType === "fixed" ? "例如：8.5" : "例如：15"}
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className={labelClass}>结算方式 / 结算时长说明</span>
              <textarea
                name="settlement_info"
                key={`settle-${editing?.id ?? "new"}`}
                defaultValue={editing?.settlementInfo ?? ""}
                maxLength={500}
                className={`${inputClass} min-h-16 resize-y`}
                placeholder="例如：每月 15 日统一结算上月佣金，支付宝/USDT 打款，最低起提 50 元"
              />
            </label>

            <div className="flex justify-end">
              <SubmitButton
                className="inline-flex h-10 items-center rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                pendingLabel="保存中…"
              >
                {editing ? "保存联盟修改" : "创建联盟"}
              </SubmitButton>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}
