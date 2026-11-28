"""Double-click: start the RAIO server (if it isn't running) and open the RAIO window.
   RAIO.pyw --no-window   server only (used by the MCP server and the CLI)"""
import os
import subprocess
import sys
import threading
import time
import traceback
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)

from raio import config  # noqa: E402


def running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=1.5) as r:
            return r.status == 200
    except OSError:
        return False


def open_window(port):
    url = f"http://127.0.0.1:{port}/"
    brave = config.load().get("brave_path")
    if brave and os.path.exists(brave):
        subprocess.Popen([brave, f"--app={url}", "--window-size=1500,950"], close_fds=True)
    else:
        os.startfile(url)


def main():
    cfg = config.load()
    port = cfg["port"]
    window = "--no-window" not in sys.argv
    if running(port):
        if window:
            open_window(port)
        return
    from raio import server
    if window:
        def opener():
            for _ in range(50):
                if running(port):
                    open_window(port)
                    return
                time.sleep(0.2)
        threading.Thread(target=opener, daemon=True).start()
    server.serve()


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 - pythonw has no console: keep the crash somewhere visible
        with open(os.path.join(config.data_dir("logs"), "crash.log"), "a", encoding="utf-8") as fh:
            fh.write(time.strftime("\n--- %Y-%m-%d %H:%M:%S ---\n") + traceback.format_exc())
        raise
