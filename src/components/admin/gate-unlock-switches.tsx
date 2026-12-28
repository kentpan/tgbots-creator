"use client";

import { Switch } from "@/components/ui/switch";

export function GateUnlockSwitches({
  unlock,
  relock,
  onChange,
  ariaPrefix = "",
}: {
  unlock: boolean;
  relock: boolean;
  onChange: (next: { unlock: boolean; relock: boolean }) => void;
  ariaPrefix?: string;
}) {
  return (
    <>
      <div className="flex items-center justify-between rounded-md border bg-background px-3 py-2">
        <div className="min-w-0 pr-3">
          <p className="font-medium">🔒 首次对话解锁门禁</p>
          <p className="mt-0.5 leading-relaxed text-muted-foreground">
            开启：未解锁用户点击该按钮时先进入验证码验证流程，通过后自动执行本按钮功能
            （解锁一次永久有效，任意按钮通过验证后所有按钮不再需要验证）。
          </p>
        </div>
        <Switch
          checked={unlock}
          onCheckedChange={(checked) => onChange({ unlock: checked, relock: false })}
          aria-label={`${ariaPrefix}首次对话解锁门禁`}
        />
      </div>
      <div className="flex items-center justify-between rounded-md border bg-background px-3 py-2">
        <div className="min-w-0 pr-3">
          <p className="font-medium">🔁 申请成功后需再次解锁</p>
          <p className="mt-0.5 leading-relaxed text-muted-foreground">
            开启：本按钮申请成功后该用户的解锁记录将被停用（逻辑停用，历史记录完整保留、随时可查），
            下次申请必须重新过门禁（每次解锁只允许成功申请一次）。与「首次对话解锁门禁」互斥，
            不能同时开启；两个开关可以同时关闭（点击不验证，成功后也不重新停用）。
          </p>
        </div>
        <Switch
          checked={relock}
          onCheckedChange={(checked) => onChange({ unlock: false, relock: checked })}
          aria-label={`${ariaPrefix}申请成功后需再次解锁`}
        />
      </div>
    </>
  );
}
