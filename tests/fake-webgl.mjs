/**
 * jsdom için sahte WebGL bağlamı.
 * Amaç: gerçek WebGL olmadan (sandbox/CI) Three.js WebGLRenderer'ın
 * kurulabilmesini sağlamak; böylece DAĞITILAN dosya uçtan uca test edilebilir.
 * Çizim yapmaz, sadece GL API çağrılarını yutar.
 */
const GL_ENUM = 0x1000;

function makeShaderPrecision() {
  return { rangeMin: 127, rangeMax: 127, precision: 23 };
}

export function installFakeWebGL(window) {
  const base = {
    canvas: null,
    drawingBufferWidth: 1280,
    drawingBufferHeight: 720,
    getContextAttributes: () => ({ alpha: true, antialias: true, depth: true, stencil: true }),
    isContextLost: () => false,
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getParameter: (p) => {
      if (p === 0x0d33) return 4096; // MAX_TEXTURE_SIZE
      if (p === 0x851c) return 4096; // MAX_CUBE_MAP_TEXTURE_SIZE
      if (p === 0x8b4d) return 16; // MAX_VERTEX_UNIFORM_VECTORS
      if (p === 0x8b4c) return 16;
      if (p === 0x8b49) return 32; // MAX_FRAGMENT_UNIFORM_VECTORS
      if (p === 0x8869) return 16; // MAX_VERTEX_ATTRIBS
      if (p === 0x8dfb || p === 0x8dfc || p === 0x8dfd) return 32;
      if (p === 0x84e8) return 4096; // MAX_RENDERBUFFER_SIZE
      if (p === 0x0b21) return 10; // line width
      if (p === 0x1f02) return "WebGL 2.0 (fake)"; // VERSION
      if (p === 0x8b8c) return "fake"; // SHADING_LANGUAGE_VERSION
      if (p === 0x1f00) return "fake"; // VENDOR
      if (p === 0x1f01) return "fake"; // RENDERER
      if (p === 0x0ba2 || p === 0x0c10) return new Int32Array([0, 0, 1280, 720]);
      if (p === 0x8ca6) return new Int32Array([0]);
      return 0;
    },
    getShaderPrecisionFormat: makeShaderPrecision,
    getProgramParameter: () => true,
    getShaderParameter: () => true,
    getProgramInfoLog: () => "",
    getShaderInfoLog: () => "",
    getError: () => 0,
    checkFramebufferStatus: () => 0x8cd5,
    getUniformLocation: () => ({}),
    getAttribLocation: () => 0,
    getActiveAttrib: () => ({ name: "position", size: 1, type: GL_ENUM }),
    getActiveUniform: () => ({ name: "u", size: 1, type: GL_ENUM }),
    getAttachedShaders: () => [],
    getInternalformatParameter: () => new Int32Array([4]),
    getUniform: () => 0,
    getBufferParameter: () => 0,
    getFramebufferAttachmentParameter: () => 0,
    getRenderbufferParameter: () => 0,
    getTexParameter: () => 0,
    getVertexAttrib: () => 0,
    readPixels: () => {},
    isEnabled: () => false,
  };
  const handler = {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === "symbol") return undefined;
      // Sabitler ve diğer bilinmeyen üyeler: çağrılabilir no-op / sayı
      if (/^[A-Z0-9_]+$/.test(prop)) return GL_ENUM;
      const fn = () => ({});
      target[prop] = fn;
      return fn;
    },
  };
  const gl = new Proxy(base, handler);

  const origGetContext = window.HTMLCanvasElement.prototype.getContext;
  window.HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === "webgl2" || type === "webgl" || type === "experimental-webgl") {
      base.canvas = this;
      return gl;
    }
    return origGetContext.call(this, type, attrs);
  };
  window.WebGLRenderingContext = function () {};
  window.WebGL2RenderingContext = function () {};
}
