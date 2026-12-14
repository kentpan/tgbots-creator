"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { formatBeijingDateTimeMinute } from "@/utils/datetime";

export interface AdLogItem {
  id: string;
  chatId: string;
  chatTitle: string | null;
  messageId: number | null;
  pinned: boolean;
  unpinnedAt: string | null;
  status: string;
  errorText: string | null;
  publishedAt: string;
}

export function AdLogsDialog({
  logs,
  trigger,
  triggerClassName,
}: {
  logs: AdLogItem[];
  trigger: React.ReactNode;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className={triggerClassName}>
          {trigger}
        </button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[88vh] flex-col p-0 sm:max-w-2xl">
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle>广告发布记录</DialogTitle>
          <DialogDescription>
            每次发布按目标会话记录结果；置顶失败会保留消息 ID，可稍后重试发布或取消置顶。
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {logs.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无发布记录。</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="whitespace-nowrap pb-2">时间</th>
                  <th className="pb-2">目标</th>
                  <th className="whitespace-nowrap pb-2">消息 ID</th>
                  <th className="whitespace-nowrap pb-2">置顶</th>
                  <th className="min-w-56 pb-2">结果</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id} className="border-t align-top">
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {formatBeijingDateTimeMinute(new Date(log.publishedAt))}
                    </td>
                    <td className="py-2 pr-3">
                      <div>{log.chatTitle || log.chatId}</div>
                      <div className="font-mono text-xs text-muted-foreground">{log.chatId}</div>
                    </td>
                    <td className="py-2 pr-3 font-mono text-xs">
                      {log.messageId ?? "-"}
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      {log.pinned
                        ? log.unpinnedAt
                          ? "已取消置顶"
                          : "已置顶"
                        : "-"}
                    </td>
                    <td className="py-2 text-xs">
                      {log.status === "success" ? (
                        <span className="text-green-700">成功</span>
                      ) : (
                        <span className="text-red-600">
                          失败{log.errorText ? `：${log.errorText}` : ""}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
