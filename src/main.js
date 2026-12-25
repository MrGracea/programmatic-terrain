// main.js —— 线性 HDR 管线：阴影贴图 → 多采样主场景 → 泛光 → ACES 合成
import { buildTerrain, SIZE, SEA, TILE_HALF, TILE_POW } from './terrain.js';
import { buildMeshes, buildScatter } from './scatter.js';
import { createCamera } from './camera.js';
import { buildHud } from './ui.js';
import { SEASONS, computeEnv } from './season.js';
import * as SH from './shaders.js';

const state = {
  seed: 2025,
  scale: 3.4,
  octaves: 5,
  amplitude: 0.85,
  fog: 0.00045,
  season: 0,       // 四季下标
  time: 0.38,      // 0 午夜 / 0.25 日出 / 0.5 正午 / 0.75 日落
  playing: false,
  timeSpeed: 0.05, // 每天多少圈每分钟
  camMode: 'fly',
  sens: 0.004,     // 鼠标灵敏度（弧度/像素），［ ］ 键调
};

// 支持 ?season=3&time=0.75 直接定位到某个季节/时刻，方便截图和演示
const params = new URLSearchParams(location.search);
if (params.has('season')) state.season = Math.min(3, Math.max(0, (+params.get('season') || 1) - 1));
if (params.has('time')) state.time = Math.min(0.999, Math.max(0, +params.get('time')));

const canvas = document.getElementById('gl-canvas');
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
if (!gl) alert("WebGL 2.0 isn't available");

gl.enable(gl.DEPTH_TEST);
gl.enable(gl.CULL_FACE);
gl.cullFace(gl.BACK);

// 显卡型号：HUD 里带一行，方便判断"是核显还是独显在跑"（浏览器默认可能挑核显）
const GPU_NAME = (() => {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const raw = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const m = String(raw).match(/(RTX|GTX)\s+[\w\s-]+|Radeon[^,()]*|Intel[^,()]*Graphics[^,()]*|Apple[^,()]*/);
  return (m ? m[0] : String(raw).slice(0, 26)).replace(/\s+/g, ' ').trim();
})();

// ---------- 着色器编译 ----------

function compileShader(type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    console.error('shader error:', log);
    throw new Error(log || 'shader compile failed');
  }
  return sh;
}

function makeProgram(vsSrc, fsSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, compileShader(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p) || 'program link failed');
  }
  return p;
}

const terrainProg = makeProgram(SH.VS_TERRAIN, SH.FS_TERRAIN);
const backdropProg = makeProgram(SH.VS_BACKDROP, SH.FS_BACKDROP);
const waterProg = makeProgram(SH.VS_WATER, SH.FS_WATER);
const objectProg = makeProgram(SH.VS_OBJECT, SH.FS_OBJECT);
const grassProg = makeProgram(SH.VS_GRASS, SH.FS_GRASS);
const skirtProg = makeProgram(SH.VS_SKIRT, SH.FS_SKIRT);
const depthProg = makeProgram(SH.VS_DEPTH, SH.FS_DEPTH);
const depthInstProg = makeProgram(SH.VS_DEPTH_INST, SH.FS_DEPTH_INST);
const brightProg = makeProgram(SH.VS_POST, SH.FS_BRIGHT);
const blurProg = makeProgram(SH.VS_POST, SH.FS_BLUR);
const aoProg = makeProgram(SH.VS_POST, SH.FS_AO);
const aoBlurProg = makeProgram(SH.VS_POST, SH.FS_AO_BLUR);
const compositeProg = makeProgram(SH.VS_POST, SH.FS_COMPOSITE);
const particleProg = makeProgram(SH.VS_PARTICLE, SH.FS_PARTICLE);

function locs(prog, names) {
  const out = {};
  for (const n of names) {
    out[n] = n[0] === 'u' ? gl.getUniformLocation(prog, n) : gl.getAttribLocation(prog, n);
  }
  return out;
}

const CLOUD_MAX = 8;

const T = locs(terrainProg, [
  'aPosition', 'aNormal', 'aInfo', 'aHorizon0', 'aHorizon1', 'aMask',
  'uView', 'uProj', 'uLightVP', 'uShadowMap', 'uShadowTexel', 'uShadowSoft', 'uDetail',
  'uCamPos', 'uSunDir', 'uSunColor', 'uAmbient', 'uFogColor', 'uFogDensity',
  'uStops[0]', 'uGrassAlt', 'uCliff', 'uPathColor', 'uSnowLine', 'uSnowAmount',
  'uMud', 'uLitter', 'uLitterColor',
  'uSkyHorizon', 'uSkyTop', 'uTileHalf', 'uTilePow', 'uReflPass', 'uBump',
  'uClouds[0]', 'uCloudCount', 'uCloudShadow',
]);
const B = locs(backdropProg, [
  'aPosition', 'uRight', 'uUp', 'uForward', 'uTanFov',
  'uTop', 'uBottom', 'uGlow', 'uStars', 'uTime', 'uSunDir', 'uSunColor',
]);
const W = locs(waterProg, [
  'aPosition', 'uView', 'uProj', 'uCamPos', 'uSunDir', 'uSunColor',
  'uSkyTop', 'uSkyHorizon', 'uFogColor', 'uWaterShallow', 'uWaterDeep', 'uFoamColor',
  'uFogDensity', 'uTime', 'uSea', 'uAmp', 'uHeightTex', 'uMapSize', 'uTileHalf', 'uTilePow',
  'uDetail', 'uIce', 'uRefl', 'uResolution',
]);
const O = locs(objectProg, [
  'aPosition', 'aNormal', 'aColor', 'aUV', 'aOffset', 'aScale', 'aRot', 'aTint',
  'uView', 'uProj', 'uLightVP', 'uShadowMap', 'uShadowTexel', 'uShadowSoft', 'uDetail',
  'uCamPos', 'uSunDir', 'uSunColor', 'uAmbient', 'uFogColor', 'uFogDensity',
  'uFoliage', 'uBodyTint', 'uSkyHorizon', 'uSkyTop', 'uSnowAmount', 'uGroundDark',
  'uClouds[0]', 'uCloudCount', 'uCloudShadow',
]);
const G = locs(grassProg, [
  'aPosition', 'aNormal', 'aColor', 'aOffset', 'aScale', 'aRot', 'aTint',
  'uView', 'uProj', 'uLightVP', 'uShadowMap', 'uShadowTexel', 'uShadowSoft', 'uTime', 'uGrassScale',
  'uGrassLean',
  'uCamPos', 'uSunDir', 'uSunColor', 'uAmbient', 'uFogColor', 'uFogDensity',
  'uGrassColor', 'uSkyHorizon', 'uSkyTop',
]);
const K = locs(skirtProg, [
  'aPosition', 'aNormal',
  'uView', 'uProj', 'uCamPos', 'uSunDir', 'uSunColor', 'uAmbient', 'uFogColor', 'uFogDensity',
  'uSnowAmount', 'uSkyTop', 'uSkyHorizon', 'uDetail',
]);
const DP = locs(depthProg, ['aPosition', 'uLightVP', 'uBump']);
const DI = locs(depthInstProg, ['aPosition', 'aUV', 'aColor', 'aOffset', 'aScale', 'aRot', 'uLightVP']);
const BR = locs(brightProg, ['aPosition', 'uScene', 'uThreshold']);
const BL = locs(blurProg, ['aPosition', 'uSource', 'uDir']);
const CP = locs(compositeProg, [
  'aPosition', 'uScene', 'uBloom', 'uAo', 'uBloomStrength', 'uVignette',
  'uExposure', 'uAoStrength', 'uTime',
]);
const AO = locs(aoProg, ['aPosition', 'uDepth', 'uProj', 'uInvProj', 'uRadius', 'uStrength']);
const AB = locs(aoBlurProg, ['aPosition', 'uSource', 'uTexel']);
const P = locs(particleProg, [
  'aPosition', 'aUV', 'aOffset', 'aScale', 'aRot', 'aTint',
  'uView', 'uProj', 'uCamRight', 'uCamUp', 'uTime', 'uFall', 'uSize',
  'uSunColor', 'uSunDir', 'uSkyTop', 'uSkyHorizon', 'uColor',
  'uCamPos', 'uFogColor', 'uFogDensity',
]);


// ---------- 静态缓冲 ----------

function makeBuffer(data, target = gl.ARRAY_BUFFER) {
  const b = gl.createBuffer();
  gl.bindBuffer(target, b);
  gl.bufferData(target, data, gl.STATIC_DRAW);
  return b;
}

const quad = makeBuffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
const waterQuad = makeBuffer(new Float32Array([
  -SIZE * 3, -SIZE * 3, -SIZE * 3, SIZE * 3, SIZE * 3, -SIZE * 3, SIZE * 3, SIZE * 3,
]));

const meshes = buildMeshes();
for (const m of Object.values(meshes)) {
  if (!m) continue;   // 某些季节没有阔叶树 / 秃枝，跳过空网格
  m.bufPos = makeBuffer(m.pos);
  m.bufNor = makeBuffer(m.nor);
  m.bufCol = makeBuffer(m.col);
  m.bufUV = makeBuffer(m.uv);
  m.bufIdx = makeBuffer(m.idx, gl.ELEMENT_ARRAY_BUFFER);
}

const bufPos = gl.createBuffer();
const bufNor = gl.createBuffer();
const bufInfo = gl.createBuffer();
const bufMask = gl.createBuffer();
const bufHz0 = gl.createBuffer();
const bufHz1 = gl.createBuffer();
const bufIdx = gl.createBuffer();
const bufSkirtPos = gl.createBuffer();
const bufSkirtNor = gl.createBuffer();
const bufSkirtIdx = gl.createBuffer();

// 实例数据缓冲：8 个 float 一组（偏移 xyz、缩放、旋转、色偏 rgb）
const instKeys = [
  'conifer', 'broadleaf', 'bare', 'rocks', 'grass', 'flowers',
  'litter', 'mounds', 'particles', 'cloud',
];
const instBuf = {};
const instCount = {};
for (const k of instKeys) {
  instBuf[k] = gl.createBuffer();
  instCount[k] = 0;
}
const cloudInst = new Float32Array(CLOUD_MAX * 8);
const cloudUniform = new Float32Array(CLOUD_MAX * 4);
let cloudCount = 0;

// 高度纹理：水面着色器靠它算水深
const heightTex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, heightTex);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

// ---------- 细节法线贴图（一次烘焙，全场景复用） ----------
// 可平铺的 fbm 高度场 → Sobel 求法线；RGB 存切线空间法线，A 存高度，
// 岩石/树皮用 A 通道扰动本色，地表用 RGB 做三平面法线扰动
function makeDetailTexture(size = 512) {
  const hash = (i, j, per) => {
    const ii = ((i % per) + per) % per;
    const jj = ((j % per) + per) % per;
    const s = Math.sin(ii * 127.1 + jj * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const vnoise = (x, y, per) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi, per);
    const b = hash(xi + 1, yi, per);
    const c = hash(xi, yi + 1, per);
    const d = hash(xi + 1, yi + 1, per);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };
  const h = new Float32Array(size * size);
  const octaves = [[4, 0.55], [8, 0.26], [16, 0.13], [32, 0.06]];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (const [per, amp] of octaves) {
        v += vnoise((x / size) * per, (y / size) * per, per) * amp;
      }
      h[y * size + x] = v;
    }
  }
  const H = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * 22.0;
      const dy = (H(x, y + 1) - H(x, y - 1)) * 22.0;
      const l = Math.hypot(dx, dy, 1) || 1;
      const i = (y * size + x) * 4;
      data[i] = ((-dx / l) * 0.5 + 0.5) * 255;
      data[i + 1] = ((-dy / l) * 0.5 + 0.5) * 255;
      data[i + 2] = ((1 / l) * 0.5 + 0.5) * 255;
      data[i + 3] = Math.min(255, h[y * size + x] * 255);
    }
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);
  return tex;
}
const detailTex = makeDetailTexture();

// ---------- 阴影贴图 ----------
// 2048² 覆盖 304 世界单位 → 0.148 米一个 texel，对一个 240 米的地块足够；
// 再往上翻倍只是把填充率翻倍，边缘并不会更实（软阴影半径本来就只有几个 texel）
const SHADOW_SIZE = 2048;
// 主场景缓冲的 MSAA 采样数。4× 的缓冲带宽是 2× 的两倍，而叶片的柔边靠 alpha-to-coverage，
// 只要 ≥2 个采样就能出层次，所以为了守住 60 fps 定在 2×；想要更干净的边缘就改回 4
const MSAA_SAMPLES = 2;
const shadowTex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, shadowTex);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE, 0,
  gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
// 硬件比较，sampler2DShadow 才能直接拿到比较结果
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
const shadowFBO = gl.createFramebuffer();
gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFBO);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowTex, 0);
gl.drawBuffers([gl.NONE]);
gl.readBuffer(gl.NONE);
gl.bindFramebuffer(gl.FRAMEBUFFER, null);

// ---------- 渲染目标（MSAA 场景 + 1/4 分辨率泛光） ----------
const rt = {
  w: 0, h: 0, bw: 0, bh: 0,
  msFBO: gl.createFramebuffer(),
  colorRB: gl.createRenderbuffer(),
  depthRB: gl.createRenderbuffer(),
  resolveFBO: gl.createFramebuffer(),
  sceneTex: gl.createTexture(),
  bloomFBO: [gl.createFramebuffer(), gl.createFramebuffer()],
  bloomTex: [gl.createTexture(), gl.createTexture()],
};

// 线性 HDR 需要半浮点渲染目标；老显卡没有浮点可渲染时退回 8 位，画面会硬一点但能跑
const HDR = gl.getExtension('EXT_color_buffer_float') ? gl.RGBA16F : gl.RGBA8;
const HDR_TYPE = HDR === gl.RGBA16F ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

// ---------- 屏幕空间 AO：半分辨率深度 + 两张 AO 缓冲 ----------
const ao = {
  w: 0, h: 0,
  depthTex: gl.createTexture(),
  depthFBO: gl.createFramebuffer(),
  tex: [gl.createTexture(), gl.createTexture()],
  fbo: [gl.createFramebuffer(), gl.createFramebuffer()],
};

// 平面倒影目标：相机按水面镜像渲半分辨率，水面按屏幕坐标采回来。
// alpha 为 0 的像素表示"这里没画到东西"，水面会退回解析天空
const refl = {
  w: 0, h: 0,
  fbo: gl.createFramebuffer(),
  tex: gl.createTexture(),
  depthRB: gl.createRenderbuffer(),
};

function setupTargets(w, h) {
  const samples = Math.min(MSAA_SAMPLES, gl.getParameter(gl.MAX_SAMPLES) || 1);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.msFBO);
  gl.bindRenderbuffer(gl.RENDERBUFFER, rt.colorRB);
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, HDR, w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rt.colorRB);
  gl.bindRenderbuffer(gl.RENDERBUFFER, rt.depthRB);
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rt.depthRB);

  gl.bindTexture(gl.TEXTURE_2D, rt.sceneTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, HDR, w, h, 0, gl.RGBA, HDR_TYPE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.resolveFBO);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt.sceneTex, 0);

  const bw = Math.max(1, w >> 2);
  const bh = Math.max(1, h >> 2);
  for (let i = 0; i < 2; i++) {
    gl.bindTexture(gl.TEXTURE_2D, rt.bloomTex[i]);
    gl.texImage2D(gl.TEXTURE_2D, 0, HDR, bw, bh, 0, gl.RGBA, HDR_TYPE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.bloomFBO[i]);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt.bloomTex[i], 0);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  rt.w = w;
  rt.h = h;
  rt.bw = bw;
  rt.bh = bh;

  // AO 用半分辨率：它只需要低频的接触阴影，代价减到四分之一
  const aw = Math.max(1, w >> 1);
  const ah = Math.max(1, h >> 1);
  gl.bindTexture(gl.TEXTURE_2D, ao.depthTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, aw, ah, 0,
    gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, ao.depthFBO);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, ao.depthTex, 0);
  gl.drawBuffers([gl.NONE]);
  for (let i = 0; i < 2; i++) {
    gl.bindTexture(gl.TEXTURE_2D, ao.tex[i]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, aw, ah, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, ao.fbo[i]);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ao.tex[i], 0);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  ao.w = aw;
  ao.h = ah;

  // 倒影缓冲：半分辨率就够，水面本来就会被波纹打散
  const rw = Math.max(1, w >> 1);
  const rh = Math.max(1, h >> 1);
  gl.bindTexture(gl.TEXTURE_2D, refl.tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, HDR, rw, rh, 0, gl.RGBA, HDR_TYPE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, refl.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, refl.tex, 0);
  gl.bindRenderbuffer(gl.RENDERBUFFER, refl.depthRB);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, rw, rh);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, refl.depthRB);
  // 第一帧水面还没等到倒影，先清成透明，水面会退回解析天空而不是采样到垃圾值
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  refl.w = rw;
  refl.h = rh;
}

// ---------- 地形与撒点 ----------

let terrain = null;
let scatter = null;
let dirty = true;
const stopBuffer = new Float32Array(15);

function uploadTerrain() {
  terrain = buildTerrain(state);

  gl.bindBuffer(gl.ARRAY_BUFFER, bufPos);
  gl.bufferData(gl.ARRAY_BUFFER, terrain.positions, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufNor);
  gl.bufferData(gl.ARRAY_BUFFER, terrain.normals, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufInfo);
  gl.bufferData(gl.ARRAY_BUFFER, terrain.info, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufMask);
  gl.bufferData(gl.ARRAY_BUFFER, terrain.masks, gl.DYNAMIC_DRAW);

  // horizon 8 个值拆成两个 vec4 属性
  const count = terrain.vertexCount;
  const hz0 = new Float32Array(count * 4);
  const hz1 = new Float32Array(count * 4);
  for (let v = 0; v < count; v++) {
    for (let b = 0; b < 8; b++) {
      const val = terrain.horizon[v * 8 + b];
      if (b < 4) hz0[v * 4 + b] = val;
      else hz1[v * 4 + b - 4] = val;
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, bufHz0);
  gl.bufferData(gl.ARRAY_BUFFER, hz0, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufHz1);
  gl.bufferData(gl.ARRAY_BUFFER, hz1, gl.DYNAMIC_DRAW);

  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufIdx);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, terrain.indices, gl.DYNAMIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, bufSkirtPos);
  gl.bufferData(gl.ARRAY_BUFFER, terrain.skirt.positions, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufSkirtNor);
  gl.bufferData(gl.ARRAY_BUFFER, terrain.skirt.normals, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufSkirtIdx);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, terrain.skirt.indices, gl.STATIC_DRAW);

  gl.bindTexture(gl.TEXTURE_2D, heightTex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, terrain.count, terrain.count, 0, gl.RED, gl.FLOAT, terrain.heights);

  uploadScatter();
  if (cam.ground !== terrain.heightAt) cam.ground = terrain.heightAt;
}

// 季节换了要重新撒点：树、草、落叶、雪堆、粒子都跟着季节重新分布
function uploadScatter() {
  scatter = buildScatter(terrain, state.seed, state.season);
  for (const key of instKeys) {
    if (key === 'cloud') continue;
    const arr = scatter[key];
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf[key]);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
    instCount[key] = arr.length / 8;
  }
}

const cam = createCamera(canvas);

// ?cam=x,y,z,tx,ty,tz 直接摆机位，方便截图和演示某块细节
if (params.has('cam')) {
  const p = params.get('cam').split(',').map(Number);
  if (p.length === 6 && p.every(Number.isFinite)) {
    cam.pos = [p[0], p[1], p[2]];
    const d = normalize(subtract(vec3(p[3], p[4], p[5]), cam.pos));
    cam.yaw = Math.atan2(d[0], d[2]);
    cam.pitch = Math.asin(d[1]);
  }
}

let elapsed = 0;

// 渲染分辨率自适应：上限按设备像素比（但不超过 1.75），实际再乘一个 0.55–1 的比例，
// 帧时间超标就往下调一档，稳住了再试探着升回去（见文件末尾的 frame()）
const MAX_DPR = 1.75;
let renderScale = 1.0;
let frameIndex = 0;
let lastClientW = 0;
let lastClientH = 0;

function resize() {
  // 窗口（CSS 尺寸）真的变了才重新给满分辨率机会；渲染比例自己变化不算
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  if (cw !== lastClientW || ch !== lastClientH) {
    lastClientW = cw;
    lastClientH = ch;
    renderScale = 1.0;
    scaleCap = 1.0;
  }
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR) * renderScale;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return canvas.width / canvas.height;
}

// divisor 是按属性槽位记的，不是按程序记的——每次绑定都要显式写回来，
// 否则上一次实例化绘制留下的 divisor=1 会让后面的顶点属性变成按实例取值
function attrib(loc, size, buffer, stride = 0, offset = 0) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribDivisor(loc, 0);
}

function bindInstances(progLocs, buffer) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const stride = 8 * 4;
  gl.vertexAttribPointer(progLocs.aOffset, 3, gl.FLOAT, false, stride, 0);
  gl.vertexAttribPointer(progLocs.aScale, 1, gl.FLOAT, false, stride, 12);
  gl.vertexAttribPointer(progLocs.aRot, 1, gl.FLOAT, false, stride, 16);
  gl.enableVertexAttribArray(progLocs.aOffset);
  gl.enableVertexAttribArray(progLocs.aScale);
  gl.enableVertexAttribArray(progLocs.aRot);
  gl.vertexAttribDivisor(progLocs.aOffset, 1);
  gl.vertexAttribDivisor(progLocs.aScale, 1);
  gl.vertexAttribDivisor(progLocs.aRot, 1);
  if (progLocs.aTint !== undefined && progLocs.aTint >= 0) {
    gl.vertexAttribPointer(progLocs.aTint, 3, gl.FLOAT, false, stride, 20);
    gl.enableVertexAttribArray(progLocs.aTint);
    gl.vertexAttribDivisor(progLocs.aTint, 1);
  }
}

function drawMesh(progLocs, mesh, withColor) {
  attrib(progLocs.aPosition, 3, mesh.bufPos);
  if (progLocs.aNormal >= 0) attrib(progLocs.aNormal, 3, mesh.bufNor);
  if (withColor && progLocs.aColor >= 0) attrib(progLocs.aColor, 4, mesh.bufCol);
  // 叶片的 uv 在阴影通道里也要用，阴影才能抠出叶隙
  if (progLocs.aUV !== undefined && progLocs.aUV >= 0) attrib(progLocs.aUV, 3, mesh.bufUV);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.bufIdx);
}

// 太阳方向的正交光矩阵：把整块地形罩住
const LIGHT_R = 386;            // 世界 720 米：2048² 阴影图覆盖 ±386 米，一格约 0.38 米
// 地表微起伏的幅度（世界单位）。草与碎石都按原始高度落，所以别太大
const BUMP = 0.50;
function lightMatrix(sunDir) {
  const d = normalize(vec3(sunDir[0], Math.max(sunDir[1], 0.05), sunDir[2]));
  const center = vec3(0, 6, 0);
  const eye = add(center, scale(900, d));
  const up = Math.abs(d[1]) > 0.94 ? vec3(0, 0, 1) : vec3(0, 1, 0);
  const view = lookAt(eye, center, up);
  const proj = ortho(-LIGHT_R, LIGHT_R, -LIGHT_R, LIGHT_R, 300, 1500);
  return mult(proj, view);
}

// 海平面比地形大得多：地形到 352 米就沉到水里，海要一直铺到 1400 米，边界只剩水天一线
const WATER_HALF = 1400;
const WATER_POW = 2.6;

// ---- 视锥剔除：把 viewProj 拆成 6 个平面，逐块判 AABB ----
function frustumPlanes(m) {
  return [
    [m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]],   // 左
    [m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]],   // 右
    [m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]],   // 下
    [m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]],   // 上
    [m[2] + m[3], m[6] + m[7], m[10] + m[11], m[14] + m[15]],  // 近
    [m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]],  // 远
  ];
}
function aabbVisible(planes, min, max) {
  for (let p = 0; p < 6; p++) {
    const pl = planes[p];
    const x = pl[0] >= 0 ? max[0] : min[0];
    const y = pl[1] >= 0 ? max[1] : min[1];
    const z = pl[2] >= 0 ? max[2] : min[2];
    if (pl[0] * x + pl[1] * y + pl[2] * z + pl[3] < 0) return false;
  }
  return true;
}
// 地形按 3×3 分块绘制：一块能被看见才提交，视野里通常只画 3~5 块
function drawTerrainTiles(vp) {
  const planes = frustumPlanes(vp);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufIdx);
  for (const t of terrain.tiles) {
    if (!aabbVisible(planes, t.min, t.max)) continue;
    gl.drawElements(gl.TRIANGLES, t.count, gl.UNSIGNED_INT, t.offset);
  }
}

// 云绕地块慢慢转；位置同时喂给实例和着色器里的投影阴影
function updateClouds(list, time) {
  cloudCount = Math.min(CLOUD_MAX, list.length);
  for (let i = 0; i < cloudCount; i++) {
    const c = list[i];
    const a = c.a + time * c.speed;
    const x = Math.cos(a) * c.radius;
    const z = Math.sin(a) * c.radius;
    const y = c.y + Math.sin(time * 0.55 + c.a * 2.0) * 1.8;
    cloudInst[i * 8] = x;
    cloudInst[i * 8 + 1] = y;
    cloudInst[i * 8 + 2] = z;
    cloudInst[i * 8 + 3] = c.scale;
    cloudInst[i * 8 + 4] = a * 0.8;
    cloudInst[i * 8 + 5] = 1;
    cloudInst[i * 8 + 6] = 1;
    cloudInst[i * 8 + 7] = 1;
    cloudUniform[i * 4] = x;
    cloudUniform[i * 4 + 1] = y;
    cloudUniform[i * 4 + 2] = z;
    cloudUniform[i * 4 + 3] = c.scale * 2.1;
  }
}

function render(aspect) {
  if (rt.w !== canvas.width || rt.h !== canvas.height) setupTargets(canvas.width, canvas.height);

  // 每帧把固定状态重设一遍：倒影通道现在可能被跳过，不能让上一帧的状态漏到这一帧
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(true);
  gl.enable(gl.CULL_FACE);
  // 降分辨率之后倒影改成隔帧更新：水面本来就慢一帧，再慢一帧几乎看不出来
  const skipRefl = renderScale < 0.95 && (frameIndex & 1) === 1;

  const season = SEASONS[state.season];
  const env = computeEnv(season, state.time);
  const shape = season.shape;
  const si = state.season;
  // 雾也跟着季节走：夏天热雾更浓，冬天冷雾压得低
  const fogDensity = state.fog * shape.haze;
  // 当前季节的树网格：几何随季节换，不是同一个模型换颜色
  const coniferMesh = meshes['conifer' + si];
  const broadleafMesh = meshes['broadleaf' + si];
  const bareMesh = meshes['bare' + si];
  const solidMeshes = [['conifer', coniferMesh]];
  if (broadleafMesh) solidMeshes.push(['broadleaf', broadleafMesh]);
  if (bareMesh) solidMeshes.push(['bare', bareMesh]);
  solidMeshes.push(['rocks', meshes.rock]);
  const view = cam.view();
  const proj = cam.projection(aspect);
  const fwd = cam.forward();
  const right = normalize(cross(fwd, vec3(0, 1, 0)));
  const up = cross(right, fwd);
  const tanHalf = Math.tan(radians(26));
  const lightVP = lightMatrix(env.sunDir);
  updateClouds(scatter.clouds, elapsed);
  // 云的投影会随太阳高度变淡，太重就成了一块脏斑
  const cloudShadow = clamp01(env.sunDir[1] * 2.2) * 0.28;

  // ---- 1. 阴影贴图：只有地形与树石进来，草太细，放大后全是噪点 ----
  gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFBO);
  gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.disable(gl.CULL_FACE);
  gl.useProgram(depthProg);
  gl.uniformMatrix4fv(DP.uLightVP, false, flatten(lightVP));
  gl.uniform1f(DP.uBump, BUMP);
  attrib(DP.aPosition, 3, bufPos);
  drawTerrainTiles(flatten(lightVP));

  gl.useProgram(depthInstProg);
  gl.uniformMatrix4fv(DI.uLightVP, false, flatten(lightVP));
  for (const [key, mesh] of solidMeshes) {
    if (!mesh || instCount[key] === 0) continue;
    drawMesh(DI, mesh, true);
    bindInstances(DI, instBuf[key], instCount[key]);
    gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0, instCount[key]);
  }
  gl.vertexAttribDivisor(DI.aOffset, 0);
  gl.vertexAttribDivisor(DI.aScale, 0);
  gl.vertexAttribDivisor(DI.aRot, 0);
  gl.enable(gl.CULL_FACE);

  // ---- 2. 主场景 ----
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.msFBO);
  gl.viewport(0, 0, rt.w, rt.h);
  gl.clearColor(0.72, 0.76, 0.82, 1);   // 线性空间的浅灰蓝，被背景盖住，只作边缘兜底
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, shadowTex);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, detailTex);
  gl.activeTexture(gl.TEXTURE0);

  // 背景
  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);
  gl.useProgram(backdropProg);
  gl.uniform3fv(B.uRight, right);
  gl.uniform3fv(B.uUp, up);
  gl.uniform3fv(B.uForward, fwd);
  gl.uniform2f(B.uTanFov, tanHalf * aspect, tanHalf);
  gl.uniform3fv(B.uTop, env.backdropTop);
  gl.uniform3fv(B.uBottom, env.backdropBottom);
  gl.uniform3fv(B.uGlow, env.skyHorizon);
  gl.uniform3fv(B.uSunDir, env.sunDir);
  gl.uniform3fv(B.uSunColor, env.sunColor);
  gl.uniform1f(B.uStars, env.stars);
  gl.uniform1f(B.uTime, elapsed);
  attrib(B.aPosition, 2, quad);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.depthMask(true);
  gl.enable(gl.DEPTH_TEST);

  // 地形
  for (let i = 0; i < 5; i++) stopBuffer.set(season.stops[i], i * 3);
  gl.useProgram(terrainProg);
  gl.uniformMatrix4fv(T.uView, false, flatten(view));
  gl.uniformMatrix4fv(T.uProj, false, flatten(proj));
  gl.uniformMatrix4fv(T.uLightVP, false, flatten(lightVP));
  gl.uniform1i(T.uShadowMap, 1);
  gl.uniform1f(T.uShadowTexel, 1 / SHADOW_SIZE);
  gl.uniform1f(T.uShadowSoft, 2.4);
  gl.uniform1i(T.uDetail, 2);
  gl.uniform3fv(T.uCamPos, cam.pos);
  gl.uniform3fv(T.uSunDir, env.sunDir);
  gl.uniform3fv(T.uSunColor, env.sunColor);
  gl.uniform3fv(T.uAmbient, env.ambient);
  gl.uniform3fv(T.uFogColor, env.fogColor);
  gl.uniform1f(T.uFogDensity, fogDensity);
  gl.uniform3fv(T['uStops[0]'], stopBuffer);
  gl.uniform3fv(T.uGrassAlt, season.grassAlt);
  gl.uniform3fv(T.uCliff, season.cliff);
  gl.uniform3fv(T.uPathColor, season.path);
  gl.uniform1f(T.uSnowLine, season.snowLine);
  gl.uniform1f(T.uSnowAmount, season.snowAmount);
  gl.uniform1f(T.uMud, shape.mud);
  gl.uniform1f(T.uLitter, shape.litter);
  gl.uniform3fv(T.uLitterColor, season.groundLitter);
  gl.uniform3fv(T.uSkyHorizon, env.ambientHorizon);
  gl.uniform3fv(T.uSkyTop, env.ambientSky);
  gl.uniform1f(T.uTileHalf, TILE_HALF);
  gl.uniform1f(T.uTilePow, TILE_POW);
  gl.uniform4fv(T['uClouds[0]'], cloudUniform);
  gl.uniform1i(T.uCloudCount, cloudCount);
  gl.uniform1f(T.uCloudShadow, cloudShadow);
  gl.uniform1f(T.uReflPass, 0);
  gl.uniform1f(T.uBump, BUMP);

  attrib(T.aPosition, 3, bufPos);
  attrib(T.aNormal, 3, bufNor);
  attrib(T.aInfo, 3, bufInfo);
  attrib(T.aHorizon0, 4, bufHz0);
  attrib(T.aHorizon1, 4, bufHz1);
  attrib(T.aMask, 2, bufMask);
  drawTerrainTiles(flatten(mult(proj, view)));

  // 模型侧壁
  gl.useProgram(skirtProg);
  gl.uniformMatrix4fv(K.uView, false, flatten(view));
  gl.uniformMatrix4fv(K.uProj, false, flatten(proj));
  gl.uniform3fv(K.uCamPos, cam.pos);
  gl.uniform3fv(K.uSunDir, env.sunDir);
  gl.uniform3fv(K.uSunColor, env.sunColor);
  gl.uniform3fv(K.uAmbient, env.ambient);
  gl.uniform3fv(K.uFogColor, env.fogColor);
  gl.uniform1f(K.uFogDensity, fogDensity);
  gl.uniform1f(K.uSnowAmount, season.snowAmount);
  gl.uniform3fv(K.uSkyHorizon, env.ambientHorizon);
  gl.uniform3fv(K.uSkyTop, env.ambientSky);
  gl.uniform1i(K.uDetail, 2);
  gl.disable(gl.CULL_FACE);
  attrib(K.aPosition, 3, bufSkirtPos);
  attrib(K.aNormal, 3, bufSkirtNor);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufSkirtIdx);
  gl.drawElements(gl.TRIANGLES, terrain.skirt.indexCount, gl.UNSIGNED_SHORT, 0);
  gl.enable(gl.CULL_FACE);

  // 水面
  gl.useProgram(waterProg);
  gl.uniformMatrix4fv(W.uView, false, flatten(view));
  gl.uniformMatrix4fv(W.uProj, false, flatten(proj));
  gl.uniform3fv(W.uCamPos, cam.pos);
  gl.uniform3fv(W.uSunDir, env.sunDir);
  gl.uniform3fv(W.uSunColor, env.sunColor);
  gl.uniform3fv(W.uSkyTop, env.skyTop);
  gl.uniform3fv(W.uSkyHorizon, env.skyHorizon);
  gl.uniform3fv(W.uFogColor, env.fogColor);
  gl.uniform3fv(W.uWaterShallow, env.waterShallow);
  gl.uniform3fv(W.uWaterDeep, env.waterDeep);
  gl.uniform3fv(W.uFoamColor, season.foam);
  gl.uniform1f(W.uFogDensity, fogDensity);
  gl.uniform1f(W.uIce, shape.ice);
  gl.uniform1f(W.uTime, elapsed);
  gl.uniform1f(W.uSea, SEA);
  gl.uniform1f(W.uAmp, terrain.amp);
  gl.uniform1f(W.uMapSize, SIZE);
  gl.uniform1f(W.uTileHalf, WATER_HALF);
  gl.uniform1f(W.uTilePow, WATER_POW);
  gl.uniform1i(W.uHeightTex, 0);
  gl.uniform1i(W.uDetail, 2);
  // 倒影来自上一个完整帧：平面倒影本来就是一帧的延迟，肉眼看不出来，
  // 换来的是不必把整个场景画两遍再排序
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(gl.TEXTURE_2D, refl.tex);
  gl.uniform1i(W.uRefl, 4);
  gl.uniform2f(W.uResolution, rt.w, rt.h);
  gl.activeTexture(gl.TEXTURE0);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, heightTex);
  attrib(W.aPosition, 2, waterQuad);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.activeTexture(gl.TEXTURE1);

  // 树 / 石 / 花 / 落叶
  gl.useProgram(objectProg);
  gl.uniformMatrix4fv(O.uView, false, flatten(view));
  gl.uniformMatrix4fv(O.uProj, false, flatten(proj));
  gl.uniformMatrix4fv(O.uLightVP, false, flatten(lightVP));
  gl.uniform1i(O.uShadowMap, 1);
  gl.uniform1f(O.uShadowTexel, 1 / SHADOW_SIZE);
  gl.uniform1f(O.uShadowSoft, 3.0);
  gl.uniform1i(O.uDetail, 2);
  gl.uniform3fv(O.uCamPos, cam.pos);
  gl.uniform3fv(O.uSunDir, env.sunDir);
  gl.uniform3fv(O.uSunColor, env.sunColor);
  gl.uniform3fv(O.uAmbient, env.ambient);
  gl.uniform3fv(O.uFogColor, env.fogColor);
  gl.uniform1f(O.uFogDensity, fogDensity);
  gl.uniform3fv(O.uSkyHorizon, env.ambientHorizon);
  gl.uniform3fv(O.uSkyTop, env.ambientSky);
  gl.uniform1f(O.uSnowAmount, season.snowAmount);
  gl.uniform4fv(O['uClouds[0]'], cloudUniform);
  gl.uniform1i(O.uCloudCount, cloudCount);
  gl.uniform1f(O.uCloudShadow, cloudShadow);

  gl.disable(gl.CULL_FACE);   // 低面数网格为了省事没统一绕序，关掉剔除
  // 叶片用 alpha 覆盖率配合 4x MSAA，叶子边缘不会被切成一格格的硬边
  gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
  const draws = [['conifer', coniferMesh, season.conifer, season.bodyTint, 0.20]];
  if (broadleafMesh) draws.push(['broadleaf', broadleafMesh, season.treeAlt, season.bodyTint, 0.20]);
  if (bareMesh) draws.push(['bare', bareMesh, season.treeAlt, season.bodyTint, 0.12]);
  draws.push(['rocks', meshes.rock, season.rock, season.rock, 0.28]);
  if (season.flowerAmount > 0) draws.push(['flowers', meshes.flower, season.flower, season.flower, 0.16]);
  if (instCount.litter > 0) draws.push(['litter', meshes.litter, season.groundLitter, season.groundLitter, 0.0]);
  if (instCount.mounds > 0) draws.push(['mounds', meshes.mound, [1, 1, 1], [0.94, 0.97, 1.0], 0.0]);
  for (const [key, mesh, foliage, body, dark] of draws) {
    if (instCount[key] === 0) continue;
    gl.uniform3fv(O.uFoliage, foliage);
    gl.uniform3fv(O.uBodyTint, body);
    gl.uniform1f(O.uGroundDark, dark);
    drawMesh(O, mesh, true);
    bindInstances(O, instBuf[key], instCount[key]);
    gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0, instCount[key]);
  }

  // 云：走同一套着色，但环境光抬高、直射压低，云才软得像棉花而不是石头
  if (cloudCount > 0) {
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf.cloud);
    gl.bufferData(gl.ARRAY_BUFFER, cloudInst, gl.DYNAMIC_DRAW);
    gl.uniform3fv(O.uFoliage, [1, 1, 1]);
    gl.uniform3fv(O.uBodyTint, env.cloudColor);
    gl.uniform3fv(O.uAmbient, [
      env.ambient[0] * 1.75, env.ambient[1] * 1.75, env.ambient[2] * 1.75,
    ]);
    gl.uniform3fv(O.uSkyTop, [
      env.ambientSky[0] * 1.5, env.ambientSky[1] * 1.5, env.ambientSky[2] * 1.55,
    ]);
    gl.uniform3fv(O.uSunColor, [
      env.sunColor[0] * 0.85, env.sunColor[1] * 0.85, env.sunColor[2] * 0.85,
    ]);
    gl.uniform1f(O.uGroundDark, 0.0);
    gl.uniform1f(O.uSnowAmount, 0.0);
    drawMesh(O, meshes.cloud, true);
    bindInstances(O, instBuf.cloud, cloudCount);
    gl.drawElementsInstanced(gl.TRIANGLES, meshes.cloud.indexCount, gl.UNSIGNED_SHORT, 0, cloudCount);
  }
  gl.enable(gl.CULL_FACE);
  gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);

  // 草
  if (instCount.grass > 0) {
    gl.useProgram(grassProg);
    gl.uniformMatrix4fv(G.uView, false, flatten(view));
    gl.uniformMatrix4fv(G.uProj, false, flatten(proj));
    gl.uniformMatrix4fv(G.uLightVP, false, flatten(lightVP));
    gl.uniform1i(G.uShadowMap, 1);
    gl.uniform1f(G.uShadowTexel, 1 / SHADOW_SIZE);
    gl.uniform1f(G.uShadowSoft, 2.8);
    gl.uniform1f(G.uTime, elapsed);
    gl.uniform1f(G.uGrassScale, season.grassHeight * shape.grass.height);
    gl.uniform1f(G.uGrassLean, shape.grass.lean);
    gl.uniform3fv(G.uCamPos, cam.pos);
    gl.uniform3fv(G.uSunDir, env.sunDir);
    gl.uniform3fv(G.uSunColor, env.sunColor);
    gl.uniform3fv(G.uAmbient, env.ambient);
    gl.uniform3fv(G.uFogColor, env.fogColor);
    gl.uniform1f(G.uFogDensity, fogDensity);
    // 草色由地形草色推出来，冬天再压一层冷灰
    gl.uniform3fv(G.uGrassColor, season.grassAlt);
    gl.uniform3fv(G.uSkyHorizon, env.ambientHorizon);
    gl.uniform3fv(G.uSkyTop, env.ambientSky);
    gl.disable(gl.CULL_FACE);
    drawMesh(G, meshes.grass, true);
    bindInstances(G, instBuf.grass, instCount.grass);
    gl.drawElementsInstanced(gl.TRIANGLES, meshes.grass.indexCount, gl.UNSIGNED_SHORT, 0, instCount.grass);
    gl.enable(gl.CULL_FACE);
  }

  // 飘落粒子：春花瓣 / 秋落叶 / 冬雪。一整季一次 draw call
  if (shape.particle !== 'none' && instCount.particles > 0) {
    const pMesh = shape.particle === 'petal' ? meshes.petal
      : shape.particle === 'leaf' ? meshes.leafFall : meshes.snowflake;
    const pColor = shape.particle === 'petal' ? season.flower
      : shape.particle === 'leaf' ? season.treeAlt : [0.95, 0.97, 1.0];
    gl.useProgram(particleProg);
    gl.uniformMatrix4fv(P.uView, false, flatten(view));
    gl.uniformMatrix4fv(P.uProj, false, flatten(proj));
    gl.uniform3fv(P.uCamRight, right);
    gl.uniform3fv(P.uCamUp, up);
    gl.uniform1f(P.uTime, elapsed);
    gl.uniform1f(P.uFall, shape.particle === 'snow' ? 1.6 : 1.0);
    // 花瓣/落叶/雪花都很小，粒子一大就成了满屏便利贴
    gl.uniform1f(P.uSize, shape.particle === 'snow' ? 0.10 : 0.20);
    gl.uniform3fv(P.uSunColor, env.sunColor);
    gl.uniform3fv(P.uSunDir, env.sunDir);
    gl.uniform3fv(P.uSkyTop, env.ambientSky);
    gl.uniform3fv(P.uSkyHorizon, env.ambientHorizon);
    gl.uniform3fv(P.uColor, pColor);
    gl.uniform3fv(P.uCamPos, cam.pos);
    gl.uniform3fv(P.uFogColor, env.fogColor);
    gl.uniform1f(P.uFogDensity, fogDensity);
    // 半透明粒子：叠在场景上，不写深度
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    drawMesh(P, pMesh, false);
    bindInstances(P, instBuf.particles, instCount.particles);
    gl.drawElementsInstanced(gl.TRIANGLES, pMesh.indexCount, gl.UNSIGNED_SHORT, 0, instCount.particles);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
  }

  // 实例属性 divisor 复位，别影响地形那几套顶点属性
  for (const L of [O, G, P]) {
    for (const k of ['aOffset', 'aScale', 'aRot', 'aTint']) {
      if (L[k] !== undefined && L[k] >= 0) gl.vertexAttribDivisor(L[k], 0);
    }
  }

  // ---- 3. 解析 MSAA ----
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rt.msFBO);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, rt.resolveFBO);
  gl.blitFramebuffer(0, 0, rt.w, rt.h, 0, 0, rt.w, rt.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);

  // ---- 3.5 屏幕空间 AO：半分辨率深度 → 半球抽样 → 帐篷模糊 ----
  gl.bindFramebuffer(gl.FRAMEBUFFER, ao.depthFBO);
  gl.viewport(0, 0, ao.w, ao.h);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.disable(gl.CULL_FACE);
  const viewProj = mult(proj, view);
  gl.useProgram(depthProg);
  gl.uniformMatrix4fv(DP.uLightVP, false, flatten(viewProj));
  gl.uniform1f(DP.uBump, BUMP);
  attrib(DP.aPosition, 3, bufPos);
  drawTerrainTiles(flatten(viewProj));
  gl.useProgram(depthInstProg);
  gl.uniformMatrix4fv(DI.uLightVP, false, flatten(viewProj));
  for (const [key, mesh] of [...solidMeshes, ['flowers', meshes.flower],
                             ['litter', meshes.litter], ['mounds', meshes.mound]]) {
    if (!mesh || instCount[key] === 0) continue;
    drawMesh(DI, mesh, true);
    bindInstances(DI, instBuf[key], instCount[key]);
    gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0, instCount[key]);
  }
  gl.vertexAttribDivisor(DI.aOffset, 0);
  gl.vertexAttribDivisor(DI.aScale, 0);
  gl.vertexAttribDivisor(DI.aRot, 0);
  gl.enable(gl.CULL_FACE);

  gl.disable(gl.DEPTH_TEST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, ao.fbo[0]);
  gl.useProgram(aoProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, ao.depthTex);
  gl.uniform1i(AO.uDepth, 0);
  gl.uniformMatrix4fv(AO.uProj, false, flatten(proj));
  gl.uniformMatrix4fv(AO.uInvProj, false, flatten(inverse(proj)));
  gl.uniform1f(AO.uRadius, 2.8);
  gl.uniform1f(AO.uStrength, 1.25);
  attrib(AO.aPosition, 2, quad);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  gl.bindFramebuffer(gl.FRAMEBUFFER, ao.fbo[1]);
  gl.useProgram(aoBlurProg);
  gl.bindTexture(gl.TEXTURE_2D, ao.tex[0]);
  gl.uniform1i(AB.uSource, 0);
  gl.uniform2f(AB.uTexel, 1 / ao.w, 1 / ao.h);
  attrib(AB.aPosition, 2, quad);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // ---- 4. 泛光：亮部 → 横模糊 → 纵模糊 ----
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.bloomFBO[0]);
  gl.viewport(0, 0, rt.bw, rt.bh);
  gl.useProgram(brightProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rt.sceneTex);
  gl.uniform1i(BR.uScene, 0);
  gl.uniform1f(BR.uThreshold, 1.05);   // 线性空间的阈值：只有真正的高光才泛
  attrib(BR.aPosition, 2, quad);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  gl.useProgram(blurProg);
  gl.uniform1i(BL.uSource, 0);
  attrib(BL.aPosition, 2, quad);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.bloomFBO[1]);
  gl.bindTexture(gl.TEXTURE_2D, rt.bloomTex[0]);
  gl.uniform2f(BL.uDir, 1 / rt.bw, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.bloomFBO[0]);
  gl.bindTexture(gl.TEXTURE_2D, rt.bloomTex[1]);
  gl.uniform2f(BL.uDir, 0, 1 / rt.bh);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // ---- 5. 合成到屏幕 ----
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.useProgram(compositeProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rt.sceneTex);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, rt.bloomTex[0]);
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, ao.tex[1]);
  gl.uniform1i(CP.uScene, 0);
  gl.uniform1i(CP.uBloom, 1);
  gl.uniform1i(CP.uAo, 3);
  gl.uniform1f(CP.uBloomStrength, 0.22);
  gl.uniform1f(CP.uVignette, 0.30);
  gl.uniform1f(CP.uAoStrength, 1.0);
  gl.uniform1f(CP.uExposure, env.exposure);
  gl.uniform1f(CP.uTime, elapsed);
  attrib(CP.aPosition, 2, quad);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // ---- 6. 平面倒影：把本帧场景按水面镜像渲到半分辨率缓冲，供下一帧水面采样 ----
  // 只画地形与树石；水面以下的地形在片元里裁掉，否则河床会翻到水面上
  if (!skipRefl) {
    const MIRROR = mat4();
    MIRROR[1][1] = -1.0;
    const reflView = mult(view, MIRROR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, refl.fbo);
    gl.viewport(0, 0, refl.w, refl.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.CULL_FACE);   // 镜像后三角形绕序翻转，剔除会把地形整块剔掉
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, shadowTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, detailTex);
    gl.activeTexture(gl.TEXTURE0);

    gl.useProgram(terrainProg);
    gl.uniformMatrix4fv(T.uView, false, flatten(reflView));
    gl.uniform1f(T.uReflPass, 1);
    attrib(T.aPosition, 3, bufPos);
    attrib(T.aNormal, 3, bufNor);
    attrib(T.aInfo, 3, bufInfo);
    attrib(T.aHorizon0, 4, bufHz0);
    attrib(T.aHorizon1, 4, bufHz1);
    attrib(T.aMask, 2, bufMask);
    drawTerrainTiles(flatten(mult(proj, reflView)));

    gl.useProgram(objectProg);
    gl.uniformMatrix4fv(O.uView, false, flatten(reflView));
    // 云那段改过环境光，渲倒影前要改回来
    gl.uniform3fv(O.uAmbient, env.ambient);
    gl.uniform3fv(O.uSkyTop, env.ambientSky);
    gl.uniform3fv(O.uSunColor, env.sunColor);
    gl.uniform1f(O.uSnowAmount, season.snowAmount);
    for (const [key, mesh, foliage, body, dark] of draws) {
      if (instCount[key] === 0) continue;
      gl.uniform3fv(O.uFoliage, foliage);
      gl.uniform3fv(O.uBodyTint, body);
      gl.uniform1f(O.uGroundDark, dark);
      drawMesh(O, mesh, true);
      bindInstances(O, instBuf[key], instCount[key]);
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0, instCount[key]);
    }
    for (const k of ['aOffset', 'aScale', 'aRot', 'aTint']) {
      if (O[k] !== undefined && O[k] >= 0) gl.vertexAttribDivisor(O[k], 0);
    }
    gl.enable(gl.CULL_FACE);
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.activeTexture(gl.TEXTURE0);
  gl.enable(gl.DEPTH_TEST);
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

let regenTimer = 0;
let instDirty = false;
const hud = buildHud(document.getElementById('hud'), state, {
  onRegen: () => {
    clearTimeout(regenTimer);
    regenTimer = setTimeout(() => { dirty = true; }, 130);
  },
  onChange: () => hud.sync(),
  onCamera: (mode) => cam.setMode(mode),
  // 鼠标灵敏度：［ ］ 键在 0.0008–0.02 之间按 1.15 倍步进
  onSens: (v) => cam.setSens(v),
  // 换季只重撒物件，地形不用重建
  onSeason: () => { instDirty = true; },
});

hud.sync();
// 浏览器拒绝指针锁定时（iframe 预览、策略限制）给一句提示，剩下的拖拽照样能用
cam.onLockError = () => hud.notice('浏览器拒绝了指针锁定：按住左键拖动也能转向，建议换 Chrome / Edge 直接打开页面');

let last = performance.now();
// 性能采样窗口：24 帧（约 0.4 秒）结算一次，据此调 renderScale
let perfAcc = 0;
let perfFrames = 0;
let slowStreak = 0;     // 连续多少个窗口偏慢：要连着两窗都慢才降档，别被一次卡顿带偏
let scaleCap = 1.0;     // 学到的"能跑顺"比例上限：只往下压，不无脑往上探
let lastScaleAt = 0;
let lastShrinkAt = 0;   // 上次降档的时间：长时间不再掉帧就把上限慢慢放松回去

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  elapsed += dt;
  frameIndex++;
  if (state.playing) {
    state.time = (state.time + dt * state.timeSpeed) % 1;
    hud.syncEnv();
  }
  cam.update(dt);
  // 重建几何那一帧要花上百毫秒，这种帧不能算进性能窗口，否则会被误判成"机器跑不动"
  const rebuilt = dirty || instDirty;
  if (dirty) {
    uploadTerrain();
    dirty = false;
    instDirty = false;
  } else if (instDirty) {
    uploadScatter();
    instDirty = false;
  }
  render(resize());

  // ---- 渲染分辨率自适应：帧时间超标就降一档分辨率，稳住了再小步升回去 ----
  // 后台标签页的 rAF 会被浏览器节流（帧时间被放大到 50ms 上限），这种样本必须丢掉，
  // 否则切到别的标签页再回来，分辨率就被永久压低了
  if (rebuilt || document.hidden) {
    perfAcc = 0;
    perfFrames = 0;
    slowStreak = 0;
  } else {
    perfAcc += dt;
    perfFrames++;
    if (perfFrames >= 24) {
      const avg = perfAcc / perfFrames;
      if (avg > 0.024) {
        slowStreak++;
        // 连着两个窗口都掉到 40 fps 以下才算"真的跑不动"，这时把这一档记成上限再降 8%
        if (slowStreak >= 2) {
          scaleCap = Math.min(scaleCap, renderScale);
          if (renderScale > 0.55 && now - lastScaleAt > 900) {
            renderScale = Math.max(0.55, renderScale - 0.08);
            lastScaleAt = now;
            lastShrinkAt = now;
          }
        }
      } else {
        slowStreak = 0;
        // 20 秒没再掉帧（比如关掉了另一个同样在渲染的标签页），把上限慢慢松开
        if (scaleCap < 1 && now - lastShrinkAt > 20000) scaleCap = Math.min(1, scaleCap + 0.05);
        if (avg < 0.0185 && renderScale < scaleCap && now - lastScaleAt > 1800) {
          renderScale = Math.min(scaleCap, renderScale + 0.04);
          lastScaleAt = now;
        }
      }
      hud.setPerf(
        `${Math.round(1 / Math.max(avg, 0.001))} fps · 渲染 ${Math.round(renderScale * 100)}%` +
        ` · ${canvas.width}×${canvas.height} · ${GPU_NAME}`
      );
      perfAcc = 0;
      perfFrames = 0;
    }
  }

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
