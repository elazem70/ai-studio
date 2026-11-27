"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Download, Copy, Check, Loader2, FileArchive, Terminal, RefreshCw, Package } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";

interface CompleteDownloadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface Manifest {
  ok?: boolean;
  ready: boolean;
  building: boolean;
  builtAt?: string;
  fullSizeMB?: number;
  partCount?: number;
  parts?: { name: string; sizeMB: number }[];
  error?: string;
}

interface PcParts {
  pkg: string | null;
  count: number;
  totalMB: number;
  parts: { name: string; sizeMB: number }[];
}

/**
 * "نسخة كمبيوتر كاملة" — full archive (code + keys + db + data + models).
 * Build starts server-side on first open; parts are streamed through
 * /api/system/download-part/<name> (FIX 2026-11-08: plain /<name> links
 * 404 forever in the standalone server, which scans public/ once at boot).
 *
 * FIX 2026-11-08 (زر النسخة الكاملة لا ينتج شيئاً):
 *   1. every failure now SHOWS its reason (ok:false / error fields alike)
 *   2. polling auto-retries even when the server reports neither
 *      building nor ready (stale state) — max 10 minutes
 *   3. manual refresh button + direct one-file PC package link fallback
 */
/** no-op subscription — reads client-only values via useSyncExternalStore */
const subscribeNever = () => () => {};

export function CompleteDownloadDialog({ open, onOpenChange }: CompleteDownloadDialogProps) {
  const { toast } = useToast();
  // "" during SSR/hydration, real origin on the client — no effect/setState needed
  const origin = useSyncExternalStore(subscribeNever, () => window.location.origin, () => "");
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [pc, setPc] = useState<PcParts | null>(null);
  const [copied, setCopied] = useState<string>("");
  const [polling, setPolling] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptsRef = useRef(0);
  const aliveRef = useRef(false);
  // the poll callback re-schedules itself; the indirection keeps the
  // self-reference out of the initializer (react-hooks/immutability)
  const pollRef = useRef<() => void>(() => {});

  const poll = useCallback(() => {
    if (!aliveRef.current) return;
    setPolling(true);
    fetch("/api/system/full-archive", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: Manifest) => {
        if (!aliveRef.current) return;
        setPolling(false);
        setManifest(d);
        const stuck = !d.ready && !d.building && !d.error; // stale server state
        if (d.building || stuck) {
          attemptsRef.current += 1;
          if (attemptsRef.current <= 150) { // ~10 minutes max
            timerRef.current = setTimeout(() => pollRef.current(), stuck ? 8000 : 4000);
          }
        }
      })
      .catch(() => {
        if (!aliveRef.current) return;
        setPolling(false);
        attemptsRef.current += 1;
        if (attemptsRef.current <= 60) {
          timerRef.current = setTimeout(() => pollRef.current(), 6000);
        } else {
          setManifest({ ready: false, building: false, error: "الخادم لا يستجيب — حدّث الصفحة (F5) وأعد المحاولة" });
        }
      });
  }, []);

  // keep the self-scheduling indirection fresh (assigning refs during
  // render is forbidden — react-hooks/refs)
  useEffect(() => { pollRef.current = poll; }, [poll]);

  // قائمة أجزاء حزمة الكمبيوتر المقسّمة — تحميل يصمد أمام انقطاع الاتصال
  const fetchPc = useCallback(() => {
    fetch("/api/system/pc-parts", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: PcParts & { ok?: boolean }) => {
        if (aliveRef.current && d?.count > 0) setPc(d);
        else if (aliveRef.current) setPc(null);
      })
      .catch(() => { /* الأجزاء اختيارية — الصمت مقصود */ });
  }, []);

  useEffect(() => {
    if (open) {
      aliveRef.current = true;
      attemptsRef.current = 0;
      // async — poll() calls setPolling synchronously (react-hooks/set-state-in-effect)
      queueMicrotask(() => pollRef.current());
      queueMicrotask(() => fetchPc());
    }
    return () => {
      aliveRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [open, poll, fetchPc]);

  const copy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopied(id);
    setTimeout(() => setCopied(""), 2000);
    toast({ title: "تم النسخ" });
  };

  const building = manifest?.building && !manifest?.ready;
  const parts = manifest?.parts || [];
  const partUrl = (name: string) => `${origin}/api/system/download-part/${name}`;
  const pcList = pc && pc.count > 0 ? pc : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileArchive className="h-5 w-5 text-fuchsia-500" />
            تحميل النسخة الكاملة
          </DialogTitle>
          <DialogDescription>
            كل الملفات: الكود + المفاتيح + قاعدة البيانات + النماذج (~{manifest?.fullSizeMB || 900}MB)
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {pcList && (
            <div className="p-3 rounded-md bg-emerald-500/10 ring-1 ring-emerald-500/30">
              <p className="text-xs font-semibold text-emerald-400">
                حزمة الكمبيوتر مقسّمة — {pcList.count} أجزاء ({pcList.totalMB}MB) يصمد التحميل أمام الانقطاع
              </p>
              <p className="text-[10px] text-muted-foreground mt-1">
                حمّل الأجزاء واحدًا تلو الآخر (إن انقطع جزء أعد تحميله فقط) في مجلد واحد ثم شغّل سكريبت الدمج.
              </p>
              <div className="space-y-1 mt-2 max-h-36 overflow-y-auto">
                {pcList.parts.map((p) => (
                  <div key={p.name} className="flex items-center gap-2 p-1.5 rounded-md bg-muted/40 ring-1 ring-emerald-500/20">
                    <p className="text-[10px] font-mono truncate flex-1 min-w-0">{p.name}</p>
                    <span className="text-[9px] text-muted-foreground shrink-0">{p.sizeMB}MB</span>
                    <a
                      href={partUrl(p.name)}
                      download
                      className="shrink-0 h-7 px-2 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 ring-1 ring-emerald-500/40 flex items-center gap-1 text-[10px] text-emerald-300"
                    >
                      <Download className="h-3 w-3" /> تحميل
                    </a>
                  </div>
                ))}
              </div>
              <div className="flex gap-2 mt-2">
                <a href={partUrl("combine-pc.bat")} download className="flex-1 px-2 py-1.5 rounded-md bg-blue-500/20 hover:bg-blue-500/30 ring-1 ring-blue-500/40 text-[10px] font-mono text-blue-300 text-center">
                  combine-pc.bat (ويندوز)
                </a>
                <a href={partUrl("combine-pc.sh")} download className="flex-1 px-2 py-1.5 rounded-md bg-blue-500/20 hover:bg-blue-500/30 ring-1 ring-blue-500/40 text-[10px] font-mono text-blue-300 text-center">
                  combine-pc.sh (لينكس/ماك)
                </a>
              </div>
            </div>
          )}

          {building && (
            <div className="p-4 rounded-md bg-muted/40 ring-1 ring-fuchsia-500/30 text-center">
              <Loader2 className="h-6 w-6 animate-spin mx-auto text-fuchsia-500" />
              <p className="text-xs font-medium mt-2">جاري بناء النسخة الكاملة وتقسيمها...</p>
              <p className="text-[10px] text-muted-foreground mt-1">قد يستغرق 2-5 دقائق — أبقِ النافذة مفتوحة</p>
            </div>
          )}

          {manifest?.error && (
            <div className="p-3 rounded-md bg-red-500/10 ring-1 ring-red-500/30">
              <p className="text-[11px] text-red-400">فشل البناء: {manifest.error}</p>
              <button onClick={() => { attemptsRef.current = 0; setManifest({ ready: false, building: true }); poll(); }} className="text-[10px] text-red-300 underline mt-1">إعادة المحاولة</button>
            </div>
          )}

          {!building && !manifest?.error && !manifest?.ready && (
            <div className="p-4 rounded-md bg-muted/40 ring-1 ring-border text-center">
              <p className="text-xs text-muted-foreground">بانتظار حالة البناء من الخادم…</p>
              <button onClick={() => { attemptsRef.current = 0; poll(); }} className="mt-2 inline-flex items-center gap-1 text-[11px] text-fuchsia-300 underline">
                <RefreshCw className="h-3 w-3" /> تحديث الآن
              </button>
            </div>
          )}

          {manifest?.ready && parts.length > 0 && (
            <>
              <div className="p-3 rounded-md bg-gradient-to-br from-violet-500/15 to-fuchsia-500/15 ring-2 ring-violet-500/40">
                <p className="text-xs font-semibold mb-2">
                  الأجزاء الجاهزة ({parts.length} أجزاء · {manifest.fullSizeMB}MB إجمالاً)
                </p>
                <div className="space-y-1.5 max-h-52 overflow-y-auto">
                  {parts.map((p) => (
                    <div key={p.name} className="flex items-center gap-2 p-2 rounded-md bg-muted/40 ring-1 ring-fuchsia-500/20">
                      <div className="flex-1 min-w-0">
                        <p className="text-[11px] font-mono truncate">{p.name}</p>
                        <p className="text-[9px] text-muted-foreground">{p.sizeMB}MB</p>
                      </div>
                      <a
                        href={partUrl(p.name)}
                        download
                        className="shrink-0 h-8 px-2 rounded-md bg-fuchsia-500/20 hover:bg-fuchsia-500/30 ring-1 ring-fuchsia-500/40 flex items-center gap-1 text-[10px] text-fuchsia-300"
                      >
                        <Download className="h-3 w-3" /> تحميل
                      </a>
                    </div>
                  ))}
                </div>
              </div>

              {/* Combine scripts — streamed through the API route too */}
              <div className="flex gap-2">
                <a href={partUrl("combine-parts.bat")} download className="flex-1 px-2 py-1.5 rounded-md bg-blue-500/20 hover:bg-blue-500/30 ring-1 ring-blue-500/40 text-[10px] font-mono text-blue-300 text-center">
                  combine-parts.bat (ويندوز)
                </a>
                <a href={partUrl("combine-parts.sh")} download className="flex-1 px-2 py-1.5 rounded-md bg-blue-500/20 hover:bg-blue-500/30 ring-1 ring-blue-500/40 text-[10px] font-mono text-blue-300 text-center">
                  combine-parts.sh (لينكس/ماك)
                </a>
              </div>

              {/* One-file alternative: the versioned PC package (models included) */}
              <a
                href={`${origin}/api/system/download-pc`}
                download
                className="flex items-center justify-center gap-2 w-full py-2.5 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold"
              >
                <Package className="h-4 w-4" />
                أو حمّل الحزمة الموحدة بضغطة واحدة (يُسمّى الملف تلقائيًا AI-Studio-v&lt;الإصدار&gt;.tar.gz — تشمل النماذج)
              </a>

              {/* Steps */}
              <div className="p-2 rounded-md bg-muted/40 ring-1 ring-border">
                <p className="text-[10px] font-medium text-muted-foreground">طريقة الدمج:</p>
                <ol className="text-[10px] text-muted-foreground space-y-0.5 list-decimal list-inside mt-1">
                  <li>حمّل كل الأجزاء ({parts.length}) + سكريبت الدمج في مجلد واحد</li>
                  <li>شغّل combine-parts.bat (ويندوز) أو bash combine-parts.sh</li>
                  <li>سيُنتج ai-studio-complete.tar.gz ثم استخرجه بـ 7-Zip</li>
                  <li>النسخة مكتملة: الكود + .env + قاعدة البيانات + النماذج</li>
                </ol>
              </div>

              {/* curl for advanced users */}
              <div className="p-2 rounded-md bg-emerald-500/10 ring-1 ring-emerald-500/30">
                <div className="flex items-center justify-between mb-1">
                  <p className="text-[10px] font-medium text-emerald-400 flex items-center gap-1">
                    <Terminal className="h-3 w-3" /> للمتقدمين — curl مع استئناف:
                  </p>
                  <button
                    onClick={() => copy(parts.map((p) => `curl -L -C - -o "${p.name}" "${partUrl(p.name)}"`).join("\n"), "curl")}
                    className="text-[9px] text-emerald-300 underline flex items-center gap-0.5"
                  >
                    {copied === "curl" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} نسخ الكل
                  </button>
                </div>
                <code className="block text-[9px] font-mono text-emerald-300 break-all">
                  curl -L -C - -o "PART" "{origin}/api/system/download-part/PART"
                </code>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
