// shaders.js —— 全部 GLSL 集中在这里，公共的噪声/阴影/光照/雾块被多个程序复用
// 整条管线在线性空间算：调色板在 season.js 里已转成线性，最后在 composite 做 ACES + sRGB

// ---------- 公共块 ----------

// 值噪声：便宜够用，地表斑驳与细节贴图都用它
const NOISE = `
float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm3(vec2 p) {
  return vnoise(p) * 0.58 + vnoise(p * 2.13) * 0.28 + vnoise(p * 4.37) * 0.14;
}
`;

// 叶形遮罩：kind 0 = 阔叶（圆尖叶），1 = 针叶束（细长带锯齿）
// 有符号距离版给 SAMPLE_ALPHA_TO_COVERAGE 用，边缘才不是硬锯齿
const LEAF = `
float leafShape(vec2 uv, float kind) {
  vec2 p = uv * 2.0 - 1.0;
  float wob = hash21(floor(uv * 26.0)) * 0.10;
  if (kind > 0.5) {
    // 针叶束：细长的一条
    float w = 0.30 * (1.0 - abs(p.y) * 0.55) + wob;
    return min(w - abs(p.x), 0.96 - abs(p.y));
  }
  // 阔叶：中间宽、两头收尖。之前是个近乎填满卡片的菱形，
  // 近看就是一块块绿纸板——叶形收窄之后轮廓才像叶子
  float w = 0.84 * (1.0 - p.y * p.y * 0.94) + wob;
  return min(w - abs(p.x), 0.95 - abs(p.y));
}
float leafAlpha(vec2 uv, float kind) {
  return step(0.0, leafShape(uv, kind));
}
float leafCoverage(vec2 uv, float kind) {
  return smoothstep(0.0, 0.22, leafShape(uv, kind));
}
`;

// 阴影：16 抽样旋转泊松 + 法线偏置。软边是"光照复杂"的第一步
const SHADOW = `
uniform highp sampler2DShadow uShadowMap;
uniform float uShadowTexel;
uniform float uShadowSoft;
uniform vec3 uSunDir;

const vec2 POISSON[16] = vec2[](
  vec2(-0.94201624, -0.39906216), vec2(0.94558609, -0.76890725),
  vec2(-0.09418410, -0.92938870), vec2(0.34495938, 0.29387760),
  vec2(-0.91588581, 0.45771432), vec2(-0.81544232, -0.87912464),
  vec2(-0.38277543, 0.27676845), vec2(0.97484398, 0.75648379),
  vec2(0.44323325, -0.97511554), vec2(0.53742981, -0.47373420),
  vec2(-0.26496911, -0.41893023), vec2(0.79197514, 0.19090188),
  vec2(-0.24188840, 0.99706507), vec2(-0.81409955, 0.91437590),
  vec2(0.19984126, 0.78641367), vec2(0.14383161, -0.14100790)
);

float sunShadow(vec4 lightCoord, vec3 N) {
  vec3 sc = lightCoord.xyz / lightCoord.w;
  sc = sc * 0.5 + 0.5;          // 正交投影出来是 -1..1，比较采样要 0..1
  if (sc.x < 0.002 || sc.x > 0.998 || sc.y < 0.002 || sc.y > 0.998 || sc.z > 1.0) return 1.0;
  float ndl = max(dot(N, uSunDir), 0.0);
  float bias = uShadowTexel * (0.8 + 2.6 * (1.0 - ndl));
  float a = hash21(gl_FragCoord.xy) * 6.2831853;
  float s = sin(a);
  float c = cos(a);
  float sum = 0.0;
  for (int i = 0; i < 16; i++) {
    vec2 o = POISSON[i];
    vec2 r = vec2(o.x * c - o.y * s, o.x * s + o.y * c) * uShadowTexel * uShadowSoft;
    sum += texture(uShadowMap, vec3(sc.xy + r, sc.z - bias));
  }
  return sum / 16.0;
}
`;

// 光照：GGX 高光 + 半球环境光。没有高光和半球补光，画面就永远停在插画底色
const LIGHTING = `
const float PI = 3.14159265;

float D_GGX(float ndh, float a) {
  float a2 = a * a;
  float d = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d + 1e-5);
}
float V_SmithGGX(float ndv, float ndl, float a) {
  float k = a * 0.5;
  return 0.25 / ((ndv * (1.0 - k) + k) * (ndl * (1.0 - k) + k) + 1e-4);
}
vec3 specGGX(vec3 N, vec3 V, vec3 L, float rough) {
  float ndl = max(dot(N, L), 0.0);
  float ndv = max(dot(N, V), 1e-4);
  vec3 H = normalize(V + L);
  float ndh = max(dot(N, H), 0.0);
  float vdh = max(dot(V, H), 0.0);
  float F = 0.04 + 0.96 * pow(1.0 - vdh, 5.0);
  float a = max(rough * rough, 0.002);
  return vec3(D_GGX(ndh, a) * V_SmithGGX(ndv, ndl, a) * F * ndl);
}

// 半球环境光：朝上是天顶色，朝下掺地面反弹的暖色，物体才不像飘在纸上
vec3 skyAmbient(vec3 N, vec3 skyTop, vec3 skyHorizon) {
  float up = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 ground = skyHorizon * vec3(0.58, 0.54, 0.46);
  return mix(ground, mix(skyHorizon, skyTop, pow(up, 1.35)), smoothstep(0.0, 1.0, up));
}
`;

// 雾：高度雾 + 空气透视，远处退进雾色，山顶保持清爽
const FOG = `
uniform vec3 uCamPos;
uniform vec3 uFogColor;
uniform float uFogDensity;

vec3 applyFog(vec3 color, vec3 wp) {
  float d = length(wp - uCamPos);
  float thin = 1.15 - clamp(wp.y * 0.018, 0.0, 0.72);
  float f = 1.0 - exp(-uFogDensity * d * thin);
  return mix(color, uFogColor, clamp(f, 0.0, 0.94));
}
`;

// 云的投影：把云心沿太阳方向打到地面，纯二维距离场，比阴影贴图干净
const CLOUD_SHADOW = `
uniform vec4 uClouds[8];
uniform int uCloudCount;
uniform float uCloudShadow;

float cloudShadow(vec3 p) {
  if (uCloudCount == 0) return 0.0;
  float s = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= uCloudCount) break;
    vec3 c = uClouds[i].xyz;
    vec2 proj = c.xz - uSunDir.xz * (c.y / max(uSunDir.y, 0.2));
    s = max(s, 1.0 - smoothstep(uClouds[i].w * 0.35, uClouds[i].w, length(p.xz - proj)));
  }
  return s * uCloudShadow;
}
`;

// 三平面细节法线：陡壁和缓坡都能吃到贴图起伏，而不是只有平地上有花纹
const DETAIL = `
uniform highp sampler2D uDetail;

vec3 detailNormal(vec3 N, vec3 wp, float amount) {
  vec3 w = pow(abs(N), vec3(3.0));
  w /= max(w.x + w.y + w.z, 1e-4);
  vec3 nA = texture(uDetail, wp.zy * 0.34).xyz * 2.0 - 1.0;
  vec3 nB = texture(uDetail, wp.xz * 0.34).xyz * 2.0 - 1.0;
  vec3 nC = texture(uDetail, wp.xy * 0.34).xyz * 2.0 - 1.0;
  vec3 pX = vec3(0.0, nA.y, nA.x);
  vec3 pY = vec3(nB.x, 0.0, nB.y);
  vec3 pZ = vec3(nC.x, nC.y, 0.0);
  return normalize(N + (pX * w.x + pY * w.y + pZ * w.z) * amount);
}

// 树皮/岩石的表面色扰动：低频斑块 + 高频颗粒，低模也能看出材质
vec3 detailAlbedo(vec3 albedo, vec3 wp) {
  float a = texture(uDetail, wp.xz * 0.11 + wp.y * 0.07).a;
  float b = texture(uDetail, wp.zy * 0.45).a;
  albedo *= 0.78 + a * 0.30 + b * 0.16;
  return albedo;
}
`;

// 地表微起伏：0.75 单位一格的高度场本身是光滑的，全是圆滚滚的黏土坡。
// 顶点上再叠一层 0.3–2.5 单位的花岗纹理起伏，山才有手捏过的坑洼
const TERRAIN_BUMP = `
uniform float uBump;

float terrainBump(vec2 p, float y) {
  float h = vnoise(p * 0.40) * 0.46
          + vnoise(p * 1.03) * 0.28
          + vnoise(p * 2.60) * 0.16
          + vnoise(p * 5.70) * 0.10;
  // 靠近水面时收掉：岸线不能被顶出锯齿
  return (h - 0.5) * uBump * smoothstep(0.15, 1.2, y);
}

// 位移后的法线：直接用差分求梯度，比只改颜色有效得多
vec3 bumpNormal(vec3 N, vec2 p, float y, float amt) {
  const float e = 0.55;
  float dx = terrainBump(p + vec2(e, 0.0), y) - terrainBump(p - vec2(e, 0.0), y);
  float dz = terrainBump(p + vec2(0.0, e), y) - terrainBump(p - vec2(0.0, e), y);
  return normalize(N + vec3(-dx, 0.0, -dz) * (amt / (2.0 * e)));
}
`;

// ---------- 地形 ----------

export const VS_TERRAIN = `#version 300 es
in vec3 aPosition;
in vec3 aNormal;
in vec3 aInfo;
in vec4 aHorizon0;
in vec4 aHorizon1;
in vec2 aMask;
uniform mat4 uView;
uniform mat4 uProj;
uniform mat4 uLightVP;
out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vInfo;
out vec4 vHorizon0;
out vec4 vHorizon1;
out vec2 vMask;
out vec4 vLightCoord;

${NOISE}
${TERRAIN_BUMP}

void main() {
  vec3 p = aPosition;
  p.y += terrainBump(p.xz, p.y);
  vec3 n = bumpNormal(aNormal, p.xz, p.y, 1.0);
  vWorldPos = p;
  vNormal = n;
  vInfo = aInfo;
  vHorizon0 = aHorizon0;
  vHorizon1 = aHorizon1;
  vMask = aMask;
  // 沿法线推出一点进光空间，压掉阴影痤疮
  vLightCoord = uLightVP * vec4(p + n * 0.28, 1.0);
  gl_Position = uProj * uView * vec4(p, 1.0);
}
`;

export const FS_TERRAIN = `#version 300 es
precision highp float;
precision highp sampler2DShadow;

in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vInfo;
in vec4 vHorizon0;
in vec4 vHorizon1;
in vec2 vMask;
in vec4 vLightCoord;

uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uStops[5];
uniform vec3 uGrassAlt;
uniform vec3 uCliff;
uniform vec3 uPathColor;
uniform float uSnowLine;
uniform float uSnowAmount;
uniform float uMud;
uniform float uLitter;
uniform vec3 uLitterColor;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform float uTileHalf;
uniform float uTilePow;
uniform float uReflPass;
out vec4 fColor;

${NOISE}
${SHADOW}
${LIGHTING}
${FOG}
${CLOUD_SHADOW}
${DETAIL}

void main() {
  // 倒影通道里把水面以下的部分裁掉：河床镜像过来会翻到水面上方
  if (uReflPass > 0.5 && vWorldPos.y < 0.03) discard;
  // 裁成圆角方块，像摆在桌上的一块地形模型
  vec2 tp = abs(vWorldPos.xz) / uTileHalf;
  if (pow(tp.x, uTilePow) + pow(tp.y, uTilePow) > 1.0) discard;

  float h = vInfo.x;
  float steep = vInfo.y;
  float moist = vMask.y;

  float hb[8] = float[8](vHorizon0.x, vHorizon0.y, vHorizon0.z, vHorizon0.w,
                         vHorizon1.x, vHorizon1.y, vHorizon1.z, vHorizon1.w);
  float occ = 0.0;
  for (int i = 0; i < 8; i++) occ += sin(hb[i]);
  float ao = clamp(1.0 - occ * 0.125 * 1.35, 0.28, 1.0);
  ao = mix(1.0, ao, 0.88);

  // 三个频率的地表斑驳：大块色调差 + 中频草丛 + 高频颗粒
  float m1 = fbm3(vWorldPos.xz * 0.032);
  float m2 = vnoise(vWorldPos.xz * 0.19);
  float m3 = vnoise(vWorldPos.xz * 0.92);
  // 更低频的一层：整片地貌的干湿分区，不然整块地是一个绿色
  float big = fbm3(vWorldPos.xz * 0.011);

  vec3 grass = mix(uStops[2], uGrassAlt, smoothstep(0.30, 0.74, m1 + m2 * 0.18));
  // 草丛成片：同一块草地上要有明显深浅分区，否则就是一张纯色纸
  grass = mix(grass * 0.74, grass * 1.14, smoothstep(0.22, 0.78, m1 * 0.8 + m3 * 0.45));
  // 干黄的一坡 / 阴湿偏冷的一坡：同一画面里要有两种绿
  grass = mix(grass, grass * vec3(1.26, 1.08, 0.62), smoothstep(0.46, 0.88, big) * 0.60);
  grass = mix(grass, grass * vec3(0.68, 0.84, 0.76), smoothstep(0.54, 0.22, big) * 0.55);
  grass = mix(grass, grass * vec3(0.78, 0.93, 0.76), moist * 0.7);

  float rockMask = smoothstep(0.56, 0.96, steep + (m2 - 0.5) * 0.18);
  float line = mix(uSnowLine, 0.16, uSnowAmount);
  float sn = smoothstep(line, line + 0.09,
                        h + (1.0 - steep) * 0.07 - steep * 0.80 * uSnowAmount + (m1 - 0.5) * 0.10);

  // 岩石：两种石色交错 + 层理，别把整面山都涂成一片冷灰
  vec3 rockCol = uStops[3] * (0.94 + m2 * 0.12);
  rockCol = mix(rockCol, uCliff * (1.04 + m3 * 0.10), smoothstep(0.42, 0.86, m1));
  rockCol *= 0.84 + 0.26 * smoothstep(0.30, 0.70, fract(h * 26.0 + m1 * 2.4));

  vec3 albedo = uStops[1];
  albedo = mix(albedo, grass, smoothstep(0.300, 0.336, h + (m2 - 0.5) * 0.014));
  albedo = mix(albedo, rockCol, rockMask);
  albedo = mix(albedo, uCliff * (0.92 + m3 * 0.14), smoothstep(0.80, 1.0, steep) * 0.45);
  albedo *= 0.80 + m2 * 0.26 + m3 * 0.16;
  // 高频草屑颗粒：没有这层，草地就是一块塑料板（别太强，会变成噪点）
  float speck = vnoise(vWorldPos.xz * 4.3) * 0.6 + vnoise(vWorldPos.xz * 11.0) * 0.4;
  albedo *= 0.90 + speck * 0.26;
  // 被压倒的草叶走向：两个方向拉长的噪声相乘，草地上有刷痕
  float blade = vnoise(vec2(vWorldPos.x * 6.0, vWorldPos.z * 1.7))
              * vnoise(vec2(vWorldPos.x * 1.7, vWorldPos.z * 6.0));
  albedo *= 0.88 + blade * 0.26 * (1.0 - rockMask);
  albedo = mix(albedo, albedo * vec3(1.14, 1.06, 0.88), smoothstep(0.52, 0.95, m1) * 0.55);

  // 小路：边缘被噪声咬碎，像被踩出来的土路
  float pm = smoothstep(0.40, 0.66, vMask.x + (m2 - 0.5) * 0.20);
  albedo = mix(albedo, uPathColor * (0.92 + m3 * 0.12), pm * 0.92);
  albedo = mix(albedo, uStops[4] * (0.96 + m2 * 0.05), sn);

  // 雪面：顺风向的条纹 + 细颗粒，不然雪地就是一块白板
  float sas = vnoise(vec2(vWorldPos.x * 0.42, vWorldPos.z * 1.35)) * 0.60
            + vnoise(vec2(vWorldPos.x * 1.60, vWorldPos.z * 0.70)) * 0.40;
  albedo = mix(albedo, albedo * (0.74 + sas * 0.46), sn);
  float texA = texture(uDetail, vWorldPos.xz * 0.62).a;
  albedo *= 1.0 + (texA - 0.5) * 0.30 * (1.0 - sn);

  // 粗糙度：草/土路最哑，岩石中等，雪微亮，河边湿泥和浅滩压得很低
  float wet = clamp(moist * 0.75 + (1.0 - smoothstep(0.300, 0.40, h)) * 0.75, 0.0, 1.0);
  float rough = mix(0.95, 0.55, rockMask);
  rough = mix(rough, 0.72, pm * 0.55);
  rough = mix(rough, 0.42, sn);
  rough = mix(rough, 0.16, wet * (1.0 - sn) * 0.85);
  albedo *= mix(1.0, 0.80, wet * (1.0 - sn) * 0.6);   // 湿的地方本色更暗

  float detailAmt = mix(mix(1.25, 1.55, rockMask), 0.35, sn) * mix(1.0, 0.7, pm);

  // 秋季落叶层：成片而不是整片刷橙，草还露出一些
  float litterMask = smoothstep(0.42, 0.88,
      fbm3(vWorldPos.xz * 0.055) + m2 * 0.14) * uLitter * (1.0 - sn) * (1.0 - rockMask);
  albedo = mix(albedo, uLitterColor * (0.66 + m2 * 0.32 + m3 * 0.14), litterMask * 0.66);
  rough = mix(rough, 0.84, litterMask * 0.6);

  // 春季河岸湿泥：贴着水线的一圈土被泡得发暗，边缘才有"刚化冻"的感觉
  float mudMask = wet * uMud;
  albedo = mix(albedo, albedo * vec3(0.48, 0.42, 0.36), mudMask * 0.62);
  rough = mix(rough, 0.26, mudMask * 0.55);
  detailAmt = mix(detailAmt, 1.45, mudMask * 0.4);

  vec3 N = detailNormal(normalize(vNormal), vWorldPos, detailAmt);
  // 再叠一层更细的起伏（约 0.4 单位），近景才不是一块磨平的表皮
  N = detailNormal(N, vWorldPos * 2.7, detailAmt * 0.55 * (1.0 - rockMask * 0.5));

  // 草地高频起伏：草叶层面的法线扰动，靠近时地表不是一张纸
  if (sn < 0.5 && rockMask < 0.7) {
    vec2 q = vWorldPos.xz;
    float g1 = vnoise(vec2(q.x * 5.2, q.y * 1.7));
    float g2 = vnoise(vec2(q.x * 5.2 + 4.0, q.y * 1.7 + 3.0));
    N = normalize(N + vec3((g1 - g2) * 0.34, 0.0, (g2 - g1) * 0.34)
      * (1.0 - sn) * (1.0 - rockMask) * (1.0 - pm));
  }

  // 雪面风痕：沿一个方向拉长的噪声脊，雪地才不是一块白纸
  if (sn > 0.01) {
    vec2 sp = vWorldPos.xz;
    float r1 = vnoise(vec2(sp.x * 0.55, sp.y * 1.75));
    float r2 = vnoise(vec2(sp.x * 0.55 + 3.0, sp.y * 1.75 + 2.0));
    N = normalize(N + vec3((r1 - r2) * 0.40, 0.0, (r2 - r1) * 0.22) * sn);
  }

  vec3 V = normalize(uCamPos - vWorldPos);
  float sh = sunShadow(vLightCoord, N) * (1.0 - cloudShadow(vWorldPos) * 0.55);
  float ndl = dot(N, uSunDir);
  // 包裹漫反射：粗糙地面掠射角也不至于死黑，但不要包太多，否则明暗全被抹平
  float wrapDiff = clamp((ndl + 0.12) / 1.12, 0.0, 1.0);

  vec3 direct = uSunColor * (albedo * wrapDiff * sh);
  // 高光只给岩石和雪：草皮与土路上糊一层白高光，整片地就成了塑料
  float specAmt = mix(0.06, 1.0, rockMask);
  specAmt = mix(specAmt, 0.55, sn);
  specAmt *= mix(1.0, 0.30, pm);
  direct += uSunColor * specGGX(N, V, uSunDir, rough) * sh * specAmt;

  float aoUse = mix(ao, 1.0, sn * 0.45);
  vec3 ambient = skyAmbient(N, uSkyTop, uSkyHorizon) * aoUse;
  vec3 color = direct + albedo * (ambient + uAmbient * aoUse * 0.30);

  // 雪面的次表面：背光处也透出一点冷色，不是一块死白
  color += albedo * uSunColor * sn * pow(1.0 - abs(ndl), 3.0) * 0.10;
  // 掠射角的天空反射，岸边才有层次
  color += skyAmbient(V, uSkyTop, uSkyHorizon) * pow(1.0 - abs(dot(N, V)), 4.0) * 0.10 * aoUse;

  fColor = vec4(applyFog(color, vWorldPos), 1.0);
}
`;

// ---------- 底座侧壁：土层剖面 ----------

export const VS_SKIRT = `#version 300 es
in vec3 aPosition;
in vec3 aNormal;
uniform mat4 uView;
uniform mat4 uProj;
out vec3 vNormal;
out vec3 vWorldPos;
void main() {
  vNormal = aNormal;
  vWorldPos = aPosition;
  gl_Position = uProj * uView * vec4(aPosition, 1.0);
}
`;

export const FS_SKIRT = `#version 300 es
precision highp float;

in vec3 vNormal;
in vec3 vWorldPos;

uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uSunDir;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform float uSnowAmount;
out vec4 fColor;

${NOISE}
${LIGHTING}
${FOG}
${DETAIL}

void main() {
  float y = vWorldPos.y;
  float wob = vnoise(vec2(vWorldPos.x + vWorldPos.z, y * 0.05) * 0.9) * 3.2;
  float yy = y + wob;

  // 剖面：表土 / 心土 / 岩层
  vec3 top = vec3(0.190, 0.115, 0.060);
  vec3 mid = vec3(0.330, 0.185, 0.086);
  vec3 rock = vec3(0.230, 0.215, 0.200);
  vec3 c = mix(top, mid, smoothstep(-1.0, -9.0, yy));
  c = mix(c, rock, smoothstep(-14.0, -34.0, yy));
  float band = smoothstep(0.42, 0.52, fract(yy * 0.075)) - smoothstep(0.52, 0.62, fract(yy * 0.075));
  c *= 1.0 - band * 0.16;
  c *= 0.80 + vnoise(vec2(vWorldPos.x * 0.4, yy * 0.4)) * 0.36;
  c *= mix(0.50, 1.0, smoothstep(-84.0, -26.0, yy));

  vec3 N = detailNormal(normalize(vNormal), vWorldPos, 0.7);
  vec3 V = normalize(uCamPos - vWorldPos);
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 color = c * (uSunColor * (0.25 + 0.75 * ndl) + skyAmbient(N, uSkyTop, uSkyHorizon) * 0.8);
  color += uSunColor * specGGX(N, V, uSunDir, 0.75) * 0.25;
  color = mix(color, vec3(0.62, 0.70, 0.80), smoothstep(-1.0, 1.5, yy) * uSnowAmount * 0.8);
  fColor = vec4(applyFog(color, vWorldPos), 1.0);
}
`;

// ---------- 树 / 石 / 花 / 落叶 / 云 ----------

export const VS_OBJECT = `#version 300 es
in vec3 aPosition;
in vec3 aNormal;
in vec4 aColor;     // rgb 明暗色偏 + w 材质掩码（1 = 叶片）
in vec3 aUV;        // (u, v, 叶形种类)
in vec3 aOffset;
in float aScale;
in float aRot;
in vec3 aTint;
uniform mat4 uView;
uniform mat4 uProj;
uniform mat4 uLightVP;
out vec3 vNormal;
out vec4 vColor;
out vec3 vUV;
out vec3 vTint;
out vec3 vWorldPos;
out float vLocalY;
out vec4 vLightCoord;
void main() {
  float s = sin(aRot);
  float c = cos(aRot);
  vec3 p = aPosition * aScale;
  vec3 rp = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
  vec3 n = aNormal;
  vec3 rn = vec3(n.x * c - n.z * s, n.y, n.x * s + n.z * c);
  vWorldPos = rp + aOffset;
  vLocalY = p.y;
  vNormal = rn;
  vColor = aColor;
  vUV = aUV;
  vTint = aTint;
  vLightCoord = uLightVP * vec4(vWorldPos + rn * aScale * 0.10, 1.0);
  gl_Position = uProj * uView * vec4(vWorldPos, 1.0);
}
`;

export const FS_OBJECT = `#version 300 es
precision highp float;
precision highp sampler2DShadow;

in vec3 vNormal;
in vec4 vColor;
in vec3 vUV;
in vec3 vTint;
in vec3 vWorldPos;
in float vLocalY;
in vec4 vLightCoord;

uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uFoliage;
uniform vec3 uBodyTint;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform float uSnowAmount;
uniform float uGroundDark;
out vec4 fColor;

${NOISE}
${LEAF}
${SHADOW}
${LIGHTING}
${FOG}
${CLOUD_SHADOW}
${DETAIL}

void main() {
  bool leaf = vColor.w > 0.5;
  // 叶片是薄片：alpha 交给 MSAA 覆盖率，轮廓比硬 discard 柔和得多
  float cover = 1.0;
  if (leaf) {
    cover = leafCoverage(vUV.xy, vUV.z);
    if (cover < 0.02) discard;
  }

  vec3 N = normalize(vNormal);
  if (leaf && !gl_FrontFacing) N = -N;

  vec3 albedo = vColor.rgb * mix(uBodyTint, uFoliage, vColor.w) * vTint;
  float rough = mix(0.62, 0.78, vColor.w);
  if (!leaf) albedo = detailAlbedo(albedo, vWorldPos);

  // 树冠/石顶挂雪，只看朝向
  float sn = smoothstep(0.10, 0.55, N.y) * uSnowAmount;
  sn = max(sn, step(0.62, N.y) * uSnowAmount * 0.9);
  albedo = mix(albedo, vec3(0.82, 0.88, 0.95), sn * 0.9);
  rough = mix(rough, 0.45, sn);

  if (!leaf) N = detailNormal(N, vWorldPos, 0.75);

  vec3 V = normalize(uCamPos - vWorldPos);
  float sh = sunShadow(vLightCoord, N) * (1.0 - cloudShadow(vWorldPos) * 0.5);
  float ndl = dot(N, uSunDir);
  float wrapDiff = clamp((ndl + 0.30) / 1.30, 0.0, 1.0);
  vec3 direct = uSunColor * albedo * wrapDiff * sh;

  // 叶片透射：太阳在叶子背后时透出亮色，这是"治愈"不是"平涂"的关键
  if (leaf) {
    float trans = pow(clamp(dot(-N, uSunDir), 0.0, 1.0), 2.0);
    direct += uSunColor * albedo * trans * 0.55 * mix(0.45, 1.0, sh);
  }
  // 叶片太薄，不给高光，只留石头/树皮的
  direct += uSunColor * specGGX(N, V, uSunDir, rough) * sh * (1.0 - vColor.w);

  float ground = mix(1.0 - uGroundDark, 1.0, smoothstep(0.0, 1.4, vLocalY));
  vec3 ambient = skyAmbient(N, uSkyTop, uSkyHorizon);
  vec3 color = direct + albedo * (ambient + uAmbient * 0.30) * ground;

  // 边缘光：逆光时轮廓发亮，物体才从背景里跳出来
  float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
  color += uSunColor * rim * 0.16 * sh * (leaf ? 1.4 : 0.5);

  fColor = vec4(applyFog(color, vWorldPos), leaf ? cover : 1.0);
}
`;

// ---------- 草 ----------

export const VS_GRASS = `#version 300 es
in vec3 aPosition;
in vec3 aNormal;
in vec4 aColor;
in vec3 aOffset;
in float aScale;
in float aRot;
in vec3 aTint;
uniform mat4 uView;
uniform mat4 uProj;
uniform mat4 uLightVP;
uniform float uTime;
uniform float uGrassScale;
uniform float uGrassLean;
out vec3 vNormal;
out vec3 vWorldPos;
out vec3 vTint;
out float vH;
out vec4 vLightCoord;
void main() {
  float s = sin(aRot);
  float c = cos(aRot);
  float t = clamp(aPosition.y, 0.0, 1.0);
  vec3 p = aPosition;
  p.y *= uGrassScale * aScale;
  p.x *= aScale;
  p.z *= aScale;

  // 风：两段不同频率，叶尖摆得多、根部不动
  float ph = aOffset.x * 0.55 + aOffset.z * 0.41;
  float sway = sin(uTime * 1.5 + ph) * 0.5 + sin(uTime * 3.3 + ph * 1.9) * 0.16;
  p.x += sway * 0.34 * uGrassLean * t * t * aScale;
  p.z += sway * 0.20 * uGrassLean * t * t * aScale;

  vec3 rp = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
  vec3 rn = vec3(aNormal.x * c - aNormal.z * s, aNormal.y, aNormal.x * s + aNormal.z * c);
  vWorldPos = rp + aOffset;
  vNormal = rn;
  vTint = aTint;
  vH = t;
  vLightCoord = uLightVP * vec4(vWorldPos + vec3(0.0, 0.10, 0.0), 1.0);
  gl_Position = uProj * uView * vec4(vWorldPos, 1.0);
}
`;

export const FS_GRASS = `#version 300 es
precision highp float;
precision highp sampler2DShadow;

in vec3 vNormal;
in vec3 vWorldPos;
in vec3 vTint;
in float vH;
in vec4 vLightCoord;

uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uGrassColor;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
out vec4 fColor;

${NOISE}
${SHADOW}
${LIGHTING}
${FOG}

void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;
  // 根部暗、梢头亮，一丛草才有体积
  vec3 albedo = uGrassColor * vTint * mix(0.42, 1.15, vH);

  float sh = sunShadow(vLightCoord, N);
  float ndl = dot(N, uSunDir);
  float wrapDiff = clamp((ndl + 0.35) / 1.35, 0.0, 1.0);
  float back = pow(clamp(dot(-N, uSunDir), 0.0, 1.0), 2.0) * 0.40;

  vec3 color = albedo * (uSunColor * (wrapDiff * sh + back) + skyAmbient(N, uSkyTop, uSkyHorizon));
  color += uSunColor * albedo * vH * vH * 0.10;
  color = mix(color, color * vec3(0.70, 0.78, 0.68), (1.0 - vH) * 0.5);

  fColor = vec4(applyFog(color, vWorldPos), 1.0);
}
`;

// ---------- 水面 ----------

export const VS_WATER = `#version 300 es
in vec2 aPosition;
uniform mat4 uView;
uniform mat4 uProj;
out vec3 vWorldPos;
out vec2 vXZ;
void main() {
  vXZ = aPosition;
  vWorldPos = vec3(aPosition.x, 0.0, aPosition.y);
  gl_Position = uProj * uView * vec4(vWorldPos, 1.0);
}
`;

export const FS_WATER = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec2 vXZ;

uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uWaterShallow;
uniform vec3 uWaterDeep;
uniform vec3 uFoamColor;
uniform float uTime;
uniform float uSea;
uniform float uAmp;
uniform float uMapSize;
uniform float uTileHalf;
uniform float uTilePow;
uniform float uIce;
uniform sampler2D uHeightTex;
uniform sampler2D uRefl;
uniform vec2 uResolution;
out vec4 fColor;

${NOISE}
${LIGHTING}
${FOG}
${DETAIL}

void main() {
  vec2 tp = abs(vWorldPos.xz) / uTileHalf;
  if (pow(tp.x, uTilePow) + pow(tp.y, uTilePow) > 1.0) discard;

  vec2 p = vXZ;
  float t = uTime;
  float dist = length(vWorldPos - uCamPos);
  float atten = 1.0 / (1.0 + dist * 0.05);

  // 三组正弦叠出大浪，解析求偏导拿法线；封冻时浪几乎停住
  float wave = 1.0 - 0.88 * uIce;
  float dhdx = (0.075 * cos(p.x * 0.19 + t * 1.10)
             + 0.035 * cos((p.x + p.y) * 0.13 + t * 1.70)
             + 0.050 * cos(p.x * 0.62 - t * 2.10)) * atten * wave;
  float dhdz = (0.095 * cos(p.y * 0.24 - t * 0.90)
             + 0.035 * cos((p.x + p.y) * 0.13 + t * 1.70)
             + 0.050 * cos(p.y * 0.62 - t * 2.60)) * atten * wave;
  vec3 N = normalize(vec3(-dhdx, 1.0, -dhdz));

  // 细节波纹：贴图两次不同速度叠加，水面才有细碎反光。
  // 衰减比大浪弱得多——远处的水如果再被抹平，就成了一张蓝纸
  vec3 d1 = texture(uDetail, p * 0.10 + vec2(t * 0.020, -t * 0.015)).xyz * 2.0 - 1.0;
  vec3 d2 = texture(uDetail, p * 0.27 - vec2(t * 0.032, t * 0.021)).xyz * 2.0 - 1.0;
  float rippleAtten = 1.0 / (1.0 + dist * 0.016);
  N = normalize(N + vec3((d1.x + d2.x * 0.6) * 0.30, 0.0, (d1.y + d2.y * 0.6) * 0.30) * rippleAtten);

  // 水深用地形高度纹理算，浅滩才有渐变；纹理是 NEAREST，手动做双线性
  vec2 tsz = 1.0 / vec2(textureSize(uHeightTex, 0));
  vec2 pc = (vXZ / uMapSize + 0.5) / tsz - 0.5;
  vec2 fl = floor(pc);
  vec2 fr = pc - fl;
  vec2 base = (fl + 0.5) * tsz;
  float h00 = texture(uHeightTex, clamp(base, 0.0, 1.0)).r;
  float h10 = texture(uHeightTex, clamp(base + vec2(tsz.x, 0.0), 0.0, 1.0)).r;
  float h01 = texture(uHeightTex, clamp(base + vec2(0.0, tsz.y), 0.0, 1.0)).r;
  float h11 = texture(uHeightTex, clamp(base + tsz, 0.0, 1.0)).r;
  float hT = mix(mix(h00, h10, fr.x), mix(h01, h11, fr.x), fr.y);

  float depth = max(0.0, (uSea - hT) * uAmp);
  float shallow = 1.0 - smoothstep(0.0, 5.5, depth);
  vec3 baseCol = mix(uWaterDeep, uWaterShallow, shallow);
  // 浅滩透出河床的沙色：越浅越暖越亮，水才有上下之分而不是一块蓝玻璃
  baseCol = mix(baseCol, uWaterShallow * vec3(1.18, 1.10, 0.84), shallow * shallow * 0.70);

  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 R = reflect(-V, N);
  // 菲涅耳用 Schlick 再抬一档：物理上 25° 入射只有几个百分点反射，
  // 但那样水面就只剩一片蓝，看不出是水——这里刻意给足倒影
  float fres = 0.05 + 0.95 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.2);

  // 平面倒影：上一步把场景按水面镜像渲到半分辨率缓冲里，这里按屏幕坐标采回来
  vec3 skyRefl = mix(uSkyHorizon, uSkyTop, pow(clamp(R.y, 0.0, 1.0), 0.55));
  vec2 suv = gl_FragCoord.xy / uResolution;
  vec4 pr = texture(uRefl, clamp(suv + vec2(N.x, N.z) * 0.030, vec2(0.001), vec2(0.999)));
  vec3 planar = mix(skyRefl, pr.rgb, clamp(pr.a * 1.6, 0.0, 1.0) * 0.95);

  vec3 color = mix(baseCol, planar, clamp(fres + 0.12, 0.0, 0.92));
  // 浅水的青绿散射
  color += baseCol * shallow * 0.14;

  // 太阳的高光带：粗糙度很低，才像水面而不是塑料
  color += uSunColor * specGGX(N, V, uSunDir, 0.050) * 2.8 * atten * (1.0 - uIce * 0.85);

  // 岸边泡沫：两层噪声打散边缘，再叠一条随波推进的细带
  float wob = vnoise(p * 1.6 + vec2(t * 0.5, -t * 0.4)) * 0.6
            + vnoise(p * 4.3 - vec2(t * 0.8, t * 0.6)) * 0.4;
  float foamEdge = 1.0 - smoothstep(0.10, 0.62 + wob * 0.55, depth);
  float band = smoothstep(0.55, 0.95, sin(depth * 5.5 - t * 1.6 + wob * 2.2) * 0.5 + 0.5)
             * (1.0 - smoothstep(0.0, 3.2, depth));
  color = mix(color, uFoamColor, clamp(foamEdge + band * 0.24, 0.0, 1.0) * 0.72 * (1.0 - uIce * 0.85));

  // 封冻：水面换成冰盖，低粗糙度硬反射 + 裂纹 + 岸边积雪
  if (uIce > 0.01) {
    float crack = smoothstep(0.44, 0.52, abs(vnoise(p * 0.62) - 0.5) * 2.0)
                + smoothstep(0.47, 0.53, abs(vnoise(p * 1.7 + 7.0) - 0.5) * 2.0) * 0.6;
    vec3 iceN = normalize(vec3(d1.x * 0.22, 1.0, d1.y * 0.22));
    float ndl = max(dot(iceN, uSunDir), 0.0);
    vec3 ice = mix(vec3(0.30, 0.46, 0.60), vec3(0.70, 0.81, 0.92), shallow);
    ice *= uSunColor * (0.34 + 0.66 * ndl) + skyAmbient(iceN, uSkyTop, uSkyHorizon) * 0.75;
    // 冰也要吃到倒影，否则整条河像贴了张塑料片
    ice = mix(ice, planar * 0.85, clamp(fres * 0.7, 0.0, 0.6));
    ice += uSunColor * specGGX(iceN, V, uSunDir, 0.18) * 1.6;
    // 裂纹露出下面的暗水色，岸边再盖一层雪
    ice = mix(ice, uWaterDeep * 0.55, clamp(crack * 0.35, 0.0, 0.55));
    float snowCap = smoothstep(0.35, 0.95, shallow + vnoise(p * 0.33 + 5.0) * 0.35);
    ice = mix(ice, vec3(0.86, 0.90, 0.97) * (0.55 + 0.45 * ndl), snowCap * 0.8);
    color = mix(color, ice, uIce);
  }

  fColor = vec4(applyFog(color, vWorldPos), 1.0);
}
`;

// ---------- 背景 ----------

export const VS_BACKDROP = `#version 300 es
in vec2 aPosition;
out vec2 vNdc;
void main() {
  vNdc = aPosition;
  gl_Position = vec4(aPosition, 0.9999, 1.0);
}
`;

export const FS_BACKDROP = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uForward;
uniform vec2 uTanFov;
uniform vec3 uTop;
uniform vec3 uBottom;
uniform vec3 uGlow;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uStars;
uniform float uTime;
out vec4 fColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

void main() {
  vec3 dir = normalize(uForward + vNdc.x * uTanFov.x * uRight + vNdc.y * uTanFov.y * uUp);
  // 上深下浅的一层渐变，中心垫一点光晕
  float t = clamp(vNdc.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 col = mix(uBottom, uTop, smoothstep(0.0, 1.0, t));
  float d = length(vNdc * vec2(1.35, 1.0));
  col += uGlow * (1.0 - smoothstep(0.05, 1.0, d)) * 0.05;

  // 地平线光带：越贴地越亮越暖，天空才有"深度"而不是两块色。
  // 指数衰减要够快，否则整片天都被洗成白色
  float hz = exp(-max(dir.y, 0.0) * 26.0);
  col = mix(col, uGlow * 1.08, hz * 0.62);

  // 太阳：一个小亮盘 + 三层递减的光晕。没有太阳，天空永远是一张灰蓝渐变纸
  float sd = clamp(dot(dir, uSunDir), 0.0, 1.0);
  float above = smoothstep(-0.04, 0.05, uSunDir.y);
  float disk = smoothstep(0.99940, 0.99975, sd);
  float halo = pow(sd, 260.0) * 1.35 + pow(sd, 30.0) * 0.30 + pow(sd, 4.5) * 0.075;
  col += uSunColor * (disk * 6.5 + halo) * above;
  // 太阳附近的天空整体被晒亮一点，过渡才不生硬
  col += uSunColor * pow(sd, 1.7) * 0.055 * above;

  if (uStars > 0.01) {
    vec2 sp = floor(dir.xz / max(abs(dir.y), 0.18) * 130.0);
    float s = hash(sp);
    float tw = step(0.9962, s) * (0.55 + 0.45 * sin(uTime * 1.7 + s * 40.0));
    col += vec3(0.62, 0.70, 1.0) * tw * uStars * smoothstep(-0.1, 0.35, dir.y);
  }
  fColor = vec4(col, 1.0);
}
`;

// ---------- 阴影贴图通道 ----------

export const VS_DEPTH = `#version 300 es
in vec3 aPosition;
uniform mat4 uLightVP;

${NOISE}
${TERRAIN_BUMP}

void main() {
  vec3 p = aPosition;
  // 阴影通道必须用同一套位移，否则地表微起伏的影子会整片错位
  p.y += terrainBump(p.xz, p.y);
  gl_Position = uLightVP * vec4(p, 1.0);
}
`;

export const FS_DEPTH = `#version 300 es
precision highp float;
void main() {}
`;

export const VS_DEPTH_INST = `#version 300 es
in vec3 aPosition;
in vec3 aUV;
in vec4 aColor;
in vec3 aOffset;
in float aScale;
in float aRot;
uniform mat4 uLightVP;
out vec3 vUV;
out vec4 vColor;
void main() {
  float s = sin(aRot);
  float c = cos(aRot);
  vec3 p = aPosition * aScale;
  vec3 rp = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
  vUV = aUV;
  vColor = aColor;
  gl_Position = uLightVP * vec4(rp + aOffset, 1.0);
}
`;

export const FS_DEPTH_INST = `#version 300 es
precision highp float;
in vec3 vUV;
in vec4 vColor;

${NOISE}
${LEAF}

void main() {
  // 叶片在阴影图里也要抠洞，否则影子是一整块黑
  if (vColor.w > 0.5 && leafAlpha(vUV.xy, vUV.z) < 0.5) discard;
}
`;

// ---------- 飘落粒子（花瓣 / 落叶 / 雪） ----------

export const VS_PARTICLE = `#version 300 es
in vec3 aPosition;
in vec3 aUV;
in vec3 aOffset;
in float aScale;
in float aRot;
in vec3 aTint;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTime;
uniform float uFall;
uniform float uSize;
out vec3 vUV;
out vec3 vTint;
out vec3 vWorldPos;
out float vFade;

float phash(vec3 p) {
  return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}

void main() {
  float seed = phash(aOffset);
  // 每颗粒子相位错开：同一时刻有在高空、有在半空、有刚落地
  float life = fract(seed * 7.31 + uTime * (0.020 + seed * 0.026) * uFall);
  float top = 24.0;
  float y = top - life * (top - 0.5);
  vec3 base = vec3(aOffset.x, y, aOffset.z);
  // 横向飘摆 + 一点恒定风，轨迹不是直上直下
  base.x += sin(uTime * (0.55 + seed * 0.9) + seed * 6.28) * (1.1 + seed * 1.5) + life * 2.2;
  base.z += cos(uTime * (0.42 + seed * 1.1) + seed * 3.14) * (0.9 + seed * 1.2) + life * 1.2;

  // 面片始终面向相机，再绕视线旋转；翻转感来自角度变化
  float ang = aRot + uTime * (0.9 + seed * 2.4);
  float c = cos(ang);
  float s = sin(ang);
  vec2 q = vec2(aPosition.x * c - aPosition.y * s, aPosition.x * s + aPosition.y * c);
  float size = aScale * uSize;
  vec3 wp = base + (uCamRight * q.x + uCamUp * q.y) * size;

  vUV = aUV;
  vTint = aTint;
  vWorldPos = wp;
  vFade = smoothstep(0.0, 0.08, life) * (1.0 - smoothstep(0.9, 1.0, life));
  gl_Position = uProj * uView * vec4(wp, 1.0);
}
`;

export const FS_PARTICLE = `#version 300 es
precision highp float;

in vec3 vUV;
in vec3 vTint;
in vec3 vWorldPos;
in float vFade;

uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uColor;
out vec4 fColor;

${NOISE}
${LEAF}
${LIGHTING}
${FOG}

void main() {
  float kind = vUV.z;
  float alpha;
  if (kind > 1.5) {
    // 雪花：软圆盘，边缘被噪声咬碎
    float r = length(vUV.xy * 2.0 - 1.0);
    alpha = smoothstep(1.0, 0.22, r) * (0.62 + vnoise(vUV.xy * 14.0) * 0.24);
  } else {
    alpha = clamp(leafCoverage(vUV.xy, kind) * 1.25, 0.0, 1.0);
  }
  if (alpha < 0.02) discard;

  vec3 N = vec3(0.0, 1.0, 0.0);
  vec3 albedo = uColor * vTint;
  // 粒子很薄：只给漫反射和很宽的包裹项，不要高光
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 color = albedo * (uSunColor * (0.40 + 0.60 * ndl)
             + skyAmbient(N, uSkyTop, uSkyHorizon) * 1.1);
  color = applyFog(color, vWorldPos);
  fColor = vec4(color, clamp(alpha * vFade, 0.0, 1.0));
}
`;

// ---------- 后期 ----------

export const VS_POST = `#version 300 es
in vec2 aPosition;
out vec2 vUv;
void main() {
  vUv = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

export const FS_BRIGHT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
uniform float uThreshold;
out vec4 fColor;
void main() {
  vec3 c = texture(uScene, vUv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // 线性空间取亮部，按亮度加权，暗部与饱和色不会一起发光
  float w = max(l - uThreshold, 0.0) / max(l, 1e-3);
  fColor = vec4(c * min(w, 1.0), 1.0);
}
`;

export const FS_BLUR = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uDir;
out vec4 fColor;
void main() {
  // 9 抽样高斯，权重和为 1
  vec3 sum = texture(uSource, vUv).rgb * 0.227027;
  sum += (texture(uSource, vUv + uDir * 1.3846).rgb + texture(uSource, vUv - uDir * 1.3846).rgb) * 0.316216;
  sum += (texture(uSource, vUv + uDir * 3.2308).rgb + texture(uSource, vUv - uDir * 3.2308).rgb) * 0.070270;
  fColor = vec4(sum, 1.0);
}
`;

// ---------- 屏幕空间环境光遮蔽 ----------

export const FS_AO = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uDepth;
uniform mat4 uProj;
uniform mat4 uInvProj;
uniform float uRadius;
uniform float uStrength;
out vec4 fColor;

vec3 viewPos(vec2 uv, float d) {
  vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453);
}

void main() {
  float d = texture(uDepth, vUv).r;
  if (d >= 0.99999) { fColor = vec4(1.0, 0.0, 0.0, 1.0); return; }
  vec3 p = viewPos(vUv, d);
  // 法线直接用深度的屏幕导数还原，省掉一整个 G-buffer
  vec3 n = normalize(cross(dFdx(p), dFdy(p)));
  if (n.z < 0.0) n = -n;
  vec3 t = normalize(abs(n.z) < 0.99 ? cross(vec3(0.0, 0.0, 1.0), n) : vec3(1.0, 0.0, 0.0));
  vec3 b = cross(n, t);

  float ang = hash21(gl_FragCoord.xy) * 6.2831853;
  float occ = 0.0;
  const int NS = 12;
  for (int i = 0; i < NS; i++) {
    // 半球内黄金角分布 + 逐像素旋转：12 个抽样也能铺满，不出条纹
    float fi = float(i);
    float r = uRadius * sqrt((fi + 0.5) / float(NS));
    float th = fi * 2.399963 + ang;
    vec3 sp = p + (cos(th) * t + sin(th) * b) * r + n * r * 0.65;
    vec4 cp = uProj * vec4(sp, 1.0);
    vec2 suv = (cp.xy / cp.w) * 0.5 + 0.5;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) continue;
    float sceneZ = viewPos(suv, texture(uDepth, suv).r).z;
    float range = smoothstep(0.0, 1.0, uRadius / max(abs(p.z - sceneZ), 1e-3));
    // 视空间里 z 越负越远：场景比抽样点更靠近相机，说明抽样点被挡住了
    occ += step(sp.z + 0.05, sceneZ) * range;
  }
  fColor = vec4(clamp(1.0 - occ / float(NS) * uStrength, 0.0, 1.0), 0.0, 0.0, 1.0);
}
`;

export const FS_AO_BLUR = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uTexel;
out vec4 fColor;
void main() {
  // 3x3 帐篷核，把半球抽样的颗粒抹平
  float s = texture(uSource, vUv).r * 4.0;
  s += (texture(uSource, vUv + vec2(1.0, 0.0) * uTexel).r
      + texture(uSource, vUv - vec2(1.0, 0.0) * uTexel).r
      + texture(uSource, vUv + vec2(0.0, 1.0) * uTexel).r
      + texture(uSource, vUv - vec2(0.0, 1.0) * uTexel).r) * 2.0;
  s += texture(uSource, vUv + vec2(1.0, 1.0) * uTexel).r
     + texture(uSource, vUv + vec2(-1.0, 1.0) * uTexel).r
     + texture(uSource, vUv + vec2(1.0, -1.0) * uTexel).r
     + texture(uSource, vUv + vec2(-1.0, -1.0) * uTexel).r;
  fColor = vec4(s / 16.0, 0.0, 0.0, 1.0);
}
`;

export const FS_COMPOSITE = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uAo;
uniform float uBloomStrength;
uniform float uVignette;
uniform float uExposure;
uniform float uAoStrength;
uniform float uTime;
out vec4 fColor;

// Narkowicz 的 ACES 拟合：高光自然滚降，雪的亮部不会糊成一片白
vec3 aces(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 toSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453);
}

void main() {
  vec3 c = texture(uScene, vUv).rgb;
  // 屏幕空间 AO 只压暗缝隙与接触处，主体亮度不变
  float ao = mix(1.0, texture(uAo, vUv).r, uAoStrength);
  c *= ao;
  c += texture(uBloom, vUv).rgb * uBloomStrength;

  // 线性 HDR → 曝光 → 色调映射 → sRGB
  c = aces(c * uExposure);
  c = toSRGB(c);
  // 轻微 S 曲线：ACES 压过之后中调偏灰，补一点对比才有"打光"的感觉
  c = clamp(c, 0.0, 1.0);
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.16);

  // 暗角，把视线收进画面中间
  float v = smoothstep(1.30, 0.42, length(vUv - 0.5) * 1.42);
  c *= mix(1.0, v, uVignette);

  // 抖动，压掉渐变色带
  c += (hash21(gl_FragCoord.xy + uTime) - 0.5) * 0.004;
  fColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;
