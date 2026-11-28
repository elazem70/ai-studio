"use client";
import { useState, useRef, useCallback, useEffect } from "react";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Loader2, Send, Mic, Bot, User } from "lucide-react";
import { EnhancePromptButton } from "@/components/shared/enhance-prompt-button";
import { postWithHeadwearConfirm } from "@/lib/headwear-client";
import { loadChatHistory, saveChatMessage } from "@/lib/chat-history";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
interface LI { path: string; url: string; width: number; height: number; name: string; }
interface CM { role: "user" | "assistant"; content: string; ts: number; }
interface P { image: LI | null; onUpdate: (d: { path: string; url: string; width: number; height: number }) => void; compact?: boolean; className?: string; }
export function ChatAgent({ image, onUpdate, compact, className }: P) {
  const locale = useI18n(s => s.locale); const isAr = locale === "ar";
  const [msgs, setMsgs] = useState<CM[]>([]); const [input, setInput] = useState(""); const [busy, setBusy] = useState(false);
  const [vs, setVS] = useState(false); const [il, setIL] = useState(false); const rr = useRef<any>(null); const sr = useRef<HTMLDivElement>(null);
  useEffect(() => { setVS(typeof window !== "undefined" && ("webkitSpeechRecognition" in window || "SpeechRecognition" in window)); }, []);
  useEffect(() => { if (sr.current) sr.current.scrollTop = sr.current.scrollHeight; }, [msgs]);

  // استعادة تاريخ المحادثة من الخادم عند فتح الصفحة (إصلاح الاختفاء 2026-11-16)
  useEffect(() => {
    let alive = true;
    void (async () => {
      const h = await loadChatHistory("agent");
      if (!alive || !h.length) return;
      setMsgs((prev) => {
        if (prev.length) return prev; // في المحلية محادثة أحدث
        return h.map((m) => ({ role: (m.role === "user" ? "user" : "assistant") as "user" | "assistant", content: m.text, ts: m.at }));
      });
    })();
    return () => { alive = false; };
  }, []);

  /** إضافة رسالة للواجهة + حفظها على الخادم (التعبئة المؤقتة «جارٍ» تُستثنى) */
  const push = useCallback((m: CM, save = true) => {
    setMsgs((prev) => [...prev, m]);
    if (save) saveChatMessage("agent", { role: m.role, text: m.content });
  }, []);
  const sv = useCallback(() => { if (!vs) return; const SR = (window as any).webkitSpeechRecognition || (window as any).SpeechRecognition; if (!SR) return; const r = new SR(); r.lang = isAr ? "ar-SA" : "en-US"; r.onstart = () => setIL(true); r.onresult = (e: any) => setInput(e.results[0][0].transcript); r.onend = () => setIL(false); r.onerror = () => setIL(false); rr.current = r; r.start(); }, [vs, isAr]);
  const send = useCallback(async (text: string) => {
    if (!text.trim() || !image) return; push({ role: "user", content: text.trim(), ts: Date.now() }); setInput(""); setBusy(true);
    push({ role: "assistant", content: isAr ? "⏳ جارٍ..." : "⏳ Processing...", ts: Date.now() }, false);
    try {
      // غطاء الرأس: إن طلب الخادم تأكيدًا تُفتح النافذة داخل التطبيق ثم يُعاد الإرسال بالقرار
      const h = await postWithHeadwearConfirm("/api/images/agent-edit", { sourcePath: image.path, instruction: text.trim(), wholeImage: true });
      if (!h) { push({ role: "assistant", content: isAr ? "ℹ️ أُلغيت العملية (سؤال غطاء الرأس)" : "Cancelled (head-cover question)", ts: Date.now() }); return; }
      const { r, d } = h;
      if (!r.ok) { push({ role: "assistant", content: `❌ ${d.message ?? "error"}`, ts: Date.now() }); return; }
      if (d.url) { onUpdate({ path: d.path, url: d.url, width: d.width, height: d.height }); push({ role: "assistant", content: "✅ Done", ts: Date.now() }); return; }
      if (!d.taskId) return;
      for (let i = 0; i < 100; i++) { await new Promise(r => setTimeout(r, 3000)); const pr = await fetch(`/api/task/status?id=${d.taskId}`); let pd: any; try { pd = await pr.json(); } catch { continue; }
        if (pd.status === "done" && pd.result) { const r2 = pd.result; onUpdate({ path: r2.path, url: r2.url, width: r2.width, height: r2.height }); push({ role: "assistant", content: "✅ Done", ts: Date.now() }); setTimeout(() => document.getElementById("result-box")?.scrollIntoView({ behavior: "smooth", block: "center" }), 100); return; }
        if (pd.status === "error") { push({ role: "assistant", content: `❌ ${pd.error ?? "error"}`, ts: Date.now() }); return; } }
      push({ role: "assistant", content: "❌ Timed out", ts: Date.now() });
    } catch (e) { push({ role: "assistant", content: `❌ ${e instanceof Error ? e.message : ""}`, ts: Date.now() }); }
    finally { setBusy(false); }
  }, [image, onUpdate, isAr, push]);
  if (!image) return (<Card className={cn("studio-panel border-panel-border", className)}><CardContent className={compact ? "py-3 text-center" : "py-6 text-center"}><Bot className="h-6 w-6 text-muted-foreground mx-auto mb-2" /><p className="text-xs text-muted-foreground">{isAr ? "ارفع صورة" : "Upload first"}</p></CardContent></Card>);
  return (
    <Card className={cn("studio-panel border-cyan-accent/30", className)}>
      <CardHeader className="py-2"><CardTitle className="text-xs flex items-center gap-2"><Bot className="h-4 w-4 text-cyan-accent" />{isAr ? "وكيل ذكاء" : "AI Agent"}</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-2 p-2">
        {/* صندوق الرسائل يظهر فقط عند وجود رسائل أو معالجة — فارغًا يوفر ارتفاعًا للصورة (طلب 2026-11-12) */}
        {(msgs.length > 0 || busy) && (
        <div ref={sr} className={cn("overflow-y-auto rounded-md bg-black/30 p-2 space-y-1.5", compact ? "max-h-[140px]" : "max-h-[220px]")}>
          {msgs.map((m, i) => (<div key={i} className={cn("flex items-start gap-2", m.role === "user" && "flex-row-reverse")}><div className={cn("shrink-0 h-5 w-5 rounded-full flex items-center justify-center text-[10px]", m.role === "user" ? "bg-cyan-accent/20 text-cyan-accent" : "bg-emerald-500/20 text-emerald-400")}>{m.role === "user" ? <User className="h-3 w-3" /> : <Bot className="h-3 w-3" />}</div><div className={cn("flex-1 text-[11px] rounded-md px-2 py-1", m.role === "user" ? "bg-cyan-accent/10 text-cyan-accent" : "bg-muted/40")}>{m.content}</div></div>))}
          {busy && <div className="flex items-center gap-2 text-[10px] text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />{isAr ? "جارٍ..." : "Processing..."}</div>}
        </div>
        )}
        <div className="flex items-center gap-1.5 p-1.5 rounded-md bg-black/30 border border-cyan-accent/20">
          {vs && <Button variant="ghost" size="sm" onClick={sv} disabled={busy} className={cn("h-8 w-8 p-0 shrink-0", il && "bg-red-500/20 text-red-400")}><Mic className={cn("h-3.5 w-3.5", il && "animate-pulse")} /></Button>}
          <input value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(input); } }} placeholder={isAr ? "مثال: اجعل الخلفية زرقاء" : "e.g., make bg blue"} className="flex-1 h-8 text-[11px] bg-transparent border-0 focus:outline-none px-1" disabled={busy} />
          <EnhancePromptButton value={input} onEnhanced={setInput} target="edit" compact disabled={busy} onExecute={(t) => void send(t)} title={isAr ? "محسّن الطلب — ضغطة واحدة: يعيد صياغة طلبك احترافيًا ثم ينفّذه فورًا دون تغيير المطلوب" : "Enhance & run"} />
          <Button size="sm" onClick={() => void send(input)} disabled={busy || !input.trim()} className="h-8 px-2 shrink-0 bg-cyan-accent text-black">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}</Button>
        </div>
      </CardContent>
    </Card>
  );
}
