"""Overlay Pokémon Esmeralda — ventana de Windows (se conecta a mGBA en localhost:8888)"""
import os, sys, shutil, subprocess
import webview

FROZEN = getattr(sys, 'frozen', False)
BASE = getattr(sys, '_MEIPASS', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'build'))
EXE_DIR = os.path.dirname(sys.executable if FROZEN else os.path.abspath(__file__))


def install_lua():
    """Deja pokemon-overlay.lua junto al .exe (o en Documentos si no se puede)."""
    src = os.path.join(BASE, 'pokemon-overlay.lua')
    for folder in (EXE_DIR, os.path.join(os.path.expanduser('~'), 'Documents', 'Overlay Pokemon')):
        try:
            os.makedirs(folder, exist_ok=True)
            dst = os.path.join(folder, 'pokemon-overlay.lua')
            shutil.copyfile(src, dst)
            return dst
        except Exception:
            continue
    return src


LUA_PATH = install_lua()


class Api:
    def __init__(self):
        self._window = None
        self.top = True

    def toggle_top(self):
        self.top = not self.top
        self._window.on_top = self.top
        return self.top

    def lua_path(self):
        return LUA_PATH

    def open_folder(self):
        subprocess.Popen(['explorer', '/select,', LUA_PATH])


if __name__ == '__main__':
    api = Api()
    api._window = webview.create_window(
        'Overlay Pokémon Esmeralda',
        url=os.path.join(BASE, 'page.html'),
        js_api=api,
        width=520, height=860, min_size=(320, 300),
        on_top=True, resizable=True,
        background_color='#0f1117',
    )
    webview.start(http_server=True, private_mode=False)
