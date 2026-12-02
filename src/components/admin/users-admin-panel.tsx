"use client";

/**
 * UsersAdminPanel — إدارة عمليات التسجيل والمستخدمين (طلب المالك 2026-11-11):
 *
 *  - صلاحيات غير محدودة للمدير: تعديل بيانات جميع المستخدمين، والمدراء، والمساعدين.
 *  - تعديل: اسم المستخدم، الاسم الكامل، كلمة المرور، البريد الإلكتروني، رقم الهاتف، الدور.
 *  - إنشاء مستخدم جديد مباشرة (مؤكد وفعّال بلا OTP).
 *  - إيقاف/تنشيط/حذف + إحصاءات سريعة.
 *
 * الواجهة للجوال والحاسب: جدول على الشاشات الكبيرة وبطاقات على الصغيرة.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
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
import {
  Users,
  Search,
  Pencil,
  Trash2,
  UserPlus,
  ShieldCheck,
  ShieldOff,
  RefreshCw,
  Crown,
  UserCog,
  Loader2,
  CheckCircle2,
  XCircle,
} from "lucide-react";

interface AdminUser {
  id: string;
  name: string | null;
  username: string | null;
  email: string | null;
  phone: string | null;
  role: string;
  isOwner: boolean;
  isSuspended: boolean;
  isVerified: boolean;
  createdAt: string;
  subscription?: { plan: string; status: string; expiresAt: string } | null;
}

interface EditState {
  id: string;
  name: string;
  username: string;
  email: string;
  phone: string;
  password: string;
  role: string;
  isSuspended: boolean;
  isVerified: boolean;
}

const ROLE_LABELS: Record<string, string> = {
  admin: "مدير",
  assistant: "مساعد",
  user: "مستخدم",
};

export function UsersAdminPanel() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<EditState | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [newUser, setNewUser] = useState({ name: "", username: "", email: "", phone: "", password: "", role: "user" });

  const token = typeof window !== "undefined" ? localStorage.getItem("authToken") || "" : "";
  const authHeaders: Record<string, string> = { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/admin/users", { headers: authHeaders });
      const d = await r.json();
      if (r.ok) setUsers(d.users || []);
      else setMsg({ ok: false, text: d.error || "فشل تحميل المستخدمين" });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "خطأ اتصال" });
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        (u.name || "").toLowerCase().includes(q) ||
        (u.username || "").toLowerCase().includes(q) ||
        (u.email || "").toLowerCase().includes(q) ||
        (u.phone || "").includes(q) ||
        u.role.includes(q)
    );
  }, [users, search]);

  const stats = useMemo(
    () => ({
      total: users.length,
      admins: users.filter((u) => u.role === "admin").length,
      assistants: users.filter((u) => u.role === "assistant").length,
      suspended: users.filter((u) => u.isSuspended).length,
    }),
    [users]
  );

  const openEdit = (u: AdminUser) => {
    setEditing({
      id: u.id,
      name: u.name || "",
      username: u.username || "",
      email: u.email || "",
      phone: u.phone || "",
      password: "",
      role: u.role,
      isSuspended: u.isSuspended,
      isVerified: u.isVerified,
    });
    setMsg(null);
  };

  const saveEdit = async () => {
    if (!editing) return;
    setSaving(true);
    setMsg(null);
    try {
      const payload: Record<string, unknown> = {
        name: editing.name,
        username: editing.username,
        email: editing.email,
        phone: editing.phone,
        role: editing.role,
        isSuspended: editing.isSuspended,
        isVerified: editing.isVerified,
      };
      if (editing.password) payload.password = editing.password;
      const r = await fetch(`/api/admin/users/${editing.id}`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      const d = await r.json();
      if (r.ok) {
        setMsg({ ok: true, text: d.message || "تم التحديث" });
        setEditing(null);
        await load();
      } else {
        setMsg({ ok: false, text: d.error || "فشل التحديث" });
      }
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "خطأ اتصال" });
    } finally {
      setSaving(false);
    }
  };

  const createUser = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const r = await fetch("/api/admin/users", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(newUser),
      });
      const d = await r.json();
      if (r.ok) {
        setMsg({ ok: true, text: "تم إنشاء المستخدم بنجاح" });
        setCreating(false);
        setNewUser({ name: "", username: "", email: "", phone: "", password: "", role: "user" });
        await load();
      } else {
        setMsg({ ok: false, text: d.error || "فشل الإنشاء" });
      }
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "خطأ اتصال" });
    } finally {
      setSaving(false);
    }
  };

  const toggleSuspend = async (u: AdminUser) => {
    const r = await fetch(`/api/admin/users/${u.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ isSuspended: !u.isSuspended }),
    });
    const d = await r.json();
    if (r.ok) await load();
    else setMsg({ ok: false, text: d.error || "فشل" });
  };

  const deleteUser = async (u: AdminUser) => {
    if (!confirm(`حذف حساب ${u.name || u.email || u.phone} نهائيًا؟`)) return;
    const r = await fetch(`/api/admin/users/${u.id}`, { method: "DELETE", headers: authHeaders });
    const d = await r.json();
    if (r.ok) await load();
    else setMsg({ ok: false, text: d.error || "فشل الحذف" });
  };

  return (
    <div className="flex-1 flex flex-col gap-3 min-h-0">
      {/* ===== العنوان + الأدوات ===== */}
      <div className="studio-panel p-3 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 flex-1 min-w-[180px]">
          <UserCog className="w-5 h-5 text-cyan-400" />
          <h2 className="text-sm font-bold">إدارة عمليات التسجيل والمستخدمين</h2>
        </div>
        <div className="relative flex-1 min-w-[160px] max-w-xs">
          <Search className="absolute start-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث بالاسم/البريد/الهاتف…"
            className="h-8 ps-8 text-xs"
          />
        </div>
        <Button size="sm" variant="outline" className="h-8" onClick={load} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          تحديث
        </Button>
        <Button size="sm" className="h-8 bg-cyan-600 hover:bg-cyan-500 text-white" onClick={() => { setCreating(true); setMsg(null); }}>
          <UserPlus className="w-3.5 h-3.5" />
          إضافة مستخدم
        </Button>
      </div>

      {msg && (
        <div className={`text-xs px-3 py-2 rounded-md ${msg.ok ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"}`}>
          {msg.text}
        </div>
      )}

      {/* ===== إحصاءات سريعة ===== */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          { label: "إجمالي المستخدمين", value: stats.total, icon: Users, color: "text-cyan-400" },
          { label: "المدراء", value: stats.admins, icon: Crown, color: "text-amber-400" },
          { label: "المساعدون", value: stats.assistants, icon: ShieldCheck, color: "text-emerald-400" },
          { label: "الموقوفون", value: stats.suspended, icon: ShieldOff, color: "text-red-400" },
        ].map((s) => (
          <div key={s.label} className="studio-panel p-2.5 flex items-center gap-2">
            <s.icon className={`w-4 h-4 ${s.color}`} />
            <div>
              <div className="text-lg font-bold leading-none">{s.value}</div>
              <div className="text-[10px] text-muted-foreground">{s.label}</div>
            </div>
          </div>
        ))}
      </div>

      {/* ===== قائمة المستخدمين ===== */}
      <div className="studio-panel flex-1 min-h-0 overflow-auto">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-muted-foreground text-xs gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> جارٍ التحميل…
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-16 text-center text-xs text-muted-foreground">لا نتائج مطابقة</div>
        ) : (
          <div className="divide-y divide-border/50">
            {filtered.map((u) => (
              <div key={u.id} className="p-2.5 flex flex-wrap items-center gap-2 hover:bg-muted/30">
                <div className="flex-1 min-w-[200px]">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-bold">{u.name || "(بلا اسم)"}</span>
                    {u.username && <span className="text-[10px] font-mono text-cyan-400">@{u.username}</span>}
                    {u.isOwner && <Badge className="text-[9px] px-1.5 py-0 bg-amber-500/20 text-amber-400 border-amber-500/30">المالك</Badge>}
                    <Badge className={`text-[9px] px-1.5 py-0 ${u.role === "admin" ? "bg-cyan-500/15 text-cyan-400 border-cyan-500/30" : u.role === "assistant" ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" : "bg-muted text-muted-foreground"}`}>
                      {ROLE_LABELS[u.role] || u.role}
                    </Badge>
                    {u.isVerified ? (
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <XCircle className="w-3 h-3 text-amber-400" />
                    )}
                    {u.isSuspended && <Badge className="text-[9px] px-1.5 py-0 bg-red-500/20 text-red-400 border-red-500/30">موقوف</Badge>}
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5 font-mono">
                    {[u.email, u.phone].filter(Boolean).join(" · ") || "بلا بيانات اتصال"}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="outline" className="h-7 px-2 text-[10px]" onClick={() => openEdit(u)}>
                    <Pencil className="w-3 h-3" /> تعديل
                  </Button>
                  {!u.isOwner && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className={`h-7 px-2 text-[10px] ${u.isSuspended ? "text-emerald-400" : "text-amber-400"}`}
                        onClick={() => toggleSuspend(u)}
                      >
                        {u.isSuspended ? <ShieldCheck className="w-3 h-3" /> : <ShieldOff className="w-3 h-3" />}
                        {u.isSuspended ? "تنشيط" : "إيقاف"}
                      </Button>
                      <Button size="sm" variant="outline" className="h-7 px-2 text-[10px] text-red-400" onClick={() => deleteUser(u)}>
                        <Trash2 className="w-3 h-3" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ===== نافذة التعديل ===== */}
      <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-sm flex items-center gap-2">
              <Pencil className="w-4 h-4 text-cyan-400" /> تعديل بيانات المستخدم
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="grid gap-2.5 py-1">
              <div className="grid gap-1">
                <Label className="text-[11px]">الاسم الكامل</Label>
                <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className="h-8 text-xs" />
              </div>
              <div className="grid gap-1">
                <Label className="text-[11px]">اسم المستخدم (الدخول به)</Label>
                <Input value={editing.username} onChange={(e) => setEditing({ ...editing, username: e.target.value })} className="h-8 text-xs font-mono" dir="ltr" />
              </div>
              <div className="grid gap-1">
                <Label className="text-[11px]">البريد الإلكتروني</Label>
                <Input value={editing.email} onChange={(e) => setEditing({ ...editing, email: e.target.value })} className="h-8 text-xs" dir="ltr" />
              </div>
              <div className="grid gap-1">
                <Label className="text-[11px]">رقم الهاتف</Label>
                <Input value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} className="h-8 text-xs" dir="ltr" />
              </div>
              <div className="grid gap-1">
                <Label className="text-[11px]">كلمة مرور جديدة (اتركها فارغة للإبقاء على الحالية)</Label>
                <Input
                  type="password"
                  value={editing.password}
                  onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                  className="h-8 text-xs"
                  dir="ltr"
                  placeholder="••••••"
                />
              </div>
              <div className="grid gap-1">
                <Label className="text-[11px]">الدور</Label>
                <select
                  value={editing.role}
                  onChange={(e) => setEditing({ ...editing, role: e.target.value })}
                  className="h-8 text-xs rounded-md bg-background border border-input px-2"
                >
                  <option value="user">مستخدم</option>
                  <option value="assistant">مساعد</option>
                  <option value="admin">مدير</option>
                </select>
              </div>
              <div className="flex items-center gap-4 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editing.isVerified} onChange={(e) => setEditing({ ...editing, isVerified: e.target.checked })} />
                  مؤكد
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editing.isSuspended} onChange={(e) => setEditing({ ...editing, isSuspended: e.target.checked })} />
                  موقوف
                </label>
              </div>
              <Button onClick={saveEdit} disabled={saving} className="h-8 text-xs bg-cyan-600 hover:bg-cyan-500 text-white mt-1">
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                حفظ التعديلات
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ===== نافذة إنشاء مستخدم ===== */}
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-sm flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-cyan-400" /> إضافة مستخدم جديد
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-2.5 py-1">
            <div className="grid gap-1">
              <Label className="text-[11px]">الاسم الكامل</Label>
              <Input value={newUser.name} onChange={(e) => setNewUser({ ...newUser, name: e.target.value })} className="h-8 text-xs" />
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px]">اسم المستخدم (اختياري)</Label>
              <Input value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} className="h-8 text-xs font-mono" dir="ltr" />
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px]">البريد الإلكتروني</Label>
              <Input value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} className="h-8 text-xs" dir="ltr" />
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px]">رقم الهاتف</Label>
              <Input value={newUser.phone} onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })} className="h-8 text-xs" dir="ltr" />
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px]">كلمة المرور</Label>
              <Input type="password" value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} className="h-8 text-xs" dir="ltr" />
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px]">الدور</Label>
              <select
                value={newUser.role}
                onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}
                className="h-8 text-xs rounded-md bg-background border border-input px-2"
              >
                <option value="user">مستخدم</option>
                <option value="assistant">مساعد</option>
                <option value="admin">مدير</option>
              </select>
            </div>
            <p className="text-[10px] text-muted-foreground">الحساب يُنشأ مؤكدًا وفعّالًا مباشرة — دون رمز تأكيد.</p>
            <Button onClick={createUser} disabled={saving} className="h-8 text-xs bg-cyan-600 hover:bg-cyan-500 text-white mt-1">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
              إنشاء المستخدم
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default UsersAdminPanel;
