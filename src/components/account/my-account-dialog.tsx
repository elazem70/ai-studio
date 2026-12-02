"use client";

/**
 * MyAccountDialog — «حسابي» تعديل البيانات الشخصية (طلب المالك 2026-11-11):
 *
 *  - متاح لكل مستخدم مسجّل الدخول: مالك / مدير / مساعد / مستخدم عادي.
 *  - تعديل: الاسم الكامل، اسم المستخدم، البريد الإلكتروني، رقم الهاتف.
 *  - تغيير كلمة المرور يتطلب إدخال كلمة المرور الحالية الصحيحة.
 *  - تعديل حسابات الآخرين متاح للمدير من تبويب «إدارة المستخدمين».
 */

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { UserCog, Loader2, CheckCircle2, KeyRound, Eye, EyeOff } from "lucide-react";

interface MeInfo {
  id: string;
  name: string | null;
  username: string | null;
  email: string | null;
  phone: string | null;
  role: string;
  isOwner: boolean;
  isVerified: boolean;
  createdAt?: string;
}

export function MyAccountDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (user: { name: string | null; username: string | null }) => void;
}) {
  const [me, setMe] = useState<MeInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState({ name: "", username: "", email: "", phone: "" });
  const [pwd, setPwd] = useState({ current: "", next: "", confirm: "" });
  const [showPwd, setShowPwd] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setMsg(null);
    try {
      const token = localStorage.getItem("authToken") || "";
      const r = await fetch("/api/auth/me", {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      const d = await r.json();
      if (r.ok) {
        setMe(d);
        setForm({
          name: d.name || "",
          username: d.username || "",
          email: d.email || "",
          phone: d.phone || "",
        });
        setPwd({ current: "", next: "", confirm: "" });
      } else {
        setMsg({ ok: false, text: d.error || "فشل تحميل البيانات" });
      }
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "خطأ اتصال" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const payload: Record<string, unknown> = { ...form };
      if (pwd.next || pwd.confirm) {
        if (pwd.next !== pwd.confirm) {
          setMsg({ ok: false, text: "كلمة المرور الجديدة وتأكيدها غير متطابقين" });
          setSaving(false);
          return;
        }
        payload.password = pwd.next;
        payload.currentPassword = pwd.current;
      }
      const token = localStorage.getItem("authToken") || "";
      const r = await fetch("/api/auth/me", {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(payload),
      });
      const d = await r.json();
      if (r.ok) {
        setMsg({ ok: true, text: d.message || "تم الحفظ" });
        setPwd({ current: "", next: "", confirm: "" });
        if (d.user?.name || d.user?.username) {
          localStorage.setItem("userName", d.user.name || d.user.username || "");
          onSaved?.({ name: d.user.name, username: d.user.username });
        }
      } else {
        setMsg({ ok: false, text: d.error || "فشل الحفظ" });
      }
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "خطأ اتصال" });
    } finally {
      setSaving(false);
    }
  };

  const roleLabel = me
    ? me.isOwner
      ? "مالك"
      : me.role === "admin"
        ? "مدير"
        : me.role === "assistant"
          ? "مساعد"
          : "مستخدم"
    : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-sm flex items-center gap-2">
            <UserCog className="w-4 h-4 text-cyan-400" /> حسابي — تعديل بياناتي الشخصية
            {me && (
              <Badge className="text-[9px] px-1.5 py-0 bg-cyan-500/15 text-cyan-400 border-cyan-500/30">
                {roleLabel}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-10 text-muted-foreground text-xs gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> جارٍ التحميل…
          </div>
        ) : (
          <div className="grid gap-2.5 py-1">
            {msg && (
              <div
                className={`text-xs px-3 py-2 rounded-md ${
                  msg.ok ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
                }`}
              >
                {msg.text}
              </div>
            )}

            <div className="grid gap-1">
              <Label className="text-[11px]">الاسم الكامل</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="h-8 text-xs"
                placeholder="الاسم كما يظهر للنظام"
              />
            </div>

            <div className="grid gap-1">
              <Label className="text-[11px]">اسم المستخدم (الدخول به)</Label>
              <Input
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                className="h-8 text-xs font-mono"
                dir="ltr"
                placeholder="username"
              />
              <p className="text-[10px] text-muted-foreground">3-30 حرفًا إنجليزيًا/رقمًا — تُسمح بالنقطة والشرطة السفلية.</p>
            </div>

            <div className="grid gap-1">
              <Label className="text-[11px]">البريد الإلكتروني</Label>
              <Input
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="h-8 text-xs"
                dir="ltr"
                placeholder="name@mail.com"
              />
            </div>

            <div className="grid gap-1">
              <Label className="text-[11px]">رقم الهاتف</Label>
              <Input
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="h-8 text-xs"
                dir="ltr"
                placeholder="+9665xxxxxxxx"
              />
            </div>

            <div className="border-t border-border/50 pt-2 mt-1">
              <div className="flex items-center gap-1.5 mb-1.5">
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                <span className="text-[11px] font-bold">تغيير كلمة المرور (اختياري)</span>
              </div>

              <div className="grid gap-2">
                <div className="grid gap-1">
                  <Label className="text-[11px]">كلمة المرور الحالية (مطلوبة عند التغيير)</Label>
                  <Input
                    type={showPwd ? "text" : "password"}
                    value={pwd.current}
                    onChange={(e) => setPwd({ ...pwd, current: e.target.value })}
                    className="h-8 text-xs"
                    dir="ltr"
                    autoComplete="current-password"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="grid gap-1">
                    <Label className="text-[11px]">الجديدة</Label>
                    <Input
                      type={showPwd ? "text" : "password"}
                      value={pwd.next}
                      onChange={(e) => setPwd({ ...pwd, next: e.target.value })}
                      className="h-8 text-xs"
                      dir="ltr"
                      autoComplete="new-password"
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label className="text-[11px]">تأكيد الجديدة</Label>
                    <Input
                      type={showPwd ? "text" : "password"}
                      value={pwd.confirm}
                      onChange={(e) => setPwd({ ...pwd, confirm: e.target.value })}
                      className="h-8 text-xs"
                      dir="ltr"
                      autoComplete="new-password"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPwd((v) => !v)}
                  className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground w-fit"
                >
                  {showPwd ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  {showPwd ? "إخفاء كلمات المرور" : "إظهار كلمات المرور"}
                </button>
              </div>
            </div>

            <Button
              onClick={save}
              disabled={saving}
              className="h-8 text-xs bg-cyan-600 hover:bg-cyan-500 text-white mt-1"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              حفظ البيانات
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default MyAccountDialog;
