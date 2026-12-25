// terrain.js —— 高度场（含河道开凿与小路掩码）、法线、AO
// 顶点只带少量派生量，颜色与光照全在片元里算
import { createPerlin, fbm, mulberry32 } from './noise.js';

export const GRID = 961;        // 顶点数 961²（960 格 × 0.75 米 = 720 米），索引必须用 Uint32
export const SIZE = 720;        // 地形世界边长
export const MAX_HEIGHT = 24;   // 最大起伏
export const SEA = 0.30;        // 归一化水位，y=0 是水面
export const BINS = 8;          // horizon 方位分格数
const RAY = 14;                 // 每个方向最多探几个格子

// 噪声的“尺度基准”：一格噪声仍按 240 米换算，世界变大后山体大小不变
const NOISE_REF = 240;

// 地块边界用超椭圆描述，像一个从纸上撕下来的模型底座
export const TILE_HALF = 352;
export const TILE_POW = 5;
// 相机能走到的半径（再往外就是沉到水下的海岸，站上去会浮在水面）
export const WORLD_LIMIT = 265;
// 索引按 3×3 分块，绘制时逐块做视锥剔除
const TILES_X = 3;

// 河道与小路的尺寸（世界单位）
const RIVER_W = 7.2;
const PATH_W = 2.8;

export function tilePoint(theta, half = TILE_HALF) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const e = 2 / TILE_POW;
  return [
    Math.sign(c) * Math.pow(Math.abs(c), e) * half,
    Math.sign(s) * Math.pow(Math.abs(s), e) * half,
  ];
}

export function insideTile(x, z, margin = 0) {
  const half = TILE_HALF - margin;
  return Math.pow(Math.abs(x / half), TILE_POW) + Math.pow(Math.abs(z / half), TILE_POW) <= 1;
}

// 到折线的最近距离：河道、小路都是折线，最少一段就够
function distTo(pts) {
  return (x, z) => {
    let best = 1e9;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0];
      const az = pts[i][1];
      const dx = pts[i + 1][0] - ax;
      const dz = pts[i + 1][1] - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + dx * t - x;
      const qz = az + dz * t - z;
      const d2 = qx * qx + qz * qz;
      if (d2 < best) best = d2;
    }
    return Math.sqrt(best);
  };
}

// 河道：正弦叠加出蜿蜒，整体再旋一个角度，小路沿河岸平行走
function buildCurves(rand) {
  const ang = 0.34 + rand() * 0.95;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const ph1 = rand() * 6.283;
  const ph2 = rand() * 6.283;
  const amp1 = 25 + rand() * 13;
  const amp2 = 8 + rand() * 7;
  const off = 14 + rand() * 7;
  const river = [];
  const path = [];
  // 河道要贯穿整个世界：世界扩到 720 米后，折线从 ±150 拉到 ±400，否则河只在中部
  const V_HALF = SIZE * 0.56;
  const V_STEP = 8.8;
  const V_SEG = Math.round((V_HALF * 2) / V_STEP);
  for (let i = 0; i <= V_SEG; i++) {
    const v = -V_HALF + i * V_STEP;
    const u = amp1 * Math.sin(v * 0.0165 + ph1) + amp2 * Math.sin(v * 0.041 + ph2);
    river.push([u * ca - v * sa, u * sa + v * ca]);
    const pu = u + off + 3.5 * Math.sin(v * 0.028 + ph2 * 1.7);
    path.push([pu * ca - v * sa, pu * sa + v * ca]);
  }
  return { river: distTo(river), path: distTo(path) };
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
// 允许 e0 > e1：这样写一次就能表达“越靠近越强”
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0 || 1e-6));
  return t * t * (3 - 2 * t);
};

export function buildTerrain({ seed, scale, octaves, amplitude }) {
  const noise = createPerlin(seed);
  const detailNoise = createPerlin(seed * 7919 + 13);
  const curves = buildCurves(mulberry32(seed * 131 + 7));
  const n = GRID;
  const step = SIZE / (n - 1);
  const count = n * n;
  const heights = new Float32Array(count);
  const masks = new Float32Array(count * 2);   // (小路, 河岸湿度)
  let lo = Infinity;
  let hi = -Infinity;

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      // 噪声坐标仍以 240 米为基准换算：世界从 240 米扩到 720 米后，山体的实际大小不变
      const wx = (i / (n - 1) - 0.5) * SIZE;
      const wz = (j / (n - 1) - 0.5) * SIZE;
      const x = (wx / NOISE_REF + 0.5) * scale;
      const z = (wz / NOISE_REF + 0.5) * scale;
      const h = fbm(noise, x, z, octaves);
      heights[j * n + i] = h;
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
  }

  // 归一化：直接按 min/max 拉伸会被极值坑到，大部分陆地贴着水线变成一片浅滩。
  // 用分位数代替：低位（8%）落在水位 0.30，高位（97%）落在 1.0。
  const range = hi - lo || 1;
  for (let k = 0; k < count; k++) heights[k] = (heights[k] - lo) / range;

  const BINS_H = 1024;
  const hist = new Uint32Array(BINS_H);
  for (let k = 0; k < count; k++) hist[Math.min(BINS_H - 1, (heights[k] * BINS_H) | 0)]++;
  const percentile = (frac) => {
    let acc = 0;
    for (let b = 0; b < BINS_H; b++) {
      acc += hist[b];
      if (acc >= frac * count) return b / BINS_H;
    }
    return 1;
  };
  const pLow = percentile(0.08);
  const pHigh = percentile(0.97);
  const lift = 0.69 / Math.max(1e-3, pHigh - pLow);
  for (let k = 0; k < count; k++) {
    heights[k] = Math.min(1, Math.max(0, 0.30 + (heights[k] - pLow) * lift));
  }

  // 开河道：河床压到水面以下，两岸顺带压低一点，岸才有坡度
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const idx = j * n + i;
      const x = (i / (n - 1) - 0.5) * SIZE;
      const z = (j / (n - 1) - 0.5) * SIZE;
      const dr = curves.river(x, z);
      const dp = curves.path(x, z);
      let h = heights[idx];
      h -= (h - 0.055) * smooth(RIVER_W * 1.9, RIVER_W * 0.45, dr);
      h *= 1 - 0.15 * smooth(RIVER_W * 3.4, RIVER_W * 1.7, dr);
      heights[idx] = h;
      // 掩码：越靠近为 1（小路压出来的裸土、河岸的湿沙）
      masks[idx * 2] = smooth(PATH_W * 1.7, PATH_W * 0.5, dp);
      masks[idx * 2 + 1] = smooth(RIVER_W * 3.2, RIVER_W * 1.2, dr);
    }
  }

  // 外圈沉入水下：世界边缘变成海岸线，站在岸边看到的是海，而不是"悬崖被雾一刀切掉"
  {
    const rimHalf = TILE_HALF;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1) - 0.5) * SIZE;
        const z = (j / (n - 1) - 0.5) * SIZE;
        const rn = Math.pow(Math.abs(x) / rimHalf, TILE_POW)
                 + Math.pow(Math.abs(z) / rimHalf, TILE_POW);
        const sink = smooth(0.30, 0.95, rn);
        if (sink > 0) {
          const idx = j * n + i;
          heights[idx] = heights[idx] * (1 - sink) + 0.105 * sink;   // 0.105 < 水位 0.30，压到水下约 4 米
        }
      }
    }
  }

  const amp = MAX_HEIGHT * amplitude;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const info = new Float32Array(count * 3);
  const horizon = new Float32Array(count * BINS);

  const cosB = new Float32Array(BINS);
  const sinB = new Float32Array(BINS);
  for (let b = 0; b < BINS; b++) {
    const th = (b / BINS) * Math.PI * 2;
    cosB[b] = Math.cos(th);
    sinB[b] = Math.sin(th);
  }

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const idx = j * n + i;
      const h = heights[idx];
      const x = (i / (n - 1) - 0.5) * SIZE;
      const z = (j / (n - 1) - 0.5) * SIZE;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = (h - SEA) * amp;
      positions[idx * 3 + 2] = z;

      // 中心差分求梯度，边界钳制
      const i0 = Math.max(0, i - 1);
      const i1 = Math.min(n - 1, i + 1);
      const j0 = Math.max(0, j - 1);
      const j1 = Math.min(n - 1, j + 1);
      const dhdx = ((heights[j * n + i1] - heights[j * n + i0]) * amp) / ((i1 - i0) * step);
      const dhdz = ((heights[j1 * n + i] - heights[j0 * n + i]) * amp) / ((j1 - j0) * step);
      const len = Math.hypot(-dhdx, 1, -dhdz);
      normals[idx * 3] = -dhdx / len;
      normals[idx * 3 + 1] = 1 / len;
      normals[idx * 3 + 2] = -dhdz / len;

      info[idx * 3] = h;
      info[idx * 3 + 1] = Math.min(1, Math.hypot(dhdx, dhdz) / 1.8);
      info[idx * 3 + 2] = detailNoise(x * 0.25, z * 0.25);

      // 每个方位记一条“地平线仰角”，用来做 AO——
      // 山谷、河槽自然变暗，比单纯的法线光照稳得多
      for (let b = 0; b < BINS; b++) {
        let maxTan = 0;
        for (let r = 1; r <= RAY; r++) {
          const fx = i + cosB[b] * r;
          const fz = j + sinB[b] * r;
          if (fx < 0 || fx > n - 1 || fz < 0 || fz > n - 1) break;
          const dh = (heights[(fz | 0) * n + (fx | 0)] - h) * amp;
          const t = dh / (r * step);
          if (t > maxTan) maxTan = t;
        }
        horizon[idx * BINS + b] = maxTan > 0 ? Math.atan(maxTan) : 0;
      }
    }
  }

  // 索引按 3×3 分块组织：每块 320×320 个格子，绘制时整块做视锥剔除，
  // 视角里通常只看得到 3~5 块，等于把 92 万顶点的地形按需切成几份来画
  const cells = n - 1;
  const cellsPer = cells / TILES_X;
  const tiles = [];
  const indices = new Uint32Array(cells * cells * 6);
  let k = 0;
  for (let ty = 0; ty < TILES_X; ty++) {
    for (let tx = 0; tx < TILES_X; tx++) {
      const start = k;
      let yMin = Infinity;
      let yMax = -Infinity;
      const iEnd = (tx + 1) * cellsPer;
      const jEnd = (ty + 1) * cellsPer;
      for (let j = ty * cellsPer; j < jEnd; j++) {
        for (let i = tx * cellsPer; i < iEnd; i++) {
          const a = j * n + i;
          const b = a + 1;
          const c = a + n;
          const d = c + 1;
          indices[k++] = a;
          indices[k++] = c;
          indices[k++] = b;
          indices[k++] = b;
          indices[k++] = c;
          indices[k++] = d;
          const y = (heights[j * n + i] - SEA) * amp;
          if (y < yMin) yMin = y;
          if (y > yMax) yMax = y;
        }
      }
      const x0 = (tx * cellsPer / cells - 0.5) * SIZE;
      const x1 = (iEnd / cells - 0.5) * SIZE;
      const z0 = (ty * cellsPer / cells - 0.5) * SIZE;
      const z1 = (jEnd / cells - 0.5) * SIZE;
      tiles.push({
        offset: start * 4,          // drawElements 要的是字节偏移
        count: k - start,
        min: [x0, yMin - 3, z0],    // 放宽 3 米：剔除只负责整块跳过，宁可多画不可漏画
        max: [x1, yMax + 3, z1],
      });
    }
  }

  // 漫游贴地与撒物件都要取地面高度，按网格双线性插值
  function heightAt(x, z) {
    const fx = (x / SIZE + 0.5) * (n - 1);
    const fz = (z / SIZE + 0.5) * (n - 1);
    if (!(fx >= 0 && fx <= n - 1 && fz >= 0 && fz <= n - 1)) return -Infinity;
    const i0 = fx | 0;
    const j0 = fz | 0;
    const i1 = Math.min(n - 1, i0 + 1);
    const j1 = Math.min(n - 1, j0 + 1);
    const tx = fx - i0;
    const tz = fz - j0;
    const h =
      (heights[j0 * n + i0] * (1 - tx) + heights[j0 * n + i1] * tx) * (1 - tz) +
      (heights[j1 * n + i0] * (1 - tx) + heights[j1 * n + i1] * tx) * tz;
    return (h - SEA) * amp;
  }

  // 撒物件时要知道坡度和归一化高度，还要知道是不是压在河道/小路上
  function sample(x, z) {
    const fx = (x / SIZE + 0.5) * (n - 1);
    const fz = (z / SIZE + 0.5) * (n - 1);
    if (!(fx >= 0.5 && fx <= n - 1.5 && fz >= 0.5 && fz <= n - 1.5)) return null;
    const i = Math.round(fx);
    const j = Math.round(fz);
    const h = heights[j * n + i];
    const dhdx = (positions[(j * n + Math.min(n - 1, i + 1)) * 3 + 1] - positions[(j * n + Math.max(0, i - 1)) * 3 + 1]) / (2 * step);
    const dhdz = (positions[(Math.min(n - 1, j + 1) * n + i) * 3 + 1] - positions[(Math.max(0, j - 1) * n + i) * 3 + 1]) / (2 * step);
    return {
      h,
      y: (h - SEA) * amp,
      slope: Math.hypot(dhdx, dhdz),
      river: curves.river(x, z),
      path: curves.path(x, z),
    };
  }

  // 侧壁：沿超椭圆边界竖直切下去，顶边贴合地形高度，像从地上挖出来的一块
  const SKIRT_SEG = 260;
  const baseY = -82;
  const sPos = [];
  const sNor = [];
  const sIdx = [];
  const norm2 = (p) => {
    const l = Math.hypot(p[0], p[1]) || 1;
    return [p[0] / l, p[1] / l];
  };
  for (let s = 0; s < SKIRT_SEG; s++) {
    const a0 = (s / SKIRT_SEG) * Math.PI * 2;
    const a1 = ((s + 1) / SKIRT_SEG) * Math.PI * 2;
    const p0 = tilePoint(a0);
    const p1 = tilePoint(a1);
    // 顶边不能低于水面，否则河切到边缘会露出缺口
    const y0 = Math.max(heightAt(p0[0], p0[1]), 0);
    const y1 = Math.max(heightAt(p1[0], p1[1]), 0);
    const n0 = norm2(p0);
    const n1 = norm2(p1);
    const start = sPos.length / 3;
    const verts = [
      [p0[0], y0, p0[1]], [p1[0], y1, p1[1]],
      [p1[0], baseY, p1[1]], [p0[0], baseY, p0[1]],
    ];
    const nrms = [n0, n1, n1, n0];
    for (let v = 0; v < 4; v++) {
      sPos.push(verts[v][0], verts[v][1], verts[v][2]);
      sNor.push(nrms[v][0], 0, nrms[v][1]);
    }
    sIdx.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }

  return {
    positions,
    normals,
    info,
    masks,
    horizon,
    heights,
    indices,
    tiles,
    count: n,
    amp,
    skirt: {
      positions: new Float32Array(sPos),
      normals: new Float32Array(sNor),
      indices: new Uint16Array(sIdx),
      indexCount: sIdx.length,
    },
    vertexCount: n * n,
    indexCount: indices.length,
    heightAt,
    sample,
  };
}
