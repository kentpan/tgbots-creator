"use client";

import { useEffect, useState } from "react";
import { inputClass, labelClass } from "@/components/admin/form-styles";

interface TgapiProxyConfig {
  enabled: boolean;
  proxyUrl: string;
  bearerKey: string;
}

const EMPTY: TgapiProxyConfig = {
  enabled: false,
  proxyUrl: "",
  bearerKey: "",
};

/**
 * TGAPI代理配置(可折叠面板) —— 将 my.telegram.org 申请四步调用转发至
 * telegram-api-toolkit py 面板(main_proxy.py) 的 /api/tg/* 接口。全局配置(app_settings),
 * 可嵌入申请弹窗/菜单配置/键盘弹窗配置等多处入口。
 * 鉴权: Authorization: Bearer <APIKEY>（APIKEY 在面板 TG 页创建）。
 */
export function TgapiProxyConfigSection({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [cfg, setCfg] = useState<TgapiProxyConfig>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/tgapi/proxy", { headers: { "Content-Type": "application/json" } })
      .then((r) => r.json())
      .then((d) => { if (d.ok && d.data?.config) setCfg({ ...EMPTY, ...d.data.config }); })
      .catch((e) => console.error("加载TGAPI代理配置失败:", e));
  }, []);

  async function save(): Promise<void> {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/tgapi/proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg),
      });
      const d = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        error?: string;
        data?: { config?: TgapiProxyConfig };
      } | null;
      if (d?.ok) {
        if (d.data?.config) setCfg({ ...EMPTY, ...d.data.config });
        setMsg(d.message ?? "已保存，服务器已重新读取配置");
      }
      else { setMsg(d?.error ?? `保存失败(HTTP ${res.status})`); }
    } catch (e) {
      setMsg("保存失败: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-md border border-slate-200 bg-slate-50">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-2 text-left font-medium text-slate-700"
      >
        <span>TGAPI代理 {cfg.enabled ? "(已启用)" : ""}</span>
        <span className="text-slate-400">{open ? "收起 ▲" : "展开 ▼"}</span>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-slate-200 px-3 py-3">
          <p className="text-muted-foreground">
            将 my.telegram.org 四步申请请求转发到 telegram-api-toolkit 面板（/api/tg/send-code、/api/tg/verify-code、/api/tg/get-app、/api/tg/create-app）。填写面板根地址（含端口，如 http://us-phl01.altare.global:25392）；普通 HTTP/SOCKS 代理 IP:端口不能直接使用。代理端会接触手机号、登录码和登录会话，只能配置自己控制且可信的服务。
          </p>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={cfg.enabled}
              onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })}
            />
            启用 TGAPI代理
          </label>
          <div className="space-y-1">
            <label className={labelClass}>代理地址(面板部署 URL)</label>
            <input
              className={inputClass}
              value={cfg.proxyUrl}
              onChange={(e) => setCfg({ ...cfg, proxyUrl: e.target.value })}
              placeholder="http://us-phl01.altare.global:25392"
              autoComplete="off"
            />
          </div>
          <div className="space-y-1">
            <label className={labelClass}>APIKEY(在面板 TG 页创建)</label>
            <input
              className={inputClass}
              value={cfg.bearerKey}
              onChange={(e) => setCfg({ ...cfg, bearerKey: e.target.value })}
              placeholder="面板 TG 页生成的 APIKEY"
              autoComplete="off"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="inline-flex h-9 items-center rounded-md bg-emerald-600 px-4 font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? "保存中…" : "保存代理配置"}
            </button>
            {msg ? <span className="text-muted-foreground">{msg}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
