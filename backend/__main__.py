import os
from pathlib import Path
import sys
from threading import Thread

import uvicorn

from .api import DESKTOP_PORT, create_app


def run_desktop(token):
    from .windows_job import bind_to_launcher

    bind_to_launcher()
    renderer = Path(os.environ["MATHCANVAS_RENDERER"])
    app = create_app(renderer=renderer, desktop_token=token)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=DESKTOP_PORT,
                                           access_log=False, limit_concurrency=16, timeout_graceful_shutdown=4))

    def stop_on_disconnect():
        sys.stdin.buffer.read(1)
        server.should_exit = True

    Thread(target=stop_on_disconnect, daemon=True).start()
    server.run()


if __name__ == "__main__":
    token = os.environ.get("MATHCANVAS_DESKTOP_TOKEN")
    if token:
        run_desktop(token)
    else:
        uvicorn.run(create_app(), host="127.0.0.1", port=8000, access_log=False, limit_concurrency=16)
