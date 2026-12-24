// Which form the ground photos may have on this chip. Asking for an extension is not enough: in Apple's iPhone simulator compressed pictures end up in the wrong level of an array texture.
// So a small one is sent the way stream.js sends them, in bands of rows, and read back. What does not come back right is not used; plain 16-bit pictures always work and take four times the memory.
const N = 32, LAYERS = 2, LEVELS = 6;
// One 4x4 block of a single colour, 5 bits a channel
const block = { bc1: ([r, g, b]) => { const c = r << 11 | (g << 1 | g >> 4) << 5 | b; return [c & 255, c >> 8, c & 255, c >> 8, 0, 0, 0, 0]; }, etc1: ([r, g, b]) => [r << 3, g << 3, b << 3, 2, 0, 0, 0, 0] };
const colour = (layer, level, row) => [(3 + 9 * layer + 5 * level) % 31, (4 + 7 * row) % 31, (28 + 26 * level - 5 * layer) % 31];

function works(gl, codec, format, linear) {
  const T = gl.TEXTURE_2D_ARRAY, t = gl.createTexture(), made = []; let good = true; for (let i = 0; i < 9 && gl.getError(); i++);        // an old error is no answer about this form
  try {
    gl.bindTexture(T, t); gl.texStorage3D(T, LEVELS, format, N, N, LAYERS); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST]]) gl.texParameteri(T, k, v);
    for (let layer = 0; layer < LAYERS; layer++) for (let level = 0; level < LEVELS; level++) { const n = N >> level, blocks = Math.max(1, n >> 2), band = level ? blocks : 4;
      for (let row = 0; row < blocks; row += band) { const d = new Uint8Array(band * blocks * 8); for (let y = 0; y < band; y++) for (let x = 0; x < blocks; x++) d.set(block[codec](colour(layer, level, row + y)), (y * blocks + x) * 8); gl.compressedTexSubImage3D(T, level, 0, row * 4, layer, n, Math.min(n - row * 4, band * 4), 1, format, d); } }
    const shader = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); made.push(() => gl.deleteShader(s)); return s; }, p = gl.createProgram(); made.push(() => gl.deleteProgram(p));
    gl.attachShader(p, shader(gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }'));
    // Every pixel of the small picture is one question: which layer, level and row it asks for
    const ask = []; for (let layer = 0; layer < LAYERS; layer++) for (let level = 0; level < LEVELS; level++) for (let row = 0; row < Math.max(1, N >> level >> 2); row++) ask.push([layer, level, row]);
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, `#version 300 es\nprecision highp float; precision highp int; precision highp sampler2DArray; uniform sampler2DArray u; const ivec3 ASK[${ask.length}] = ivec3[](${ask.map(a => `ivec3(${a})`)}); out vec4 o;
void main() { ivec3 a = ASK[int(gl_FragCoord.x)]; vec3 c = texelFetch(u, ivec3(0, a.z * 4, a.x), a.y).rgb; o = vec4(${linear ? 'mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c))' : 'c'}, 1.0); }`)); gl.linkProgram(p); gl.useProgram(p); gl.uniform1i(gl.getUniformLocation(p, 'u'), 0);
    const out = gl.createTexture(), f = gl.createFramebuffer(), v = gl.createVertexArray(), px = new Uint8Array(ask.length * 4); made.push(() => { gl.deleteTexture(out); gl.deleteFramebuffer(f); gl.deleteVertexArray(v); });
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, out); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, ask.length, 1); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(T, t); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
    gl.bindVertexArray(v); gl.viewport(0, 0, ask.length, 1); for (const k of [gl.BLEND, gl.DEPTH_TEST, gl.SCISSOR_TEST, gl.CULL_FACE, gl.STENCIL_TEST]) gl.disable(k); gl.colorMask(true, true, true, true); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, ask.length, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    ask.forEach((a, i) => { if (colour(...a).some((c, k) => Math.abs((c << 3 | c >> 2) - px[4 * i + k]) > 8)) good = false; }); if (gl.getError()) good = false;
  } catch { good = false; }
  gl.deleteTexture(t); for (const f of made) f(); return good && !gl.isContextLost();
}

// -> {codec, format, srgb}. srgb 1: the shader has to undo the sRGB curve itself. Asked once for each chip; the first time the page waits for the answer, so ask before the chip has much to do.
const known = new WeakMap();
export function photoForm(renderer) {
  const gl = renderer.getContext(); if (known.has(gl)) return known.get(gl); const s3 = gl.getExtension('WEBGL_compressed_texture_s3tc_srgb'), s3l = gl.getExtension('WEBGL_compressed_texture_s3tc'), etc = gl.getExtension('WEBGL_compressed_texture_etc');
  const ways = [s3 && ['bc1', s3.COMPRESSED_SRGB_S3TC_DXT1_EXT, 0], !s3 && s3l && ['bc1', s3l.COMPRESSED_RGB_S3TC_DXT1_EXT, 1], etc && ['etc1', etc.COMPRESSED_SRGB8_ETC2, 0]].filter(Boolean); let found = ['rgb565', gl.RGB565, 1];
  for (const w of ways) if (works(gl, w[0], w[1], !w[2])) { found = w; break; } renderer.resetState(); const form = { codec: found[0], format: found[1], srgb: found[2] }; known.set(gl, form); return form;
}
