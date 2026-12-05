/**
 * Test shim: real Three.js, but with GPU-bound classes replaced by no-ops so the
 * whole boot sequence can be executed headlessly (jsdom) in CI/sandbox.
 * Every other export (Scene, GLTFLoader, Vector3, ...) comes from the real library.
 */
import * as THREE from "../node_modules/three/build/three.module.js";

export * from "../node_modules/three/build/three.module.js";

/**
 * Görüntü çözme şimi: jsdom gerçek görsel decode edemez (Image.onload hiç
 * tetiklenmez), bu yüzden GLTFLoader'ın doku yükleyicileri sahte bir doku
 * döndürür. Böylece asıl test edilmek istenen şey — yükleme akışı, zaman
 * aşımları ve yedek planlar — gerçek kod üzerinde çalıştırılabilir.
 */
export class TextureLoader {
  constructor(manager) { this.manager = manager; this.crossOrigin = ""; this.path = ""; }
  setCrossOrigin(v) { this.crossOrigin = v; return this; }
  setPath(v) { this.path = v; return this; }
  setRequestHeader() { return this; }
  load(url, onLoad) {
    const tex = new THREE.Texture();
    tex.image = { width: 4, height: 4 };
    tex.needsUpdate = true;
    if (onLoad) setTimeout(() => onLoad(tex), 0);
    return tex;
  }
}

export class ImageLoader {
  constructor(manager) { this.manager = manager; }
  setCrossOrigin() { return this; }
  setPath() { return this; }
  setRequestHeader() { return this; }
  load(url, onLoad) {
    if (onLoad) setTimeout(() => onLoad({ width: 4, height: 4 }), 0);
    return { width: 4, height: 4 };
  }
}

export class ImageBitmapLoader {
  constructor(manager) { this.manager = manager; this.isImageBitmapLoader = true; }
  setCrossOrigin() { return this; }
  setPath() { return this; }
  setRequestHeader() { return this; }
  setOptions() { return this; }
  load(url, onLoad) {
    if (onLoad) setTimeout(() => onLoad({ width: 4, height: 4, close() {} }), 0);
    return null;
  }
}

export class WebGLRenderer {
  constructor(params = {}) {
    this.domElement = params.canvas || null;
    this.shadowMap = { enabled: false, type: 0 };
    this.toneMapping = 0;
    this.toneMappingExposure = 1;
    this.capabilities = { isWebGL2: true, getMaxAnisotropy: () => 1, maxTextureSize: 2048 };
    this.info = { render: {}, memory: {} };
    this._pixelRatio = 1;
    this.renderCount = 0;
  }
  setPixelRatio(v) { this._pixelRatio = v; }
  getPixelRatio() { return this._pixelRatio; }
  setSize() {}
  getSize(target) { return target || { width: 1280, height: 720 }; }
  setClearColor() {}
  setClearAlpha() {}
  setAnimationLoop() {}
  getContext() { return {}; }
  compile() {}
  dispose() {}
  render() { this.renderCount++; }
  setRenderTarget() {}
  clear() {}
  getViewport() { return { x: 0, y: 0, width: 1280, height: 720 }; }
}

export class PMREMGenerator {
  constructor() {}
  fromScene() { return { texture: null }; }
  compileEquirectangularShader() {}
  dispose() {}
}
