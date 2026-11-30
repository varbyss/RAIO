"""ffprobe, sha1, snapshots, stills."""
import hashlib
import json
import os
import shutil
import subprocess

from . import config

NO_WINDOW = 0x08000000
VIDEO_EXT = (".mp4", ".mov", ".mkv", ".webm", ".m4v")


def sha1(path, chunk=4 << 20):
    h = hashlib.sha1()
    with open(path, "rb") as fh:
        while True:
            b = fh.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def probe(path):
    """Duration (s), fps, width, height, has_audio. Raises ValueError if ffprobe can't read it."""
    r = subprocess.run([config.ffmpeg("ffprobe"), "-v", "error", "-show_entries",
                        "stream=codec_type,codec_name,width,height,r_frame_rate,nb_frames:format=duration",
                        "-of", "json", path], capture_output=True, text=True, timeout=60, creationflags=NO_WINDOW)
    if r.returncode:
        raise ValueError(f"ffprobe can't read {path}: {r.stderr.strip()[:300]}")
    info = json.loads(r.stdout or "{}")
    v = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), None)
    if not v:
        raise ValueError(f"no video stream in {path}")
    num, _, den = (v.get("r_frame_rate") or "0/1").partition("/")
    fps = float(num) / float(den or 1) if float(den or 1) else 0.0
    return {"duration": float(info.get("format", {}).get("duration") or 0), "fps": round(fps, 3),
            "width": v.get("width"), "height": v.get("height"), "codec": v.get("codec_name"),
            "has_audio": any(s.get("codec_type") == "audio" for s in info.get("streams", []))}


def snapshot(src, project, item_key, n):
    """Copy `src` into the media store unless it is over the size limit. Returns (path, copied)."""
    limit = float(config.load().get("snapshot_max_gb", 2)) * (1 << 30)
    if os.path.getsize(src) > limit:
        return src, False
    ext = os.path.splitext(src)[1].lower() or ".mp4"
    dst = os.path.join(config.data_dir("media", _safe(project), _safe(item_key)), f"v{n}{ext}")
    shutil.copy2(src, dst)
    return dst, True


def still(video, t, out):
    """Grab the frame at `t` seconds as PNG (input seek, frame-accurate with re-encode)."""
    os.makedirs(os.path.dirname(out), exist_ok=True)
    r = subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-ss", f"{max(0.0, t):.4f}", "-i", video,
                        "-frames:v", "1", out], capture_output=True, text=True, timeout=120, creationflags=NO_WINDOW)
    if r.returncode or not os.path.exists(out):
        raise ValueError(f"still failed: {r.stderr.strip()[:300]}")
    return out


def _safe(s):
    return "".join(c if c.isalnum() or c in "-_." else "_" for c in str(s))


# ---------------------------------------------------------------- review proxies (smooth scrubbing and frame steps)

_proxy_lock = __import__("threading").Lock()
_proxy_busy = set()


def proxy_path(version_id):
    return os.path.join(config.data_dir("proxies"), f"v{version_id}.mp4")


def ensure_proxy(version_id, src):
    """Make (once, in the background) a copy of the cut with a keyframe every 6 frames and no B-frames, so seeking
    and single-frame steps decode at most 5 frames. The original keeps its long GOP (~2.5 s on SVLAB finals)."""
    out = proxy_path(version_id)
    if os.path.exists(out) or not src or not os.path.exists(src):
        return out if os.path.exists(out) else None
    with _proxy_lock:
        if version_id in _proxy_busy:
            return None
        _proxy_busy.add(version_id)

    def work():
        tmp = out + ".part.mp4"
        try:
            r = subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-i", src, "-map", "0:v:0", "-map", "0:a?",
                                "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-g", "6", "-keyint_min", "6",
                                "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", tmp],
                               capture_output=True, text=True, timeout=1800, creationflags=NO_WINDOW)
            if r.returncode == 0 and os.path.exists(tmp):
                os.replace(tmp, out)
        except (OSError, subprocess.SubprocessError):
            pass
        finally:
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
            with _proxy_lock:
                _proxy_busy.discard(version_id)
    __import__("threading").Thread(target=work, name=f"proxy-v{version_id}", daemon=True).start()
    return None
