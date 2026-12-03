"""Pokémon Esmeralda + Overlay — emulador GBA con panel de Pokémon por zona"""
import os, sys, re, base64
import webview

FROZEN = getattr(sys, 'frozen', False)
BASE = getattr(sys, '_MEIPASS', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'build'))
EXE_DIR = os.path.dirname(sys.executable if FROZEN else os.path.abspath(__file__))
DATA_DIR = os.path.join(os.environ.get('APPDATA', os.path.expanduser('~')), 'OverlayPokemon')


def saves_dir():
    for d in (os.path.join(EXE_DIR, 'partidas'), os.path.join(os.path.expanduser('~'), 'Documents', 'OverlayPokemon', 'partidas')):
        try:
            os.makedirs(d, exist_ok=True)
            test = os.path.join(d, '.test')
            open(test, 'w').close()
            os.remove(test)
            return d
        except Exception:
            continue
    return DATA_DIR


def safe(name):
    return re.sub(r'[^A-Za-z0-9._-]', '_', name)[:64]


class Api:
    def __init__(self):
        self._window = None
        self.top = False

    def toggle_top(self):
        self.top = not self.top
        self._window.on_top = self.top
        return self.top

    def save_file(self, name, b64):
        d = saves_dir()
        path = os.path.join(d, safe(name))
        data = base64.b64decode(b64)
        tmp = path + '.tmp'
        with open(tmp, 'wb') as f:
            f.write(data)
        os.replace(tmp, path)
        return path

    def load_file(self, name):
        path = os.path.join(saves_dir(), safe(name))
        if not os.path.exists(path):
            return None
        with open(path, 'rb') as f:
            return base64.b64encode(f.read()).decode('ascii')


if __name__ == '__main__':
    os.makedirs(DATA_DIR, exist_ok=True)
    api = Api()
    api._window = webview.create_window(
        'Pokémon Esmeralda + Overlay',
        url=os.path.join(BASE, 'app', 'index.html'),
        js_api=api,
        width=1280, height=760, min_size=(700, 420),
        resizable=True, background_color='#0f1117',
    )
    webview.start(http_server=True, private_mode=False, storage_path=DATA_DIR)
