/**
 * /api/chat/history — حفظ تاريخ محادثة الوكيل الذكي على الخادم.
 *
 * السبب (إصلاح 2026-11-16): رسائل «نزع غطاء الرأس» وغيرها كانت تختفي لأنها
 * محفوظة في ذاكرة الصفحة فقط — أي تحديث للصفحة أو تغيّر عنوان المعاينة أو
 * إعادة تشغيل الخدمة يمحوها. الآن تُحفظ في قاعدة البيانات وتُستعاد تلقائيًا.
 *
 * GET  ?surface=composer|agent&limit=40  → { messages: [{ id, role, text, detail?, at }] }
 * POST { surface, role, text, detail? }   → { ok: true, id }
 * DELETE ?surface=composer|agent          → { ok: true } (محادثة جديدة)
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SURFACES = new Set(["composer", "agent"]);
const ROLES = new Set(["user", "agent", "assistant"]);
const MAX_TEXT = 4000;
const KEEP_PER_SURFACE = 200;

export async function GET(req: NextRequest) {
  try {
    const surface = req.nextUrl.searchParams.get("surface") || "composer";
    if (!SURFACES.has(surface)) return NextResponse.json({ error: "سطح غير معروف" }, { status: 400 });
    const limit = Math.min(Math.max(Number(req.nextUrl.searchParams.get("limit")) || 40, 1), 100);
    const rows = await db.chatMessage.findMany({
      where: { surface },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    const messages = rows.reverse().map((r) => ({
      id: r.id, role: r.role, text: r.text, detail: r.detail || undefined, at: r.createdAt.getTime(),
    }));
    return NextResponse.json({ ok: true, messages });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { surface, role, text, detail } = (await req.json().catch(() => ({}))) as {
      surface?: string; role?: string; text?: string; detail?: string;
    };
    if (!surface || !SURFACES.has(surface)) return NextResponse.json({ ok: false, error: "سطح غير معروف" }, { status: 400 });
    if (!role || !ROLES.has(role)) return NextResponse.json({ ok: false, error: "دور غير معروف" }, { status: 400 });
    const clean = (text || "").slice(0, MAX_TEXT).trim();
    if (!clean) return NextResponse.json({ ok: false, error: "النص مطلوب" }, { status: 400 });
    const row = await db.chatMessage.create({
      data: { surface, role, text: clean, detail: detail ? String(detail).slice(0, MAX_TEXT) : null },
    });
    // تقليم قديم: أبقِ آخر KEEP_PER_SURFACE رسالة لكل سطح
    const over = await db.chatMessage.count({ where: { surface } });
    if (over > KEEP_PER_SURFACE) {
      const old = await db.chatMessage.findMany({
        where: { surface }, orderBy: { createdAt: "asc" }, take: over - KEEP_PER_SURFACE,
        select: { id: true },
      });
      await db.chatMessage.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
    }
    return NextResponse.json({ ok: true, id: row.id });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const surface = req.nextUrl.searchParams.get("surface") || "composer";
    if (!SURFACES.has(surface)) return NextResponse.json({ ok: false, error: "سطح غير معروف" }, { status: 400 });
    await db.chatMessage.deleteMany({ where: { surface } });
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}
