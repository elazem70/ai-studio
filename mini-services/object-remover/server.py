"""
object-remover — FastAPI service for mask-based LaMa inpainting (port 3031).

Contract (matches src/app/api/images/remove-object/route.ts,
src/app/api/system/ensure-services/route.ts, scripts/test-object-remover.py
and scripts/face-swap-guardian.py v3):

  GET  /health  -> {"ok": true, "engine": "big-lama-onnx", "model_found": bool,
                    "model_loaded": bool, ...}
  GET  /warm    -> lazily loads the ONNX session (returns immediately,
                   load continues in background)
  POST /unload  -> frees the ONNX session (~1.2GB) — used by composer-engine
                   before heavy garment swaps to protect the 4GB box from OOM
  POST /inpaint {"image_b64": ..., "mask_b64": ...}
                -> {"ok": true, "image_b64": <PNG>, "elapsed_ms": N,
                    "engine": "big-lama-onnx"}

Model: big-lama ONNX fp32 export by Carve-Photos (HuggingFace Carve/LaMa-ONNX),
208MB, plain onnxruntime CPU. Inputs: image (N,3,H,W float32 RGB 0..1),
mask (N,1,H,W float32, 1 = inpaint area). Output: "output" (N,3,H,W, 0..1 RGB).

Pixels OUTSIDE the mask are returned byte-identical (README promise:
«البكسلات خارج التحديد تبقى كما هي حرفياً») — the model result is composited
through the mask only.
"""
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
import base64, gc, io, os, threading, time, traceback

app = FastAPI(title="object-remover", version="1.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


# ---------------------------------------------------------------------------
# Model resolution — same discovery philosophy as face-swap-pro: try env var,
# then every plausible layout (sandbox, desktop package, walk-up).
# ---------------------------------------------------------------------------
def _find_model_path() -> str:
    name = "lama_fp32.onnx"
    cands: list = []
    env = os.environ.get("LAMA_MODEL_PATH")
    if env:
        cands.append(env)
    here = os.path.dirname(os.path.abspath(__file__))
    # desktop package layout: mini-services/object-remover/data/models/
    cands.append(os.path.join(here, "data", "models", name))
    # walk up from the SCRIPT dir (daemon-spawn cwd is "/", so cwd walks are
    # useless there — the script path is always valid): mini-services/
    # object-remover -> mini-services -> <root>/data/models/
    walk = here
    for _ in range(6):
        cands.append(os.path.join(walk, "data", "models", name))
        parent = os.path.dirname(walk)
        if parent == walk:
            break
        walk = parent
    # walk up from cwd too (covers direct `python3 server.py` runs)
    walk = os.getcwd()
    for _ in range(6):
        cands.append(os.path.join(walk, "data", "models", name))
        parent = os.path.dirname(walk)
        if parent == walk:
            break
        walk = parent
    for c in cands:
        try:
            if c and os.path.isfile(c):
                return c
        except Exception:
            continue
    return cands[-1] if cands else os.path.join("data", "models", name)


MODEL_PATH = _find_model_path()
SESSION = None
SESSION_LOCK = threading.Lock()
LOAD_LOCK = threading.Lock()
LOADING = False
LOAD_ERROR = None


def _tune_onnxruntime():
    """Small-core CPU tuning (same rationale as face-swap-pro server.py)."""
    try:
        import onnxruntime as ort

        orig_init = ort.InferenceSession.__init__

        def _patched(self, path_or_bytes, sess_options=None, *a, **kw):
            try:
                if sess_options is None:
                    so = ort.SessionOptions()
                    so.intra_op_num_threads = 2
                    so.inter_op_num_threads = 1
                    so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                    try:
                        so.enable_cpu_mem_arena = False
                        so.enable_mem_pattern = False
                    except Exception:
                        pass
                    try:
                        so.add_session_config_entry("session.intra_op.allow_spinning", "0")
                    except Exception:
                        pass
                    so.log_severity_level = 3
                    sess_options = so
            except Exception:
                pass
            return orig_init(self, path_or_bytes, sess_options, *a, **kw)

        ort.InferenceSession.__init__ = _patched
    except Exception:
        pass


_tune_onnxruntime()


def _load_session():
    """Blocking load of the ONNX session (called under LOAD_LOCK)."""
    global SESSION, LOAD_ERROR, LOADING
    if SESSION is not None:
        return SESSION
    LOADING = True
    try:
        import onnxruntime as ort

        if not os.path.isfile(MODEL_PATH):
            raise FileNotFoundError(f"LaMa model not found: {MODEL_PATH}")
        SESSION = ort.InferenceSession(MODEL_PATH, providers=("CPUExecutionProvider",))
        LOAD_ERROR = None
    except Exception as e:
        LOAD_ERROR = str(e)
        SESSION = None
    finally:
        LOADING = False
    return SESSION


def _pad_to_multiple(img, mask, mult=8):
    """big-lama expects sizes divisible by 8 — pad by edge replication."""
    import cv2
    import numpy as np

    h, w = img.shape[:2]
    ph = (mult - h % mult) % mult
    pw = (mult - w % mult) % mult
    if ph or pw:
        img = cv2.copyMakeBorder(img, 0, ph, 0, pw, cv2.BORDER_REFLECT)
        mask = cv2.copyMakeBorder(mask, 0, ph, 0, pw, cv2.BORDER_REFLECT)
    return img, mask, ph, pw


LAMA_SIZE = 512  # the Carve fp32 export has FIXED 512x512 inputs


def _run_inpaint(img_bgr, mask_l):
    """Run big-lama on one image; returns HxWx3 RGB uint8 (masked area only valid).

    The fp32 ONNX export is fixed at 512x512, so: resize image+mask to 512,
    infer, resize the result back to the original size, and let the caller
    composite ONLY inside the mask (outside pixels stay byte-identical)."""
    import cv2
    import numpy as np

    sess = _load_session()
    if sess is None:
        raise RuntimeError(LOAD_ERROR or "LaMa session unavailable")

    h, w = img_bgr.shape[:2]
    if (h, w) != (LAMA_SIZE, LAMA_SIZE):
        img_in = cv2.resize(img_bgr, (LAMA_SIZE, LAMA_SIZE), interpolation=cv2.INTER_AREA)
        mask_in = cv2.resize(mask_l, (LAMA_SIZE, LAMA_SIZE), interpolation=cv2.INTER_NEAREST)
    else:
        img_in, mask_in = img_bgr, mask_l

    rgb = cv2.cvtColor(img_in, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    m = (mask_in > 127).astype(np.float32)

    out = sess.run(
        ["output"],
        {"image": rgb.transpose(2, 0, 1)[None].astype(np.float32), "mask": m[None, None]},
    )[0]

    # IMPORTANT (official Carve demo postprocess): the model outputs pixel
    # values in the 0..255 range directly (float) — input is 0..1 but output
    # is NOT. Clipping to 0..1 turns everything white.
    o = out[0].transpose(1, 2, 0)
    o = np.clip(o, 0, 255).round().astype(np.uint8)  # RGB at 512x512
    if o.shape[:2] != (h, w):
        o = cv2.resize(o, (w, h), interpolation=cv2.INTER_CUBIC)
    return o


def _load_image_b64(s: str):
    import cv2
    import numpy as np
    from PIL import Image

    if s.startswith("data:"):
        s = s.split(",", 1)[1]
    pil = Image.open(io.BytesIO(base64.b64decode(s))).convert("RGB")
    return cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)


def _load_mask_b64(s: str, size_wh):
    import cv2
    import numpy as np
    from PIL import Image

    if s.startswith("data:"):
        s = s.split(",", 1)[1]
    pil = Image.open(io.BytesIO(base64.b64decode(s))).convert("L")
    if pil.size != size_wh:
        pil = pil.resize(size_wh, Image.NEAREST)
    return np.array(pil)


def _encode_png(img_bgr) -> str:
    import cv2

    ok, buf = cv2.imencode(".png", img_bgr)
    if not ok:
        raise RuntimeError("PNG encode failed")
    return base64.b64encode(buf.tobytes()).decode()


@app.get("/health")
def health():
    return {
        "ok": True,
        "engine": "big-lama-onnx",
        "model_path": MODEL_PATH,
        "model_found": os.path.isfile(MODEL_PATH),
        "model_loaded": SESSION is not None,
        "loading": LOADING,
        "error": LOAD_ERROR,
        "service": "object-remover",
        "port": 3031,
    }


@app.get("/warm")
def warm():
    """Kick off a background load — returns immediately so the caller's
    5s timeout never fires while the 208MB model is being read."""
    global LOADING
    if SESSION is None and not LOADING:
        threading.Thread(target=_load_session, daemon=True).start()
    return {"ok": True, "warming": True}


@app.post("/unload")
def unload():
    global SESSION
    with LOAD_LOCK:
        SESSION = None
        gc.collect()
    return {"ok": True, "unloaded": True}


@app.post("/inpaint")
async def inpaint(request: Request):
    t0 = time.time()
    try:
        body = await request.json()
        img_b64 = body.get("image_b64")
        mask_b64 = body.get("mask_b64")
        if not img_b64 or not mask_b64:
            return JSONResponse({"ok": False, "error": "image_b64 and mask_b64 are required"}, status_code=400)

        img = _load_image_b64(img_b64)
        mask = _load_mask_b64(mask_b64, (img.shape[1], img.shape[0]))

        # Slight dilation so brush strokes fully cover anti-aliased edges.
        import cv2
        import numpy as np

        k = 9
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        mask_d = cv2.dilate(mask, kernel, iterations=1)

        with SESSION_LOCK:
            result_rgb = _run_inpaint(img, mask_d)

        # Composite: keep original pixels OUTSIDE the mask byte-identical.
        keep = ~(mask > 127)
        result_bgr = result_rgb[:, :, ::-1].copy()
        result_bgr[keep] = img[keep]

        return {
            "ok": True,
            "image_b64": _encode_png(result_bgr),
            "elapsed_ms": int((time.time() - t0) * 1000),
            "engine": "big-lama-onnx",
        }
    except Exception as e:
        traceback.print_exc()
        return JSONResponse({"ok": False, "error": str(e)}, status_code=500)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=3031, log_level="warning")
