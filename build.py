"""Junta los archivos de src/ en build/page.html y build/pokemon-overlay.lua"""
import os
root = os.path.dirname(os.path.abspath(__file__))
rd = lambda p: open(os.path.join(root, p), encoding='utf-8').read()
html = rd('src/page.html').replace('/*CORE*/', rd('src/core.js'))
assert ']==]' not in html
lua = rd('src/overlay.lua').replace('%%HTML%%', html)
os.makedirs(os.path.join(root, 'build'), exist_ok=True)
open(os.path.join(root, 'build/page.html'), 'w', encoding='utf-8').write(html)
open(os.path.join(root, 'build/pokemon-overlay.lua'), 'w', encoding='utf-8').write(lua)
print('OK: build/page.html y build/pokemon-overlay.lua')
