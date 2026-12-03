// ===== Motor de imagen con shaders (WebGL) =====
// Formato simple de shader (solo fragment):
//   uniform sampler2D Texture; uniform vec2 TextureSize, InputSize, OutputSize; uniform int FrameCount;
//   varying vec2 vTexCoord;  -> escribe gl_FragColor
// También acepta shaders .glsl de RetroArch de una sola pasada (con #if defined(VERTEX) / FRAGMENT).

const BUILTIN_SHADERS = [
  { id: 'none', name: 'Ninguno', desc: 'Imagen original', code: `
void main() { gl_FragColor = vec4(texture2D(Texture, vTexCoord).rgb, 1.0); }` },
  { id: 'sharp', name: 'Píxel nítido suave', desc: 'Píxeles nítidos sin bordes dentados', filter: 'linear', code: `
void main() {
  vec2 texel = vTexCoord * TextureSize;
  vec2 scale = max(floor(OutputSize / InputSize), vec2(1.0));
  vec2 tf = floor(texel);
  vec2 s = fract(texel);
  vec2 rr = 0.5 - 0.5 / scale;
  vec2 cd = s - 0.5;
  vec2 f = (cd - clamp(cd, -rr, rr)) * scale + 0.5;
  gl_FragColor = vec4(texture2D(Texture, (tf + f) / TextureSize).rgb, 1.0);
}` },
  { id: 'scan', name: 'Scanlines', desc: 'Líneas horizontales tipo TV', filter: 'nearest', code: `
void main() {
  vec3 c = texture2D(Texture, vTexCoord).rgb;
  float y = vTexCoord.y * TextureSize.y;
  float s = abs(fract(y) - 0.5) * 2.0;
  c *= 1.0 - 0.5 * s * s;
  gl_FragColor = vec4(c * 1.15, 1.0);
}` },
  { id: 'lcd', name: 'Pantalla LCD (GBA)', desc: 'Rejilla de píxeles como la GBA real', filter: 'nearest', code: `
void main() {
  vec2 p = vTexCoord * TextureSize;
  vec2 f = fract(p);
  vec3 c = texture2D(Texture, (floor(p) + 0.5) / TextureSize).rgb;
  float gx = smoothstep(0.0, 0.14, f.x) * smoothstep(1.0, 0.86, f.x);
  float gy = smoothstep(0.0, 0.14, f.y) * smoothstep(1.0, 0.86, f.y);
  c *= mix(0.55, 1.0, gx * gy);
  vec3 sub = vec3(f.x < 0.333 ? 1.0 : 0.8, (f.x >= 0.333 && f.x < 0.666) ? 1.0 : 0.8, f.x >= 0.666 ? 1.0 : 0.8);
  c *= mix(vec3(1.0), sub, 0.4);
  gl_FragColor = vec4(c * 1.2, 1.0);
}` },
  { id: 'crt', name: 'CRT (TV antigua)', desc: 'Curvatura, scanlines y máscara de color', filter: 'linear', code: `
void main() {
  vec2 uv = vTexCoord * TextureSize / InputSize;
  vec2 cc = uv - 0.5;
  uv = uv + cc * dot(cc, cc) * 0.14;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec3 c = texture2D(Texture, uv * InputSize / TextureSize).rgb;
  float y = uv.y * InputSize.y;
  float sl = abs(fract(y) - 0.5) * 2.0;
  c *= 1.0 - 0.55 * sl * sl;
  float mx = mod(gl_FragCoord.x, 3.0);
  vec3 mask = mx < 1.0 ? vec3(1.0, 0.72, 0.72) : (mx < 2.0 ? vec3(0.72, 1.0, 0.72) : vec3(0.72, 0.72, 1.0));
  c *= mask;
  float vig = 16.0 * uv.x * uv.y * (1.0 - uv.x) * (1.0 - uv.y);
  c *= pow(clamp(vig, 0.0, 1.0), 0.18);
  gl_FragColor = vec4(c * 1.45, 1.0);
}` },
  { id: 'dmg', name: 'Game Boy verde', desc: 'Colores del Game Boy clásico', filter: 'nearest', code: `
void main() {
  vec3 c = texture2D(Texture, vTexCoord).rgb;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  vec3 p0 = vec3(0.06, 0.22, 0.06), p1 = vec3(0.19, 0.38, 0.19), p2 = vec3(0.55, 0.67, 0.06), p3 = vec3(0.61, 0.74, 0.06);
  vec3 o = l < 0.25 ? p0 : (l < 0.5 ? p1 : (l < 0.75 ? p2 : p3));
  gl_FragColor = vec4(o, 1.0);
}` },
];

const COLOR_FS = `
uniform sampler2D Texture; varying vec2 vTexCoord;
uniform float uBright, uContrast, uSat, uGba;
void main() {
  vec3 c = texture2D(Texture, vTexCoord).rgb;
  if (uGba > 0.5) {
    vec3 s = pow(c, vec3(2.2));
    mat3 M = mat3(0.82, 0.125, 0.195, 0.24, 0.665, 0.075, -0.06, 0.21, 0.73);
    c = pow(clamp(M * s, 0.0, 1.0), vec3(1.0 / 2.2));
  }
  c = (c - 0.5) * uContrast + 0.5;
  c *= uBright;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, uSat);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

const PRECISION = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
const SIMPLE_HEAD = 'uniform sampler2D Texture;\nuniform vec2 TextureSize;\nuniform vec2 InputSize;\nuniform vec2 OutputSize;\nuniform int FrameCount;\nvarying vec2 vTexCoord;\n';
const VS_SCREEN = 'attribute vec2 aPos; varying vec2 vTexCoord; void main(){ vTexCoord = vec2((aPos.x + 1.0) * 0.5, (1.0 - aPos.y) * 0.5); gl_Position = vec4(aPos, 0.0, 1.0); }';
const VS_FBO = 'attribute vec2 aPos; varying vec2 vTexCoord; void main(){ vTexCoord = vec2((aPos.x + 1.0) * 0.5, (aPos.y + 1.0) * 0.5); gl_Position = vec4(aPos, 0.0, 1.0); }';

function isRetroArchShader(code) { return /defined\s*\(\s*VERTEX\s*\)|#\s*ifdef\s+VERTEX/.test(code); }

class Renderer {
  constructor(canvas, src) {
    this.canvas = canvas; this.src = src; this.frame = 0; this.dirty = true; this.force = true;
    this.opts = { filter: 'nearest', scale: 'fit', bright: 1, contrast: 1, sat: 1, gba: false };
    this.gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    if (!this.gl) { this.ctx = canvas.getContext('2d'); return; }
    const gl = this.gl;
    this.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.vbuf = gl.createBuffer(); // VertexCoord (RetroArch)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1]), gl.STATIC_DRAW);
    this.tbuf = gl.createBuffer(); // TexCoord (RetroArch): arriba = 0
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tbuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]), gl.STATIC_DRAW);
    this.texSrc = this.makeTex(240, 160);
    this.fboTex = this.makeTex(240, 160);
    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.colorProg = this.link(VS_FBO, PRECISION + COLOR_FS);
    this.setShader(BUILTIN_SHADERS[0]);
  }
  makeTex(w, h) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  compile(type, srcCode) {
    const gl = this.gl, s = gl.createShader(type);
    gl.shaderSource(s, srcCode); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const e = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error(e || 'Error al compilar'); }
    return s;
  }
  link(vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    gl.attachShader(p, this.compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, this.compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'Error al enlazar');
    const info = { p, u: {}, a: {} };
    const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < nu; i++) { const u = gl.getActiveUniform(p, i); info.u[u.name.replace(/\[0\]$/, '')] = { loc: gl.getUniformLocation(p, u.name), type: u.type }; }
    const na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < na; i++) { const a = gl.getActiveAttrib(p, i); info.a[a.name] = gl.getAttribLocation(p, a.name); }
    return info;
  }
  /** Compila un shader (incorporado o del usuario). Lanza error con el mensaje si falla. */
  buildShader(code) {
    if (!this.gl) return null;
    if (isRetroArchShader(code)) {
      const lines = code.split('\n');
      const ext = lines.filter(l => /^\s*#\s*extension/.test(l)).join('\n');
      const body = lines.filter(l => !/^\s*#\s*version/.test(l) && !/^\s*#\s*extension/.test(l) && !/^\s*#\s*pragma\s+parameter/.test(l)).join('\n');
      const vs = (ext ? ext + '\n' : '') + '#define VERTEX\n#define PARAMETER_UNIFORM_OFF\n' + body;
      const fs = (ext ? ext + '\n' : '') + PRECISION + '#define FRAGMENT\n' + body;
      const info = this.link(vs, fs); info.retro = true; return info;
    }
    const info = this.link(VS_SCREEN, PRECISION + SIMPLE_HEAD + code); info.retro = false; return info;
  }
  setShader(sh) {
    const info = this.buildShader(sh.code);
    if (this.main && this.main.p && this.main !== info) { try { this.gl.deleteProgram(this.main.p); } catch (e) {} }
    this.main = info; this.shaderFilter = sh.filter || null; this.force = true;
  }
  setOptions(o) { Object.assign(this.opts, o); this.force = true; }
  /** Avisa que hay una imagen nueva del juego */
  markFrame() { this.dirty = true; }
  setUniforms(info, sizes) {
    const gl = this.gl;
    for (const [name, u] of Object.entries(info.u)) {
      const v = sizes[name];
      if (v === undefined) continue;
      if (u.type === gl.SAMPLER_2D || u.type === gl.INT || u.type === gl.BOOL) gl.uniform1i(u.loc, v | 0);
      else if (u.type === gl.FLOAT) gl.uniform1f(u.loc, v);
      else if (u.type === gl.FLOAT_VEC2) gl.uniform2f(u.loc, v[0], v[1]);
      else if (u.type === gl.FLOAT_VEC4 && v.length === 4) gl.uniform4f(u.loc, v[0], v[1], v[2], v[3]);
      else if (u.type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(u.loc, false, v);
    }
  }
  bindAttribs(info) {
    const gl = this.gl;
    for (let i = 0; i < 4; i++) gl.disableVertexAttribArray(i);
    const bind = (name, buf, size) => { const loc = info.a[name]; if (loc === undefined || loc < 0) return; gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); };
    bind('aPos', this.buf, 2); bind('VertexCoord', this.vbuf, 4); bind('TexCoord', this.tbuf, 4);
    if (info.a.COLOR !== undefined) { gl.disableVertexAttribArray(info.a.COLOR); gl.vertexAttrib4f(info.a.COLOR, 1, 1, 1, 1); }
  }
  /** Rectángulo de destino según el modo de escala */
  rect(W, H) {
    const m = this.opts.scale;
    if (m === 'stretch') return [0, 0, W, H];
    let s = Math.min(W / 240, H / 160);
    if (m === 'int') s = Math.max(1, Math.floor(s));
    const w = Math.round(240 * s), h = Math.round(160 * s);
    return [Math.floor((W - w) / 2), Math.floor((H - h) / 2), w, h];
  }
  resize() {
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(this.canvas.clientWidth * dpr), H = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; this.force = true; }
    return [W, H];
  }
  draw() {
    const [W, H] = this.resize();
    if (!this.gl) {
      const c = this.ctx; c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
      c.imageSmoothingEnabled = this.opts.filter === 'linear';
      const src = typeof this.src === 'function' ? this.src() : this.src;
      if (src instanceof ImageData) { if (!this.tmp) { this.tmp = document.createElement('canvas'); this.tmp.width = 240; this.tmp.height = 160; } this.tmp.getContext('2d').putImageData(src, 0, 0); }
      const [x, y, w, h] = this.rect(W, H); c.drawImage(src instanceof ImageData ? this.tmp : src, x, y, w, h); return;
    }
    const gl = this.gl;
    // Solo dibujar cuando hay una imagen nueva o cambió algo (ahorra batería y GPU)
    if (!this.dirty && !this.force) return;
    const upload = this.dirty;
    this.dirty = false; this.force = false;
    this.frame++;
    // 1) Subir la imagen del juego (directo desde los píxeles, sin pasar por un canvas)
    gl.bindTexture(gl.TEXTURE_2D, this.texSrc);
    if (upload) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      const src = typeof this.src === 'function' ? this.src() : this.src;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }
    // 2) Pasada de color (brillo, contraste, saturación, color GBA)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, 240, 160);
    gl.useProgram(this.colorProg.p);
    this.bindAttribs(this.colorProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texSrc);
    this.setUniforms(this.colorProg, { Texture: 0, uBright: this.opts.bright, uContrast: this.opts.contrast, uSat: this.opts.sat, uGba: this.opts.gba ? 1 : 0 });
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // 3) Shader principal hacia la pantalla
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    const [x, y, w, h] = this.rect(W, H);
    gl.viewport(x, H - y - h, w, h);
    const filt = (this.shaderFilter || this.opts.filter) === 'linear' ? gl.LINEAR : gl.NEAREST;
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
    gl.useProgram(this.main.p);
    this.bindAttribs(this.main);
    this.setUniforms(this.main, {
      Texture: 0, TextureSize: [240, 160], InputSize: [240, 160], OutputSize: [w, h],
      FrameCount: this.frame, FrameDirection: 1,
      MVPMatrix: new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, -1, -1, 0, 1]),
    });
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
