// scatter.js —— 撒树林、石头、草丛、花、落叶、雪堆：网格 + 实例变换数据
// 四季不是换色：树的几何本身在换（春季花树、夏季浓冠、秋季秃枝、冬季雪枝）
import { mulberry32, createPerlin, fbm } from './noise.js';
import { SEA, insideTile, TILE_HALF } from './terrain.js';
import { SEASONS } from './season.js';

// ---------- 基础工具 ----------

const normalize3 = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// ---------- 网格构建 ----------

function newMesh() {
  const pos = [];
  const nor = [];
  const col = [];   // rgb 色偏 + w 材质掩码（1 = 叶片）
  const uv = [];    // (u, v, 叶形种类)
  const idx = [];
  return {
    tri(a, b, c, color, mask, nrm) {
      const n = nrm || faceNormal(a, b, c);
      this.triN(a, b, c, color, mask, n, n, n);
    },
    triN(a, b, c, color, mask, na, nb, nc, ua, ub, uc) {
      const start = pos.length / 3;
      const pts = [a, b, c];
      const nms = [na, nb, nc];
      const uvs = [ua || ZERO_UV, ub || ZERO_UV, uc || ZERO_UV];
      for (let i = 0; i < 3; i++) {
        pos.push(pts[i][0], pts[i][1], pts[i][2]);
        nor.push(nms[i][0], nms[i][1], nms[i][2]);
        col.push(color[0], color[1], color[2], mask);
        uv.push(uvs[i][0], uvs[i][1], uvs[i][2]);
      }
      idx.push(start, start + 1, start + 2);
    },
    build() {
      return {
        pos: new Float32Array(pos),
        nor: new Float32Array(nor),
        col: new Float32Array(col),
        uv: new Float32Array(uv),
        idx: new Uint16Array(idx),
        indexCount: idx.length,
      };
    },
  };
}

const ZERO_UV = [0, 0, 0];
// 冠内实体的 uv：落在叶形中心，alpha 恒为实心
const CORE_UV = [0.5, 0.5, 0];

function faceNormal(a, b, c) {
  const n = cross3(
    [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  );
  return normalize3(n);
}

const TRUNK = [0.52, 0.38, 0.28];
const SNOW = [0.95, 0.97, 1.00];

// 叶片卡：极薄的四边形，片元里按 uv 抠形；法线给的是"树冠外侧"方向，
// 这样整棵树像一团体积在受光，而不是一堆乱飞的纸片
function addCard(m, c, n, size, rot, kind, color, grow = 1) {
  const dir = normalize3(n);
  const helper = Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const ax0 = normalize3(cross3(helper, dir));
  const ax1 = normalize3(cross3(dir, ax0));
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  const ax = [
    ax0[0] * cr + ax1[0] * sr, ax0[1] * cr + ax1[1] * sr, ax0[2] * cr + ax1[2] * sr,
  ];
  const ay = [
    -ax0[0] * sr + ax1[0] * cr, -ax0[1] * sr + ax1[1] * cr, -ax0[2] * sr + ax1[2] * cr,
  ];
  const hx = size * 0.5 * grow;
  const hy = size * 0.5;
  const p = (sx, sy) => [
    c[0] + ax[0] * hx * sx + ay[0] * hy * sy,
    c[1] + ax[1] * hx * sx + ay[1] * hy * sy,
    c[2] + ax[2] * hx * sx + ay[2] * hy * sy,
  ];
  const v0 = p(-1, -1);
  const v1 = p(1, -1);
  const v2 = p(1, 1);
  const v3 = p(-1, 1);
  const u0 = [0, 0, kind];
  const u1 = [1, 0, kind];
  const u2 = [1, 1, kind];
  const u3 = [0, 1, kind];
  m.triN(v0, v1, v2, color, 1, dir, dir, dir, u0, u1, u2);
  m.triN(v2, v3, v0, color, 1, dir, dir, dir, u2, u3, u0);
}

// 六棱台：树干、树枝都用它，上细下粗才有植物感
function addPrism(m, base, r0, r1, height, seg, color, tiltDir = null) {
  const topBase = [
    base[0] + (tiltDir ? tiltDir[0] * height : 0),
    base[1] + height,
    base[2] + (tiltDir ? tiltDir[2] * height : 0),
  ];
  for (let s = 0; s < seg; s++) {
    const a0 = (s / seg) * Math.PI * 2;
    const a1 = ((s + 1) / seg) * Math.PI * 2;
    const b0 = [Math.cos(a0) * r0 + base[0], base[1], Math.sin(a0) * r0 + base[2]];
    const b1 = [Math.cos(a1) * r0 + base[0], base[1], Math.sin(a1) * r0 + base[2]];
    const t0 = [Math.cos(a0) * r1 + topBase[0], topBase[1], Math.sin(a0) * r1 + topBase[2]];
    const t1 = [Math.cos(a1) * r1 + topBase[0], topBase[1], Math.sin(a1) * r1 + topBase[2]];
    m.tri(b0, t0, t1, color, 0);
    m.tri(b0, t1, b1, color, 0);
  }
}

// 一段朝外倾斜的枝，返回枝梢坐标，方便继续分叉
function addBranch(m, base, dx, dy, dz, len, r0, r1, color, seg = 5) {
  const t = normalize3([dx, 0, dz]);
  const h = Math.max(0.12, dy * len);
  const lateral = (Math.hypot(dx, dz) * len) / h;
  addPrism(m, base, r0, r1, h, seg, color, [t[0] * lateral, 0, t[2] * lateral]);
  return [base[0] + t[0] * lateral * h, base[1] + h, base[2] + t[2] * lateral * h];
}

// 任意方向的枝干：从 a 拉到 b 的棱台。addPrism 只能竖直长，
// 而树冠外挑、下垂的枝条必须能斜着走，否则整棵树就是一个正圆锥
function addLimb(m, a, b, r0, r1, seg, color) {
  const axis = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  const helper = Math.abs(axis[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize3(cross3(helper, axis));
  const v = normalize3(cross3(axis, u));
  for (let s = 0; s < seg; s++) {
    const t0 = (s / seg) * Math.PI * 2;
    const t1 = ((s + 1) / seg) * Math.PI * 2;
    const ring = (t, base, r) => {
      const cx = Math.cos(t);
      const sy = Math.sin(t);
      return [
        base[0] + (u[0] * cx + v[0] * sy) * r,
        base[1] + (u[1] * cx + v[1] * sy) * r,
        base[2] + (u[2] * cx + v[2] * sy) * r,
      ];
    };
    const a0 = ring(t0, a, r0);
    const a1 = ring(t1, a, r0);
    const b0 = ring(t0, b, r1);
    const b1 = ring(t1, b, r1);
    m.tri(a0, b0, b1, color, 0);
    m.tri(a0, b1, a1, color, 0);
  }
}

// 一团叶：叶卡塞在一个椭球里，法线朝簇外再逐卡随机偏。
// 关键是"逐卡偏"——法线全朝同一个方向，整团叶子就会受光成一个平滑绿球，
// 也就是花椰菜；抖开之后每片叶各自亮暗，才有叶隙和体积
function addLeafCluster(m, rand, c, r, n, cardSize, kind, opts = {}) {
  const flat = opts.flat === undefined ? 1 : opts.flat;
  const dark = opts.dark || 0;
  const seed = c[0] * 1.7 + c[2] * 2.3;
  for (let i = 0; i < n; i++) {
    // 黄金角螺旋铺在球面上，再乘一个向内收的壳层系数，中心留一点空隙给暗部
    const yy = 1 - ((i + 0.5) / n) * 2;
    const rad = Math.sqrt(Math.max(0, 1 - yy * yy));
    const th = i * 2.399963 + seed;
    const shell = 0.40 + 0.60 * Math.sqrt(rand());
    const dx = Math.cos(th) * rad;
    const dz = Math.sin(th) * rad;
    const px = c[0] + dx * r * shell;
    const py = c[1] + yy * r * shell * flat;
    const pz = c[2] + dz * r * shell;
    const nrm = normalize3([
      dx + (rand() - 0.5) * 0.95,
      yy * 0.55 + 0.42 + (rand() - 0.5) * 0.85,
      dz + (rand() - 0.5) * 0.95,
    ]);
    const topness = yy * 0.5 + 0.5;
    // 壳层越靠内越暗，冠心留得下暗部，远看才有厚度
    const shade = (0.34 + topness * 0.50 + shell * 0.26 + rand() * 0.16) * (1.0 - dark);
    addCard(m, [px, py, pz], nrm, cardSize * (0.72 + rand() * 0.52), rand() * 6.28, kind,
      [shade, shade * 1.03, shade * 0.90], 0.95);
  }
}

// ---------- 二十面体细分：石头、雪堆与云用 ----------

const ICO_T = (1 + Math.sqrt(5)) / 2;
const ICO_V = [
  [-1, ICO_T, 0], [1, ICO_T, 0], [-1, -ICO_T, 0], [1, -ICO_T, 0],
  [0, -1, ICO_T], [0, 1, ICO_T], [0, -1, -ICO_T], [0, 1, -ICO_T],
  [ICO_T, 0, -1], [ICO_T, 0, 1], [-ICO_T, 0, -1], [-ICO_T, 0, 1],
].map(normalize3);
const ICO_F = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
  [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
  [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

function icosphere(subdiv) {
  let verts = ICO_V.map((v) => v.slice());
  let faces = ICO_F.map((f) => f.slice());
  for (let d = 0; d < subdiv; d++) {
    const mid = new Map();
    const midpoint = (i, j) => {
      const key = i < j ? `${i}_${j}` : `${j}_${i}`;
      let k = mid.get(key);
      if (k === undefined) {
        const a = verts[i];
        const b = verts[j];
        k = verts.length;
        verts.push(normalize3([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]));
        mid.set(key, k);
      }
      return k;
    };
    const next = [];
    for (const [a, b, c] of faces) {
      const ab = midpoint(a, b);
      const bc = midpoint(b, c);
      const ca = midpoint(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  return { verts, faces };
}

// 云、花、雪团：平滑法线，才有棉花的体积；uv 给 (0.5,0.5) 时叶片测试恒为实心
function addBlob(m, cx, cy, cz, r, color, mask, squash, jitter, subdiv, smooth, uv = ZERO_UV) {
  const { verts, faces } = icosphere(subdiv);
  const vs = verts.map((v) => {
    const k = jitter ? 1 + Math.sin(v[0] * 37.1 + v[1] * 11.7 + v[2] * 5.3) * jitter : 1;
    return [v[0] * r * k + cx, v[1] * r * squash * k + cy, v[2] * r * k + cz];
  });
  const nrm = (p) => normalize3([
    (p[0] - cx) / r, (p[1] - cy) / (r * squash), (p[2] - cz) / r,
  ]);
  for (const f of faces) {
    if (smooth) {
      m.triN(vs[f[0]], vs[f[1]], vs[f[2]], color, mask,
        nrm(vs[f[0]]), nrm(vs[f[1]]), nrm(vs[f[2]]), uv, uv, uv);
    } else {
      m.tri(vs[f[0]], vs[f[1]], vs[f[2]], color, mask);
    }
  }
}

// 草叶：竖向三段弯曲的窄条，法线朝外偏上，光照才不会一片死黑
function addBlade(m, ang, lean, height, width, color) {
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const xAxis = [ca, 0, sa];
  const zAxis = [-sa, 0, ca];
  const nrm = [-sa * 0.62, 0.78, ca * 0.62];
  const LEVELS = 3;
  const rings = [];
  for (let l = 0; l <= LEVELS; l++) {
    const t = l / LEVELS;
    const y = t * height;
    const bend = lean * t * t * height;
    const w = width * (1 - 0.8 * t);
    const mid = [zAxis[0] * bend, y, zAxis[2] * bend];
    rings.push([
      [mid[0] - xAxis[0] * w, mid[1], mid[2] - xAxis[2] * w],
      [mid[0] + xAxis[0] * w, mid[1], mid[2] + xAxis[2] * w],
    ]);
  }
  for (let l = 0; l < LEVELS; l++) {
    const [ll, rl] = rings[l];
    const [lh, rh] = rings[l + 1];
    if (l === LEVELS - 1) {
      m.tri(ll, rl, rh, color, 1, nrm);
    } else {
      m.tri(ll, rl, rh, color, 1, nrm);
      m.tri(ll, rh, lh, color, 1, nrm);
    }
  }
}

// ---------- 具体模型 ----------

// 针叶树：一圈圈下垂的枝条 + 枝条末端的针叶束。
// 只堆叶片卡会得到一个绿色圆锥；先有枝条垂下来，轮廓才是锯齿状的
function buildConifer(rand, shape) {
  const m = newMesh();
  addPrism(m, [0, 0, 0], 0.20, 0.10, 1.45, 7, TRUNK);

  const snow = shape.snowBranch > 0.5;
  const crown = snow ? 0.90 : 1.0;      // 冬天针叶被雪压得收一点
  const dens = shape.coniferDensity;
  const TIERS = 8;
  for (let i = 0; i < TIERS; i++) {
    const t = i / (TIERS - 1);           // 0 最低层，1 树尖
    const y = 0.80 + t * 4.10;
    const R = 1.55 * (1 - t * 0.87) * crown;
    const n = Math.max(3, Math.round((10 - t * 4.4) * dens));
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + i * 1.13 + rand() * 0.45;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // 枝条垂下来：梢头比根部低，针叶树才不是一把伞
      const drop = (0.08 + rand() * 0.20) * (1 - t * 0.55);
      const baseY = y + (rand() - 0.5) * 0.10;
      const tip = [ca * R, baseY - drop, sa * R];
      addLimb(m, [ca * 0.09, baseY, sa * 0.09], tip, 0.042, 0.014, 4, TRUNK);

      // 沿枝条铺两团针叶束，越靠梢越薄
      for (let j = 0; j < 2; j++) {
        const f = 0.52 + j * 0.42;
        const cc = [tip[0] * f, baseY - drop * f, tip[2] * f];
        const r = (0.34 + rand() * 0.14) * (1 - t * 0.25) * (1.2 - f * 0.35);
        addLeafCluster(m, rand, cc, r, 5 + Math.floor(rand() * 3),
          (0.44 - t * 0.10) * (0.85 + rand() * 0.3), 1,
          { flat: 0.55, dark: j === 0 ? 0.16 : 0 });
      }
    }
    // 雪团压在每一层枝梢上，冬天针叶树也有明确的形态变化
    if (snow) {
      for (let k = 0; k < 3; k++) {
        const a = rand() * 6.28;
        const rr = R * (0.70 + rand() * 0.32);
        addBlob(m, Math.cos(a) * rr, y - 0.10 + rand() * 0.10, Math.sin(a) * rr,
          0.15 + rand() * 0.13, SNOW, 0, 0.52, 0.14, 0, true);
      }
    }
  }
  // 树心垫一层暗实体，叶束之间的缝看到的是暗部而不是天空
  addBlob(m, 0, 2.05, 0, 0.62, [0.16, 0.21, 0.17], 1, 1.5, 0.05, 1, true, CORE_UV);
  return m;
}

// 阔叶树：主干 → 一级枝 → 二级枝 → 枝梢叶簇。
// 树冠不是几个球壳贴叶卡，而是"骨架撑开 + 枝梢挂团"，轮廓才会碎
function buildBroadleaf(rand, shape) {
  const m = newMesh();
  const c = Math.max(0.4, shape.canopy);
  const H = 2.0;
  // 树干：根部外扩，往上收细
  addPrism(m, [0, -0.10, 0], 0.30, 0.17, H * 0.52, 8, TRUNK);
  addPrism(m, [0, H * 0.44, 0], 0.17, 0.115, H * 0.58, 7, TRUNK);

  // 一级枝：先往外斜再上扬，把树冠撑成一把不规则的伞
  const nMain = 5;
  for (let i = 0; i < nMain; i++) {
    const a = (i / nMain) * Math.PI * 2 + rand() * 0.75;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const baseY = H * 0.60 + rand() * 0.72;
    const out = (0.70 + rand() * 0.60) * c;
    const rise = (1.00 + rand() * 0.62) * c;
    const base = [0, baseY, 0];
    const mid = [ca * out * 0.54, baseY + rise * 0.50, sa * out * 0.54];
    const tip = [ca * out, baseY + rise, sa * out];
    addLimb(m, base, mid, 0.098, 0.060, 5, TRUNK);
    addLimb(m, mid, tip, 0.060, 0.024, 4, TRUNK);

    // 二级枝：一根主枝上分两三根，梢头挂叶簇
    const subs = 2 + (rand() < 0.55 ? 1 : 0);
    for (let k = 0; k < subs; k++) {
      const f = 0.42 + k * (0.56 / Math.max(1, subs - 1));
      const p = [
        base[0] + (tip[0] - base[0]) * f,
        base[1] + (tip[1] - base[1]) * f,
        base[2] + (tip[2] - base[2]) * f,
      ];
      const a2 = a + (k - (subs - 1) / 2) * 0.80 + (rand() - 0.5) * 0.5;
      const reach = (0.40 + rand() * 0.42) * c;
      const up2 = (0.26 + rand() * 0.40) * c;
      const tip2 = [p[0] + Math.cos(a2) * reach, p[1] + up2, p[2] + Math.sin(a2) * reach];
      addLimb(m, p, tip2, 0.040, 0.013, 4, TRUNK);
      addLeafCluster(m, rand, tip2, (0.30 + rand() * 0.16) * c,
        10 + Math.floor(rand() * 4), 0.40 * shape.cardSize, 0);
    }
    // 主枝中段也压一团，冠内不至于空得能看穿
    addLeafCluster(m, rand, mid, (0.28 + rand() * 0.13) * c, 7,
      0.38 * shape.cardSize, 0, { dark: 0.20 });
  }

  // 冠心：几团很暗的实心球。叶卡之间总有缝，缝里必须看到暗部而不是天空
  addBlob(m, 0, H + 0.60 * c, 0, 0.76 * c, [0.13, 0.17, 0.13], 1, 0.94, 0.10, 1, true, CORE_UV);
  addBlob(m, 0.44 * c, H + 0.24 * c, 0.30 * c, 0.52 * c, [0.11, 0.15, 0.12], 1, 0.94, 0.10, 1, true, CORE_UV);
  addBlob(m, -0.48 * c, H + 0.38 * c, -0.26 * c, 0.48 * c, [0.12, 0.16, 0.12], 1, 0.94, 0.10, 1, true, CORE_UV);

  // 冠顶再挑几团出去，把球的轮廓彻底打散
  for (let i = 0; i < 5; i++) {
    const a = rand() * 6.28;
    const rr = (0.92 + rand() * 0.34) * c;
    addLeafCluster(m, rand,
      [Math.cos(a) * rr, H + (0.42 + rand() * 0.72) * c, Math.sin(a) * rr],
      (0.20 + rand() * 0.12) * c, 5 + Math.floor(rand() * 3),
      0.36 * shape.cardSize, 0, { dark: 0.05 });
  }
  // 零散飞叶：树冠边缘不再是一条光滑曲线
  for (let i = 0; i < 16; i++) {
    const a = rand() * 6.28;
    const rr = (1.02 + rand() * 0.46) * c;
    const shade = 0.52 + rand() * 0.44;
    addCard(m, [Math.cos(a) * rr, H + (0.20 + rand() * 1.05) * c, Math.sin(a) * rr],
      normalize3([Math.cos(a), 0.35 + rand() * 0.75, Math.sin(a)]),
      0.32 * shape.cardSize, rand() * 6.28, 0,
      [shade, shade * 1.03, shade * 0.90], 0.9);
  }

  // 春季花簇：贴着冠面撒一圈粉白小球，远看是"满树开花"而不是粉色树冠
  if (shape.blossom > 0.05) {
    const n = Math.round(150 * shape.blossom);
    for (let i = 0; i < n; i++) {
      const yy = 1 - (i / (n - 1)) * 2;
      const rad = Math.sqrt(Math.max(0, 1 - yy * yy));
      const th = i * 2.399963;
      const shell = 0.96 + rand() * 0.20;
      const R = 1.10 * c;
      const cx = Math.cos(th) * rad * R * shell;
      const cy = H + 0.55 * c + yy * R * shell * 0.80;
      const cz = Math.sin(th) * rad * R * shell;
      const warm = rand();
      // 粉白相间。压暗一点，否则在太阳下直接过曝成白点
      const col = warm < 0.34
        ? [0.94, 0.84, 0.86]
        : [0.94, 0.56 + warm * 0.28, 0.62 + warm * 0.24];
      addBlob(m, cx, cy, cz, 0.070 + rand() * 0.070, col, 0, 0.8, 0.14, 0, true);
    }
  }
  return m;
}

// 秃枝：秋天一半的树只剩枝干，冬天再挂上雪团
function buildBare(rand, snow, leafy) {
  const m = newMesh();
  addPrism(m, [0, -0.08, 0], 0.24, 0.12, 2.15, 7, TRUNK);
  const dirs = [
    [0.80, 0.60, 0.40], [-0.90, 0.75, -0.20], [0.30, 0.90, -0.70],
    [-0.50, 0.95, 0.60], [0.10, 1.05, 0.10],
  ];
  for (const [dx, dy, dz] of dirs) {
    const len = 1.35 + rand() * 0.95;
    const baseY = 1.25 + rand() * 0.95;
    const tip = addBranch(m, [0, baseY, 0], dx, dy, dz, len, 0.075, 0.030, TRUNK, 5);
    // 主枝上压一段积雪，冬天整根枝是白的，不是只在梢头点一下
    if (snow) {
      const segs = 2 + Math.floor(rand() * 2);
      for (let s = 0; s < segs; s++) {
        const f = 0.30 + s * 0.26;
        addBlob(m, (tip[0] - 0) * f, baseY + (tip[1] - baseY) * f + 0.04, tip[2] * f,
          0.10 + rand() * 0.08, SNOW, 0, 0.60, 0.16, 0, true);
      }
    }
    const twigs = 3 + Math.floor(rand() * 2);
    for (let i = 0; i < twigs; i++) {
      const ang = rand() * 6.28;
      const tdx = Math.cos(ang) * 0.85;
      const tdz = Math.sin(ang) * 0.85;
      const tlen = 0.50 + rand() * 0.55;
      const tip2 = addBranch(m, tip, tdx, 0.95, tdz, tlen, 0.024, 0.008, TRUNK, 4);
      // 三级细枝：秃树只有两级枝，剪影就是几根火柴棍
      for (let j = 0; j < 2; j++) {
        const ang2 = ang + (rand() - 0.5) * 2.4;
        const t2len = 0.26 + rand() * 0.30;
        const tip3 = addBranch(m, tip2, Math.cos(ang2) * 0.8, 0.9, Math.sin(ang2) * 0.8,
          t2len, 0.009, 0.004, TRUNK, 3);
        if (snow) {
          addBlob(m, tip3[0], tip3[1] + 0.03, tip3[2], 0.09 + rand() * 0.07,
            SNOW, 0, 0.55, 0.15, 0, true);
        } else if (leafy && rand() < 0.5) {
          const shade = 0.55 + rand() * 0.42;
          addCard(m, tip3, normalize3([Math.cos(ang2) * 0.5, 0.7, Math.sin(ang2) * 0.5]), 0.40,
            rand() * 6.28, 0, [shade, shade * 0.96, shade * 0.9], 0.9);
        }
      }
    }
  }
  // 秋天枝上还会挂一些没掉的叶子
  if (!snow && leafy) {
    for (let i = 0; i < 20; i++) {
      const a = rand() * 6.28;
      const r = 0.5 + rand() * 1.4;
      const y = 2.0 + rand() * 1.6;
      const n = normalize3([Math.cos(a), 0.45 + rand() * 0.5, Math.sin(a)]);
      const shade = 0.55 + rand() * 0.4;
      addCard(m, [Math.cos(a) * r, y, Math.sin(a) * r], n, 0.52,
        rand() * 6.28, 0, [shade, shade * 0.92, shade * 0.85], 0.9);
    }
  }
  return m;
}

function buildRock(rand) {
  const m = newMesh();
  const { verts, faces } = icosphere(2);
  // 顶点噪声位移：棱角来自真实起伏，不是少画几根线
  const disp = verts.map((v) => {
    const k = 0.82 + Math.sin(v[0] * 3.7 + v[1] * 5.1) * 0.16 + rand() * 0.22;
    return [v[0] * k, v[1] * k * 0.62, v[2] * k];
  });
  for (const f of faces) {
    m.tri(disp[f[0]], disp[f[1]], disp[f[2]], [1, 1, 1], 0);
  }
  return m;
}

// 雪堆：扁平的圆丘，边缘用噪声咬碎，堆在岸边和树根
function buildMound(rand) {
  const m = newMesh();
  // 细分只给 1 级：雪堆数量上千，轮廓靠平滑法线撑住就够了
  addBlob(m, 0, 0, 0, 1.0, SNOW, 0, 0.17, 0.30, 1, true);
  return m;
}

function buildGrass(rand) {
  const m = newMesh();
  // 判断草丛大小只能看世界尺寸：一棵树约 4 单位高，草就该只有 0.3 上下。
  // 之前这里长了 1.5 单位，近景直接是一片龙舌兰
  const n = 9;
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2 + rand() * 0.7;
    const h = 0.15 + rand() * 0.13;
    const shade = 0.78 + rand() * 0.32;
    addBlade(m, ang, 0.28 + rand() * 0.40, h, 0.013 + rand() * 0.009,
      [shade, shade * 1.03, shade * 0.88]);
  }
  // 中间再插两片高的，草丛的顶不是齐平的
  for (let i = 0; i < 2; i++) {
    const ang = rand() * 6.28;
    const shade = 0.9 + rand() * 0.2;
    addBlade(m, ang, 0.18 + rand() * 0.20, 0.28 + rand() * 0.12, 0.011 + rand() * 0.006,
      [shade, shade * 1.02, shade * 0.9]);
  }
  return m;
}

function buildFlower(rand) {
  const m = newMesh();
  for (let i = 0; i < 3; i++) {
    const a = rand() * 6.28;
    const r = rand() * 0.12;
    addCard(m, [Math.cos(a) * r, 0.20 + rand() * 0.12, Math.sin(a) * r],
      [Math.cos(a) * 0.4, 1, Math.sin(a) * 0.4], 0.20, rand() * 6.28, 0, [1, 1, 1], 1);
  }
  return m;
}

// 落叶堆：几片近水平的小叶卡叠在一起，实例化后就是一堆叶子
function buildLitter(rand) {
  const m = newMesh();
  for (let i = 0; i < 6; i++) {
    const a = rand() * 6.28;
    const r = rand() * 0.34;
    const shade = 0.72 + rand() * 0.36;
    addCard(m, [Math.cos(a) * r, 0.015 + rand() * 0.09, Math.sin(a) * r],
      normalize3([Math.cos(a) * 0.35, 1, Math.sin(a) * 0.35]),
      0.24 + rand() * 0.14, rand() * 6.28, 0, [shade, shade * 0.96, shade * 0.9], 1);
  }
  return m;
}

function buildCloud(rand) {
  const m = newMesh();
  const puffs = [
    [0, 0.2, 0, 1.0], [0.95, 0.05, 0.15, 0.72], [-0.9, 0.0, -0.1, 0.68],
    [0.45, 0.62, -0.28, 0.62], [-0.42, 0.55, 0.22, 0.56], [1.5, -0.05, -0.2, 0.44],
  ];
  for (const [x, y, z, r] of puffs) {
    addBlob(m, x, y, z, r, [1, 1, 1], 0, 0.82, 0.05 + rand() * 0.06, 1, true);
  }
  return m;
}

// 粒子面片：真正朝向在顶点着色器里按相机做 billboard，uv.z 是形状种类
function buildParticleQuad(kind) {
  const m = newMesh();
  const n = [0, 0, 1];
  const a = [-0.5, -0.5, 0];
  const b = [0.5, -0.5, 0];
  const c = [0.5, 0.5, 0];
  const d = [-0.5, 0.5, 0];
  const ua = [0, 0, kind];
  const ub = [1, 0, kind];
  const uc = [1, 1, kind];
  const ud = [0, 1, kind];
  m.triN(a, b, c, [1, 1, 1], 1, n, n, n, ua, ub, uc);
  m.triN(c, d, a, [1, 1, 1], 1, n, n, n, uc, ud, ua);
  return m;
}

export function buildMeshes() {
  const out = {
    rock: buildRock(mulberry32(2025)).build(),
    mound: buildMound(mulberry32(77)).build(),
    litter: buildLitter(mulberry32(91)).build(),
    grass: buildGrass(mulberry32(2025)).build(),
    flower: buildFlower(mulberry32(2025)).build(),
    cloud: buildCloud(mulberry32(2025)).build(),
    petal: buildParticleQuad(0).build(),
    leafFall: buildParticleQuad(1).build(),
    snowflake: buildParticleQuad(2).build(),
  };
  // 每个季节一套树：几何随季节长，不是同一个模型换颜色
  SEASONS.forEach((s, i) => {
    const rand = mulberry32(2025 + i * 7919);
    out['conifer' + i] = buildConifer(rand, s.shape).build();
    out['broadleaf' + i] = s.shape.canopy > 0.02 ? buildBroadleaf(rand, s.shape).build() : null;
    out['bare' + i] = s.shape.bare > 0.02
      ? buildBare(rand, s.shape.snowBranch > 0.5, s.shape.canopy < 0.4).build()
      : null;
  });
  return out;
}

// 实例属性：偏移 xyz、缩放、绕 Y 旋转、色偏 rgb —— 共 8 个 float
function push(arr, x, y, z, scale, rot, tint) {
  arr.push(x, y, z, scale, rot, tint[0], tint[1], tint[2]);
}

export function buildScatter(terrain, seed, seasonIndex = 0) {
  const shape = SEASONS[seasonIndex].shape;
  const rand = mulberry32(seed * 977 + 11 + seasonIndex * 4513);
  const clump = createPerlin(seed * 31 + 5);
  const meadow = createPerlin(seed * 57 + 23);
  const conifer = [];
  const broadleaf = [];
  const bare = [];
  const rocks = [];
  const grass = [];
  const flowers = [];
  const litter = [];
  const mounds = [];
  const particles = [];
  const half = 300;

  // 树与石头：低频噪声成片分布，草甸和林地才有区别
  // 世界从 240 米扩到 720 米后，格子间距同比放大，免得实例数涨 9 倍把帧率拖死
  const STEP = 4.6;
  for (let z = -half; z <= half; z += STEP) {
    for (let x = -half; x <= half; x += STEP) {
      const px = x + (rand() - 0.5) * STEP * 0.95;
      const pz = z + (rand() - 0.5) * STEP * 0.95;
      const r = rand();
      if (!insideTile(px, pz, 5)) continue;
      const s = terrain.sample(px, pz);
      if (!s || s.h < SEA + 0.02) continue;
      if (s.path < 4.2) continue;

      const forest = fbm(clump, px * 0.014, pz * 0.014, 3);

      if (s.slope > 1.55) {
        if (r < 0.42) {
          const sc = 0.5 + rand() * 1.1;
          push(rocks, px, s.y, pz, sc, rand() * 6.28, [0.9 + rand() * 0.2, 0.9, 0.9]);
        }
        continue;
      }

      const treeChance = Math.max(0, forest - 0.46) * 4.8 + (r < 0.03 ? 1.0 : 0);
      if (treeChance > 0 && s.slope < 1.2 && s.h < 0.9 && r < treeChance) {
        const sc = (0.7 + rand() * 0.8) * shape.treeScale;
        const rot = rand() * 6.28;
        const tint = [0.78 + rand() * 0.34, 0.86 + rand() * 0.26, 0.72 + rand() * 0.34];
        const isConifer = s.h > 0.76 || rand() < 0.20;
        if (isConifer) {
          push(conifer, px, s.y, pz, sc * 1.1, rot, tint);
        } else if (rand() < shape.bare) {
          // 秋季/冬季：这部分树只剩枝干，轮廓和旁边的树完全不同
          const deciduous = [0.9 + rand() * 0.2, 0.85 + rand() * 0.2, 0.8 + rand() * 0.2];
          push(bare, px, s.y, pz, sc, rot, deciduous);
        } else {
          push(broadleaf, px, s.y, pz, sc, rot, tint);
        }

        // 树根周围落一层：春是花瓣，秋是落叶，冬没有
        if (shape.litter > 0.05) {
          const rounds = shape.litter > 0.5 ? 7 : 2;
          for (let k = 0; k < rounds; k++) {
            const la = rand() * 6.28;
            const lr = 0.4 + rand() * 2.6;
            const lx = px + Math.cos(la) * lr;
            const lz = pz + Math.sin(la) * lr;
            const ls = terrain.sample(lx, lz);
            if (ls && ls.h > SEA + 0.02 && ls.path > 2.4) {
              push(litter, lx, ls.y + 0.03, lz, 0.55 + rand() * 0.95, rand() * 6.28, [1, 1, 1]);
            }
          }
        }
        // 冬天树根被雪埋一圈
        if (shape.snowMound > 0.5 && rand() < 0.45) {
          push(mounds, px, s.y - 0.16, pz, 0.7 + rand() * 0.8, rand() * 6.28, [1, 1, 1]);
        }
        continue;
      }

      if (r < 0.055) {
        // 小碎石：贴地散着，近景的草地上有东西可看，不是一张绿纸
        const sc = 0.16 + rand() * 0.38;
        push(rocks, px, s.y - 0.03, pz, sc, rand() * 6.28, [0.92, 0.9 + rand() * 0.15, 0.9]);
      }
    }
  }

  // 草：细网格铺满草地，成片浓一点，林下稀一点；密度按季节缩放
  const GSTEP = 2.5;
  const gDensity = shape.grass.density;
  for (let z = -half; z <= half; z += GSTEP) {
    for (let x = -half; x <= half; x += GSTEP) {
      const px = x + (rand() - 0.5) * GSTEP;
      const pz = z + (rand() - 0.5) * GSTEP;
      const r = rand();
      if (!insideTile(px, pz, 3)) continue;
      const s = terrain.sample(px, pz);
      if (!s || s.h < SEA + 0.012 || s.h > 0.82) continue;
      const bank = s.river < 14 ? 1 : 0;
      const dense = fbm(meadow, px * 0.05, pz * 0.05, 2);
      // 土路边缘：草不齐，露一点碎石和半截草根
      if (s.path > 1.9 && s.path < 3.2 && rand() < 0.10) {
        push(rocks, px, s.y - 0.03, pz, 0.13 + rand() * 0.20, rand() * 6.28,
          [0.95, 0.9 + rand() * 0.12, 0.86]);
      }
      if (s.path < 2.2) continue;
      if (s.slope > 1.35) continue;
      if (r > (0.72 + dense * 0.30 + bank * 0.10) * gDensity) continue;

      const sc = 0.62 + rand() * 0.78;
      const tint = [0.80 + rand() * 0.34, 0.86 + rand() * 0.26, 0.72 + rand() * 0.34];
      push(grass, px, s.y - 0.05, pz, sc, rand() * 6.28, tint);

      // 花：只落在成片的草甸上
      if (rand() < 0.06 + dense * 0.14) {
        push(flowers, px + (rand() - 0.5) * 0.8, s.y, pz + (rand() - 0.5) * 0.8,
             0.55 + rand() * 0.7, rand() * 6.28, [1, 1, 1]);
      }
    }
  }

  // 秋天在草地上成堆铺落叶：不是均匀撒点，而是一堆一堆
  if (shape.litter > 0.6) {
    for (let i = 0; i < 170; i++) {
      const px = (rand() - 0.5) * 2 * half;
      const pz = (rand() - 0.5) * 2 * half;
      const s = terrain.sample(px, pz);
      if (!s || s.h < SEA + 0.03 || s.path < 3.2 || s.slope > 1.3) continue;
      const pile = 7 + Math.floor(rand() * 9);
      for (let k = 0; k < pile; k++) {
        const a = rand() * 6.28;
        const rr = Math.sqrt(rand()) * 1.25;
        const lx = px + Math.cos(a) * rr;
        const lz = pz + Math.sin(a) * rr;
        const ls = terrain.sample(lx, lz);
        if (!ls) continue;
        push(litter, lx, ls.y + 0.02 + rand() * 0.07, lz,
          0.6 + rand() * 0.9, rand() * 6.28, [1, 1, 1]);
      }
    }
  }

  // 冬天的雪坎：贴着河岸与坡脚堆，地形上多出一层实体积雪
  if (shape.snowMound > 0.5) {
    const MSTEP = 3.6;
    for (let z = -half; z <= half; z += MSTEP) {
      for (let x = -half; x <= half; x += MSTEP) {
        const px = x + (rand() - 0.5) * MSTEP;
        const pz = z + (rand() - 0.5) * MSTEP;
        if (!insideTile(px, pz, 2)) continue;
        const s = terrain.sample(px, pz);
        if (!s || s.h < SEA + 0.005) continue;
        if (s.path < 2.6) continue;
        const bank = s.river < 9.5;
        const edge = Math.abs(px) > half - 8 || Math.abs(pz) > half - 8;
        // 只在岸边、地块边缘和坡脚堆雪坎，满地白疙瘩会像蘑菇
        const foot = s.slope > 1.0 && rand() < 0.22;
        if (!bank && !edge && !foot) continue;
        if (rand() < 0.42) continue;
        const sc = 0.8 + rand() * 1.3;
        push(mounds, px, s.y - 0.14, pz, sc, rand() * 6.28, [1, 1, 1]);
      }
    }
  }

  // 飘落粒子：春花瓣 / 秋落叶 / 冬雪，顶点着色器按 uTime 做下落与翻转
  const pCount = shape.particleCount | 0;
  for (let i = 0; i < pCount; i++) {
    const a = rand() * 6.28;
    const r = Math.sqrt(rand()) * 58;
    // 色偏在实例上做，同一批粒子也能有深浅不一的颜色
    const tint = [0.86 + rand() * 0.22, 0.84 + rand() * 0.24, 0.82 + rand() * 0.26];
    push(particles, Math.cos(a) * r, 3.5 + rand() * 22, Math.sin(a) * r,
      0.7 + rand() * 1.0, rand() * 6.28, tint);
  }

  // 云：绕着地块慢慢转，高度错开
  const clouds = [];
  for (let i = 0; i < 5; i++) {
    clouds.push({
      a: (i / 5) * Math.PI * 2 + rand() * 0.7,
      radius: 96 + rand() * 58,
      y: 70 + rand() * 20,
      scale: 6 + rand() * 4,
      speed: 0.035 + rand() * 0.05,
    });
  }

  const f32 = (a) => new Float32Array(a);
  return {
    conifer: f32(conifer),
    broadleaf: f32(broadleaf),
    bare: f32(bare),
    rocks: f32(rocks),
    grass: f32(grass),
    flowers: f32(flowers),
    litter: f32(litter),
    mounds: f32(mounds),
    particles: f32(particles),
    clouds,
  };
}
