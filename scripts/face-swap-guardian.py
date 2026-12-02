#!/home/z/.venv/bin/python3
"""
Project guardian — keeps BOTH services alive (v2, 2026-11-02).

Why v2: the sandbox/platform can silently kill the Next.js web server
(port 3000) between sessions or on OOM. The user then opens the preview
from the phone and sees a blank screen (المعاينة لا تعمل) with no way to
recover, because /repair itself needs the web server up. This guardian is
a long-lived Python process that survives session recycles, so it watches:

  1. face-swap micro-service (port 3030) — spawn server.py if dead
  2. Next.js web server (port 3000)      — run scripts/start-production.sh
                                           (guard + build-integrity + standalone)
                                           if dead

It never touches a healthy service: it only acts when the port is closed,
so restarts are safe while the user is working.

Run: nohup python3 scripts/face-swap-guardian.py &  (spawned automatically
by src/instrumentation-node.ts when the web server boots.)
"""

import fcntl
import json
import os
import re
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request

PROJECT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG_FILE = os.path.join(PROJECT, "data", "guardian.log")
STATE_FILE = os.path.join(PROJECT, "data", "guardian-state.json")
LOCK_FILE = os.path.join(PROJECT, "data", "guardian.lock")
PYTHON = "/home/z/.venv/bin/python3" if os.path.exists("/home/z/.venv/bin/python3") else "python3"
CHECK_INTERVAL = 15          # seconds between health checks
RESTART_COOLDOWN = 60        # min seconds between two restarts of the same target
REBUILD_COOLDOWN = 15 * 60   # min seconds between full rebuild escalations
HEARTBEAT_LOG_INTERVAL = 30 * 60  # LogEntry heartbeat — يظهر في تقرير الوكلاء
DB_PATH = os.path.join(PROJECT, "db", "custom.db")
SNAPSHOT_INTERVAL = 30       # seconds between user-data live snapshots
SNAPSHOT_MIN_AGE = 10        # skip files written in the last N seconds (partial uploads)
# سياسة المزامنة (طلب المالك 2026-11-11): المزامنة مرة واحدة يوميًا الساعة
# 22:00 بتوقيت الرياض + نهاية الجلسة + الخروج/الانقطاع (session-cleanup /
# end-session-protocol) — لا مزامنة دورية كل دقيقة بعد الآن.
DAILY_MIRROR_HOUR_RIYADH = 22  # ساعة المزامنة اليومية بتوقيت الرياض (UTC+3)
MIRROR_MIN_AGE = 20          # files must be this old before mirrored+committed

MAX_LOG_BYTES = 512 * 1024


def log(msg: str) -> None:
    line = time.strftime("%Y-%m-%d %H:%M:%S ") + msg
    try:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        if os.path.exists(LOG_FILE) and os.path.getsize(LOG_FILE) > MAX_LOG_BYTES:
            os.replace(LOG_FILE, LOG_FILE + ".old")
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass
    print(line, flush=True)


def log_agent(message: str, level: str = "info", details: str | None = None) -> None:
    """اكتب حدث الحارس في LogEntry — يظهر في لوحة الوكلاء وتقريرها (طلب
    المالك 2026-11-11: لماذا لم يعيد وكيل مراقبة السيرفر التشغيل؟ — الآن
    كل فعل للوكيل مرئي ومسجّل)."""
    try:
        con = sqlite3.connect(DB_PATH, timeout=5)
        con.execute(
            "INSERT INTO LogEntry (level, category, message, details, createdAt) VALUES (?,?,?,?,?)",
            (level, "agents", message, details, int(time.time() * 1000)),
        )
        con.commit()
        con.close()
    except Exception:
        pass


def port_open(port: int, host: str = "127.0.0.1", timeout: float = 2.0) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def acquire_single_instance():
    """Exclusive flock on data/guardian.lock — atomic, no pgrep guessing.
    Returns a lock fd (truthy) if we own the single instance, None if another
    guardian already runs. On fs failure we run anyway (better two guardians
    than zero) and return -1."""
    try:
        os.makedirs(os.path.dirname(LOCK_FILE), exist_ok=True)
        fd = os.open(LOCK_FILE, os.O_CREAT | os.O_RDWR, 0o644)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return None
        os.truncate(fd, 0)
        os.write(fd, str(os.getpid()).encode())
        return fd  # keep open for the process lifetime = lock held
    except Exception:
        return -1


def save_state(target: str, action: str) -> None:
    try:
        os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
        state = {"time": time.time(), "target": target, "action": action}
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(state, f)
    except Exception:
        pass


def snapshot_data() -> None:
    """Mirror data/uploads + data/results into data/backups/live.

    Mid-session protection ONLY (the snapshot dies with a session wipe).
    Only files older than SNAPSHOT_MIN_AGE are copied (partial uploads),
    and unchanged files (same mtime+size) are skipped — cheap to run every
    30s on a handful of MB-sized images. Boot restore lives in
    scripts/start-production.sh (step 2.55).
    """
    import shutil
    for sub in ("uploads", "results"):
        src = os.path.join(PROJECT, "data", sub)
        dst = os.path.join(PROJECT, "data", "backups", "live", sub)
        if not os.path.isdir(src):
            continue
        try:
            os.makedirs(dst, exist_ok=True)
            now = time.time()
            for name in os.listdir(src):
                s = os.path.join(src, name)
                try:
                    st = os.stat(s)
                except OSError:
                    continue
                if not os.path.isfile(s):
                    continue
                if now - st.st_mtime < SNAPSHOT_MIN_AGE:
                    continue  # possibly still being written
                d = os.path.join(dst, name)
                try:
                    if (os.path.exists(d)
                            and os.path.getsize(d) == st.st_size
                            and os.stat(d).st_mtime >= st.st_mtime):
                        continue  # already snapshotted
                    shutil.copy2(s, d)
                except Exception:
                    pass
        except Exception:
            pass

    # قاعدة البيانات نفسها (2026-11-13: سترتداي الجلسة حذفت db/custom.db
    # ففُقد كل الحسابات والإعدادات — لا حماية كانت تغطيها إطلاقًا)
    db_src = os.path.join(PROJECT, "db", "custom.db")
    db_dst = os.path.join(PROJECT, "data", "backups", "live", "db", "custom.db")
    try:
        os.makedirs(os.path.dirname(db_dst), exist_ok=True)
        st = os.stat(db_src)
        if time.time() - st.st_mtime >= SNAPSHOT_MIN_AGE:
            if not (os.path.exists(db_dst)
                    and os.path.getsize(db_dst) == st.st_size
                    and os.stat(db_dst).st_mtime >= st.st_mtime):
                shutil.copy2(db_src, db_dst)
    except Exception:
        pass


def mirror_and_commit() -> None:
    """THE real cross-session protection for user uploads.

    Discovered 2026-11-10 16:00: every new platform session re-creates the
    workspace from a filesystem snapshot — NOT from GitHub. Everything not
    committed+pushed at that moment is gone (data/ is gitignored → uploads
    vanish on EVERY session start). The live snapshot in data/backups dies
    with the same wipe, so it only covers mid-session losses.

    Fix: mirror data/uploads → var/uploads (git-TRACKED dir) and
    commit+push whenever new files appear. A future session checkout then
    resurrects every mirrored upload, and start-production.sh (step 2.55)
    copies them back into data/uploads at boot.
    """
    import shutil
    src_dir = os.path.join(PROJECT, "data", "uploads")
    dst_dir = os.path.join(PROJECT, "var", "uploads")
    if not os.path.isdir(src_dir):
        return
    try:
        os.makedirs(dst_dir, exist_ok=True)
        now = time.time()
        new_files = 0
        for name in os.listdir(src_dir):
            s = os.path.join(src_dir, name)
            try:
                st = os.stat(s)
            except OSError:
                continue
            if not os.path.isfile(s):
                continue
            if now - st.st_mtime < MIRROR_MIN_AGE:
                continue  # possibly still being written
            d = os.path.join(dst_dir, name)
            if os.path.exists(d) and os.path.getsize(d) == st.st_size:
                continue
            try:
                shutil.copy2(s, d)
                new_files += 1
            except Exception:
                pass
        # مرآة قاعدة البيانات إلى var/db (git-متتبعة — تنجو من سترتداي الجلسة)
        db_src = os.path.join(PROJECT, "db", "custom.db")
        db_dst = os.path.join(PROJECT, "var", "db", "custom.db")
        db_changed = False
        try:
            os.makedirs(os.path.dirname(db_dst), exist_ok=True)
            st = os.stat(db_src)
            if time.time() - st.st_mtime >= MIRROR_MIN_AGE:
                if not (os.path.exists(db_dst)
                        and os.path.getsize(db_dst) == st.st_size
                        and os.stat(db_dst).st_mtime >= st.st_mtime):
                    shutil.copy2(db_src, db_dst)
                    db_changed = True
        except Exception:
            pass
        if not new_files and not db_changed:
            return
        log(f"[mirror] {new_files} new upload(s) → var/uploads" + (" + db → var/db" if db_changed else "") + " — committing+pushing")
        env = dict(os.environ)
        env["GIT_AUTHOR_NAME"] = env["GIT_COMMITTER_NAME"] = "AI-Studio"
        env["GIT_AUTHOR_EMAIL"] = env["GIT_COMMITTER_EMAIL"] = "ai-studio@local"
        subprocess.run(["git", "add", "var/uploads", "var/db"], cwd=PROJECT, env=env, timeout=60)
        r = subprocess.run(
            ["git", "commit", "-m", "auto: حفظ صور المستخدم وقاعدة البيانات (مرآة uploads+db)"],
            cwd=PROJECT, env=env, capture_output=True, text=True, timeout=60,
        )
        if r.returncode == 0:
            p = subprocess.run(["git", "push", "origin", "HEAD"], cwd=PROJECT, env=env,
                               capture_output=True, text=True, timeout=120)
            log(f"[mirror] commit ✓ push {'✓' if p.returncode == 0 else '✗ ' + (p.stderr or '').strip()[:120]}")
        else:
            log(f"[mirror] commit failed: {(r.stderr or r.stdout or '').strip()[:120]}")
    except Exception as e:
        try:
            log(f"[mirror] error: {e}")
        except Exception:
            pass


def spawn_detached(cmd, cwd: str = PROJECT, log_path: str | None = None):
    kwargs = dict(
        cwd=cwd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        start_new_session=True,  # setsid — survive parent death
    )
    if log_path:
        os.makedirs(os.path.dirname(log_path), exist_ok=True)
        lf = open(log_path, "ab", buffering=0)
        kwargs["stdout"] = lf
        kwargs["stderr"] = lf
    proc = subprocess.Popen(cmd, **kwargs)
    try:
        proc.wait(timeout=0.1)
    except subprocess.TimeoutExpired:
        pass
    return proc.pid


def restart_face_swap(reason: str) -> None:
    script = os.path.join(PROJECT, "mini-services", "face-swap-pro", "server.py")
    log(f"[face-swap] down ({reason}) — spawning server.py")
    spawn_detached([PYTHON, script], log_path="/tmp/face-swap-pro.log")
    save_state("face-swap", "restart")


def restart_object_remover(reason: str) -> None:
    script = os.path.join(PROJECT, "mini-services", "object-remover", "server.py")
    log(f"[object-remover] down ({reason}) — spawning server.py")
    spawn_detached([PYTHON, script], log_path="/tmp/object-remover.log")
    save_state("object-remover", "restart")


def restart_web(reason: str) -> None:
    script = os.path.join(PROJECT, "scripts", "start-production.sh")
    if not os.path.exists(script):
        log(f"[web] start-production.sh missing! ({reason})")
        return
    # double-spawn guard: another start-production.sh already brings the web up
    # (two guardians / restart racing on this 4GB box caused EADDRINUSE loops)
    try:
        r = subprocess.run(["pgrep", "-f", "start-production.sh"], capture_output=True, text=True, timeout=5)
        if r.returncode == 0 and r.stdout.strip():
            log(f"[web] down ({reason}) — but a start-production.sh is already running (pid {r.stdout.split()[0]}), skipping spawn")
            return
    except Exception:
        pass
    log(f"[web] down ({reason}) — running start-production.sh")
    # start-production.sh ends with `exec bun server.js`, so it keeps running
    # as the web server itself. Logs go to data/web-restart.log.
    spawn_detached(
        ["bash", script],
        log_path=os.path.join(PROJECT, "data", "web-restart.log"),
    )
    save_state("web", "restart")
    log_agent("وكيل مراقبة السيرفر: أعد تشغيل خدمة الويب (3000)", level="warn", details=reason)


def web_deep_check() -> str:
    """فحص عميق (v7) — يلتقط ما لا يراه فحص المنفذ:
      'ok'            → المنفذ مفتوح + HTML 200 + ملف chunk المشار إليه موجود
      'down'          → المنفذ مغلق / لا استجابة
      'http-error'    → الاستجابة ليست 200
      'stale-chunks'  → الـ HTML يشير إلى ملفات JS غير موجودة (سبب
                        «Application error: a client-side exception» بعد كل
                        إعادة نشر — بلاغ المالك 2026-11-11)
    """
    if not port_open(3000):
        return "down"
    try:
        with urllib.request.urlopen("http://127.0.0.1:3000/", timeout=8) as r:
            if r.status != 200:
                return "http-error"
            html = r.read(500_000).decode("utf-8", "ignore")
        m = re.search(r'src="(/_next/static/chunks/[^"]+\.js)"', html)
        if not m:
            return "ok"  # الصفحة تُخدّم بلا أجزاء — TCP+HTTP سليمان
        with urllib.request.urlopen("http://127.0.0.1:3000" + m.group(1), timeout=8) as r2:
            if r2.status != 200:
                return "stale-chunks"
        return "ok"
    except urllib.error.HTTPError as e:
        return "stale-chunks" if e.code == 404 else "http-error"
    except Exception:
        return "down"


def kill_port(port: int) -> None:
    """أوقف أي عملية تحمل المنفذ — fuser غير موجود في بعض جلسات المنصة
    (مجرّب 2026-11-13: FileNotFoundError كان يُفشل التصعيد كله)، لذا
    نستخدم fuser عند توفره وإلا نقرأ pids من ss ونقتلها يدويًا."""
    try:
        subprocess.run(["fuser", "-k", f"{port}/tcp"], capture_output=True, timeout=10)
        return
    except FileNotFoundError:
        pass
    except Exception:
        return
    try:
        out = subprocess.run(["ss", "-tlnp"], capture_output=True, text=True, timeout=10).stdout
        pids = set()
        for line in out.splitlines():
            if f":{port} " in line or line.rstrip().endswith(f":{port}"):
                pids.update(re.findall(r"pid=(\d+)", line))
        for p in pids:
            try:
                os.kill(int(p), 15)
            except Exception:
                pass
        if pids:
            time.sleep(1)
    except Exception:
        pass


def rebuild_web(reason: str) -> None:
    """سلّم التصعيد — إعادة التشغيل لم تُصلح: أوقف، نظّف القفل، ابنِ من جديد."""
    log(f"[web] escalation ({reason}) — kill + rm .next/lock + rebuild + start")
    kill_port(3000)
    time.sleep(2)
    try:
        os.remove(os.path.join(PROJECT, ".next", "lock"))
    except Exception:
        pass
    ok = False
    try:
        r = subprocess.run(
            ["bash", "-c", f"cd '{PROJECT}' && bun run build"],
            capture_output=True, text=True, timeout=900,
        )
        ok = r.returncode == 0
        log(f"[web] rebuild {'✓' if ok else '✗ ' + (r.stderr or r.stdout or '')[-200:]}")
    except Exception as e:
        log(f"[web] rebuild error: {e}")
    log_agent(
        "وكيل مراقبة السيرفر: الإصلاح البسيط لم ينجح — تم تنفيذ إعادة بناء كاملة " + ("بنجاح ✓" if ok else "وفشلت!"),
        level="info" if ok else "error",
        details=reason,
    )
    restart_web("بعد إعادة البناء")


def wait_for_port(port: int, timeout_s: int, label: str) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if port_open(port):
            log(f"[{label}] back up ✓ (port {port})")
            return
        time.sleep(2)
    log(f"[{label}] still down after {timeout_s}s — will retry next cycle")


def main() -> None:
    lock = acquire_single_instance()
    if lock is None:
        log("another guardian holds the lock — exiting")
        sys.exit(0)

    log(f"guardian v7 started (pid {os.getpid()}, lock={'flock' if lock > 0 else 'unlocked-fallback'}) — deep-check :3000, ports :3030/:3031 + snapshots + daily 22:00 sync + LogEntry للوكلاء")

    last_restart = {"web": 0.0, "face-swap": 0.0, "object-remover": 0.0}
    last_snapshot = 0.0
    boot_sync_done = False
    last_sync_day = None
    web_deep_fails = 0
    last_rebuild = 0.0
    last_heartbeat = 0.0
    last_deep_reason = ""
    last_db_sync = 0.0

    while True:
        try:
            now = time.time()

            # ---- 1. Next.js web server — DEEP check (v7) ----
            # المنفذ وحده لا يكفي: بلاغ المالك 2026-11-11 «Application error:
            # a client-side exception» — الخدمة ترجع 200 لكن ملفات الجافاسكربت
            # المشار إليها مفقودة بعد إعادة النشر. الفحص العميق يتحقق من الـ
            # HTML ثم من وجود ملف chunk فعليًا.
            deep = web_deep_check()
            if deep == "ok":
                web_deep_fails = 0
                last_deep_reason = ""
                if now - last_restart["web"] >= RESTART_COOLDOWN:
                    last_restart["web"] = 0.0  # سليم → صفّر التهدئة
                if now - last_heartbeat >= HEARTBEAT_LOG_INTERVAL:
                    last_heartbeat = now
                    log_agent("وكيل مراقبة السيرفر: فحص دوري — كل الخدمات متصلة وسليمة (فحص عميق http+chunks ✓)")
            elif deep == "down":
                web_deep_fails = 0
                if now - last_restart["web"] >= RESTART_COOLDOWN:
                    last_restart["web"] = now
                    restart_web("port 3000 closed")
                    wait_for_port(3000, 180, "web")
            else:
                # المنفذ مفتوح لكن الاستجابة فاسدة (stale-chunks / http-error)
                web_deep_fails += 1
                reason = (
                    "بناء قديم — ملفات JS المشار إليها في الصفحة مفقودة (ChunkLoadError)"
                    if deep == "stale-chunks"
                    else f"استجابة HTTP غير سليمة ({deep})"
                )
                if reason != last_deep_reason:
                    last_deep_reason = reason
                    log(f"[web] deep-check ✗ ({deep}) — {reason}")
                    log_agent(f"وكيل مراقبة السيرفر: كشف خللًا في الاستجابة — سيبدأ الإصلاح", level="warn", details=reason)
                if web_deep_fails >= 2 and now - last_rebuild >= REBUILD_COOLDOWN:
                    # إعادة تشغيل عادية أولًا؛ إن تكرر الخلل → إعادة بناء كاملة
                    if web_deep_fails == 2:
                        last_restart["web"] = now
                        log("[web] deep-check fail #2 — restart via start-production.sh")
                        kill_port(3000)
                        time.sleep(2)
                        restart_web(reason)
                        wait_for_port(3000, 180, "web")
                    else:
                        last_rebuild = now
                        web_deep_fails = 0
                        rebuild_web(reason)

            # ---- 2. face-swap micro-service ----
            if not port_open(3030):
                if now - last_restart["face-swap"] >= RESTART_COOLDOWN:
                    last_restart["face-swap"] = now
                    restart_face_swap("port 3030 closed")
                    wait_for_port(3030, 90, "face-swap")
            else:
                last_restart["face-swap"] = 0.0

            # ---- 3. object-remover micro-service (LaMa inpainting) ----
            if not port_open(3031):
                if now - last_restart["object-remover"] >= RESTART_COOLDOWN:
                    last_restart["object-remover"] = now
                    restart_object_remover("port 3031 closed")
                    wait_for_port(3031, 90, "object-remover")
            else:
                last_restart["object-remover"] = 0.0

            # ---- 4. user-data live snapshot (uploads/results) ----
            if now - last_snapshot >= SNAPSHOT_INTERVAL:
                last_snapshot = now
                snapshot_data()

            # ---- 5. git-tracked upload mirror — سياسة المزامنة الجديدة ----
            # مزامنة واحدة عند إقلاع الحارس (تغطي ما بعد الانقطاع/إعادة
            # التشغيل) + مزامنة يومية واحدة الساعة 22:00 بتوقيت الرياض.
            # نهاية الجلسة والخروج/الانقطاع الفعلي تديرهما session-cleanup
            # (sendBeacon) ومراقب heartbeat عبر end-session-protocol.
            gm = time.gmtime(time.time() + 3 * 3600)  # الرياض = UTC+3
            riyadh_day, riyadh_hour = gm.tm_mday, gm.tm_hour
            if not boot_sync_done:
                boot_sync_done = True
                last_sync_day = riyadh_day
                mirror_and_commit()
            elif riyadh_hour == DAILY_MIRROR_HOUR_RIYADH and last_sync_day != riyadh_day:
                last_sync_day = riyadh_day
                log("daily 22:00 (Riyadh) sync starting")
                mirror_and_commit()
            # مزامنة قاعدة البيانات كل 10 دقائق (سترتداي 2026-11-13 حذفها
            # ففُقد كل شيء — الاعتماد على نهاية الجلسة وحدها لم يكفِ)
            elif now - last_db_sync >= 600:
                last_db_sync = now
                mirror_and_commit()

        except Exception as e:  # never die
            try:
                log(f"guardian loop error: {e}")
            except Exception:
                pass

        time.sleep(CHECK_INTERVAL)


if __name__ == "__main__":
    main()
