"""Serve the built viewer and private test directory on IPv4 loopback only."""
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit

PLUGIN = Path(__file__).resolve().parents[1]
LOCAL = os.environ.get('DSH_INSIGHT_SHARE_LOCAL') == '1'
VIEWER = PLUGIN / ('dist/viewer-local' if LOCAL else 'dist/viewer-test')
CONFIG = json.loads((PLUGIN / 'src/config/test.json').read_text())
BASE = urlsplit(CONFIG['siteBaseUrl'])
if BASE.hostname != '127.0.0.1' or LOCAL:
    BASE = urlsplit('http://127.0.0.1:4173/')
DATA = CONFIG['expectedDataPath']
TEMP = Path(tempfile.gettempdir() if os.name == 'nt' else '/tmp').resolve()
DIRECTORY = TEMP / 'insight-share' / 'site-root' / BASE.path.lstrip('/') / DATA
ASSETS = {'index.html', 'share-config.json', 'viewer.js', 'marked.js', 'style.css'}


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        route = urlsplit(path).path
        if route.startswith(BASE.path):
            relative = route[len(BASE.path):] or 'index.html'
            if relative in ASSETS:
                return str(VIEWER / relative)
            if LOCAL and re.fullmatch(re.escape(DATA) + r'[A-Za-z0-9_-]{22}\.bin', relative):
                file = DIRECTORY / Path(relative).name
                if not file.is_symlink() and file.is_file():
                    return str(file)
        return str(VIEWER / '.not-found')

    def list_directory(self, path):
        self.send_error(404)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "frame-ancestors 'none'")
        super().end_headers()

    def log_request(self, code='-', size='-'):
        pass


if __name__ == '__main__':
    if not all((VIEWER / name).is_file() for name in ASSETS):
        raise SystemExit('Build the viewer with node scripts/build-viewer.mjs first.')
    directory = TEMP
    for part in DIRECTORY.relative_to(TEMP).parts if LOCAL else ():
        directory /= part
        directory.mkdir(mode=0o700, exist_ok=True)
        info = directory.lstat()
        if directory.is_symlink() or not directory.is_dir() or (os.name != 'nt' and
                (info.st_uid != os.getuid() or info.st_mode & 0o022)):
            raise SystemExit(f'Unsafe test directory: {directory}')
    with ThreadingHTTPServer(('127.0.0.1', BASE.port), Handler) as server:
        source = DIRECTORY if LOCAL else CONFIG['dataBaseUrl'] + DATA
        print(f'{BASE.geturl()} serving snapshots from {source}', flush=True)
        server.serve_forever()
