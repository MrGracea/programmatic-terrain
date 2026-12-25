// season.js —— 四季色板与昼夜调制
// 季节不只是换颜色：积雪量、草的枯荣、花期、落叶都跟着走

export const SEASONS = [
  {
    id: 'spring',
    name: '春',
    // 色带顺序：水底、沙、草、岩、雪
    stops: [[0.20, 0.52, 0.52], [0.88, 0.82, 0.65], [0.46, 0.71, 0.34], [0.71, 0.68, 0.63], [0.97, 0.99, 1.00]],
    grassAlt: [0.60, 0.78, 0.42],
    cliff: [0.66, 0.61, 0.54],
    path: [0.86, 0.78, 0.60],
    snowLine: 1.02,
    snowAmount: 0.0,
    grassHeight: 1.0,
    skyTop: [0.33, 0.62, 0.95],
    skyHorizon: [0.94, 0.97, 1.00],
    paper: [0.90, 0.95, 1.00],
    sun: [1.00, 0.97, 0.90],
    ambient: [0.56, 0.62, 0.68],
    cloud: [1.00, 1.00, 1.00],
    waterShallow: [0.30, 0.68, 0.72],
    waterDeep: [0.06, 0.32, 0.52],
    tree: [0.36, 0.74, 0.34],
    conifer: [0.38, 0.62, 0.36],
    treeAlt: [0.54, 0.75, 0.46],       // 春季阔叶：新绿冠 + 粉色花簇
    flower: [0.99, 0.72, 0.80],
    flowerAmount: 1.0,
    leafAmount: 0.0,
    leafGround: [0.62, 0.80, 0.40],
    groundLitter: [0.97, 0.80, 0.86],
    rock: [0.66, 0.65, 0.61],
    bodyTint: [1.00, 1.00, 1.00],
    foam: [0.97, 1.00, 1.00],
    // 形态参数：不只看颜色，树冠密度、秃枝比例、地表物件都跟着季节换
    shape: {
      canopy: 1.00,          // 树冠半径与叶卡密度的倍率
      cardSize: 1.00,
      coniferDensity: 1.00,
      blossom: 1.00,         // 冠上花簇数量
      bare: 0.00,            // 阔叶树变成秃枝的比例
      snowBranch: 0.00,
      snowMound: 0.00,
      ice: 0.00,             // 河面封冻程度
      mud: 1.00,             // 河岸湿泥强度
      litter: 0.10,          // 地面落花/落叶层
      haze: 0.85,            // 雾浓度倍率（夏热雾、冬冷雾）
      treeScale: 1.00,
      grass: { lean: 0.42, width: 1.00, density: 1.00, height: 1.00 },
      particle: 'petal',
      particleCount: 700,
    },
  },
  {
    id: 'summer',
    name: '夏',
    stops: [[0.16, 0.46, 0.56], [0.87, 0.81, 0.64], [0.32, 0.62, 0.29], [0.62, 0.60, 0.55], [0.97, 0.99, 1.00]],
    grassAlt: [0.28, 0.56, 0.27],
    cliff: [0.70, 0.67, 0.60],
    path: [0.87, 0.80, 0.62],
    snowLine: 1.15,
    snowAmount: 0.0,
    grassHeight: 1.12,
    skyTop: [0.24, 0.58, 0.96],
    skyHorizon: [0.86, 0.95, 1.00],
    paper: [0.88, 0.94, 1.00],
    sun: [1.00, 0.99, 0.93],
    ambient: [0.48, 0.56, 0.66],
    cloud: [1.00, 1.00, 1.00],
    waterShallow: [0.24, 0.62, 0.66],
    waterDeep: [0.04, 0.26, 0.46],
    tree: [0.33, 0.74, 0.30],
    conifer: [0.28, 0.54, 0.28],
    treeAlt: [0.40, 0.70, 0.34],
    flower: [0.99, 0.92, 0.52],
    flowerAmount: 0.45,
    leafAmount: 0.0,
    leafGround: [0.34, 0.62, 0.28],
    groundLitter: [0.45, 0.62, 0.30],
    rock: [0.60, 0.59, 0.55],
    bodyTint: [1.00, 1.00, 1.00],
    foam: [0.95, 1.00, 1.00],
    shape: {
      canopy: 1.26,          // 夏天树冠更浓、更宽，地面被压出大片阴影
      cardSize: 1.14,
      coniferDensity: 1.22,
      blossom: 0.00,
      bare: 0.00,
      snowBranch: 0.00,
      snowMound: 0.00,
      ice: 0.00,
      mud: 0.25,
      litter: 0.05,
      haze: 1.65,            // 热雾：远景被蒸得发白
      treeScale: 1.06,
      grass: { lean: 0.50, width: 1.14, density: 1.18, height: 1.18 },
      particle: 'none',
      particleCount: 0,
    },
  },
  {
    id: 'autumn',
    name: '秋',
    stops: [[0.22, 0.44, 0.46], [0.88, 0.80, 0.60], [0.58, 0.50, 0.31], [0.66, 0.56, 0.44], [0.96, 0.94, 0.90]],
    grassAlt: [0.72, 0.60, 0.34],
    cliff: [0.68, 0.56, 0.44],
    path: [0.86, 0.74, 0.55],
    snowLine: 0.98,
    snowAmount: 0.0,
    grassHeight: 0.9,
    skyTop: [0.40, 0.56, 0.84],
    skyHorizon: [1.00, 0.88, 0.72],
    paper: [0.98, 0.94, 0.88],
    sun: [1.00, 0.89, 0.70],
    ambient: [0.60, 0.53, 0.47],
    cloud: [1.00, 0.97, 0.94],
    waterShallow: [0.42, 0.58, 0.52],
    waterDeep: [0.10, 0.28, 0.34],
    tree: [0.92, 0.52, 0.18],
    conifer: [0.34, 0.50, 0.28],
    treeAlt: [0.96, 0.70, 0.26],
    flower: [0.90, 0.56, 0.32],
    flowerAmount: 0.25,
    leafAmount: 1.0,
    leafGround: [0.88, 0.52, 0.20],
    groundLitter: [0.62, 0.29, 0.09],
    rock: [0.64, 0.55, 0.44],
    bodyTint: [1.00, 0.95, 0.88],
    foam: [0.98, 0.98, 0.96],
    shape: {
      canopy: 0.66,          // 叶子掉了一半，树冠明显收窄
      cardSize: 0.94,
      coniferDensity: 0.88,
      blossom: 0.03,
      bare: 0.44,            // 四成阔叶树只剩枝干
      snowBranch: 0.00,
      snowMound: 0.00,
      ice: 0.00,
      mud: 0.35,
      litter: 1.00,          // 地面铺满落叶，还堆成堆
      haze: 1.25,
      treeScale: 1.00,
      grass: { lean: 0.95, width: 1.22, density: 0.70, height: 0.82 },
      particle: 'leaf',
      particleCount: 900,
    },
  },
  {
    id: 'winter',
    name: '冬',
    stops: [[0.24, 0.38, 0.50], [0.94, 0.95, 0.98], [0.78, 0.84, 0.88], [0.44, 0.47, 0.52], [0.72, 0.78, 0.88]],
    grassAlt: [0.72, 0.78, 0.82],
    cliff: [0.40, 0.43, 0.49],
    path: [0.82, 0.84, 0.88],
    snowLine: 0.20,
    snowAmount: 1.0,
    grassHeight: 0.4,
    skyTop: [0.42, 0.58, 0.80],
    skyHorizon: [0.90, 0.95, 1.00],
    paper: [0.92, 0.96, 1.00],
    sun: [0.95, 0.97, 1.00],
    ambient: [0.54, 0.60, 0.70],
    cloud: [1.00, 1.00, 1.00],
    waterShallow: [0.56, 0.72, 0.80],
    waterDeep: [0.18, 0.34, 0.48],
    tree: [0.30, 0.44, 0.42],
    conifer: [0.26, 0.40, 0.36],
    treeAlt: [0.36, 0.50, 0.44],
    flower: [0.98, 0.99, 1.00],
    flowerAmount: 0.0,
    leafAmount: 0.0,
    leafGround: [0.70, 0.74, 0.78],
    groundLitter: [0.93, 0.96, 1.00],
    rock: [0.58, 0.62, 0.68],
    bodyTint: [0.96, 0.98, 1.00],
    foam: [0.94, 0.98, 1.00],
    exposure: 0.86,     // 雪面反射太强，冬天单独压一档曝光，暗部才留得住
    shape: {
      canopy: 0.00,          // 阔叶全秃，只剩挂雪枝干
      cardSize: 0.92,
      coniferDensity: 0.92,
      blossom: 0.00,
      bare: 1.00,
      snowBranch: 1.00,
      snowMound: 1.00,       // 岸边、树根、坡脚堆雪
      ice: 0.82,             // 河面封冻
      mud: 0.00,
      litter: 0.00,
      haze: 1.25,
      treeScale: 0.96,
      grass: { lean: 1.15, width: 0.90, density: 0.30, height: 0.38 },
      particle: 'snow',
      particleCount: 3000,
    },
  },
];

// 夜间的固定基调：偏冷的深蓝，避免四季在晚上都黑成一团
const NIGHT = {
  skyTop: [0.045, 0.07, 0.16],
  skyHorizon: [0.10, 0.14, 0.26],
  paper: [0.05, 0.07, 0.14],
  ambient: [0.15, 0.18, 0.30],
  sun: [0.45, 0.55, 0.85],
  cloud: [0.20, 0.24, 0.36],
  water: [0.06, 0.10, 0.18],
};

const DUSK = [1.00, 0.60, 0.36]; // 日出日落的暖调

// 调色板是按 sRGB 手写的，进管线前统一转成线性：
// 之后所有光照运算都在线性空间，最后由 composite 做 ACES + sRGB 编回
const lin = (x) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));
const lin3 = (c) => [lin(c[0]), lin(c[1]), lin(c[2])];

const COLOR_KEYS = [
  'grassAlt', 'cliff', 'path', 'skyTop', 'skyHorizon', 'paper', 'sun', 'ambient',
  'cloud', 'waterShallow', 'waterDeep', 'tree', 'conifer', 'treeAlt', 'flower',
  'leafGround', 'groundLitter', 'rock', 'bodyTint', 'foam',
];
for (const s of SEASONS) {
  s.stops = s.stops.map(lin3);
  for (const k of COLOR_KEYS) s[k] = lin3(s[k]);
}
const NIGHT_L = {};
for (const k of Object.keys(NIGHT)) NIGHT_L[k] = lin3(NIGHT[k]);
const DUSK_L = lin3(DUSK);

const mix3 = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const scale3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0 || 1e-6));
  return t * t * (3 - 2 * t);
};

// time: 0 午夜 / 0.25 日出 / 0.5 正午 / 0.75 日落
export function computeEnv(season, time) {
  const ang = 2 * Math.PI * (time - 0.25);
  const elDeg = 68 * Math.sin(ang);              // 太阳高度角，夜间为负
  const azDeg = 90 + 360 * (time - 0.25);        // 白天自东向西
  const el = (elDeg * Math.PI) / 180;
  const az = (azDeg * Math.PI) / 180;
  const sunDir = [
    Math.cos(el) * Math.sin(az),
    Math.sin(el),
    Math.cos(el) * Math.cos(az),
  ];

  // 昼夜强度：地平线以下还有一段余晖，所以下限不取到 0
  const day = smooth(-8, 16, elDeg);
  const dusk = clamp01(1 - Math.abs(elDeg) / 20);  // 接近地平线时最红

  const skyTop = mix3(NIGHT_L.skyTop, season.skyTop, day);
  let skyHorizon = mix3(NIGHT_L.skyHorizon, season.skyHorizon, day);
  skyHorizon = mix3(skyHorizon, DUSK_L, dusk * 0.5 * (0.35 + 0.65 * day));

  // HDR 太阳：总照度控制在 1 附近，ACES 才有中调，亮部才不会一路压到 0.9
  const sunI = 0.04 + 1.32 * day;
  const sunColor = scale3(mix3(NIGHT_L.sun, mix3(season.sun, DUSK_L, dusk * 0.65), day), sunI);

  // ambient 是给阴影区垫底的一点点补光，真正的环境色在着色器里由天顶/地平线算
  const ambient = scale3(mix3(NIGHT_L.ambient, season.ambient, day), 0.40);
  const ambientSky = scale3(skyTop, 0.30);
  const ambientHorizon = scale3(skyHorizon, 0.22);

  // 背景：渐变天空而不是一张白纸。天顶给足蓝，靠近地平线才淡下去
  const paper = mix3(NIGHT_L.paper, season.paper, day);
  const backdropTop = mix3(scale3(paper, 0.88), skyTop, 0.80 * day);
  const backdropBottom = mix3(paper, skyHorizon, 0.60 * day);

  return {
    sunDir,
    sunColor,
    ambient,
    ambientSky,
    ambientHorizon,
    skyTop,
    skyHorizon,
    backdropTop,
    backdropBottom,
    // 雾色贴着地平线走，远处才能和背景接得上
    fogColor: mix3(skyHorizon, paper, 0.25),
    cloudColor: mix3(NIGHT_L.cloud, season.cloud, day),
    waterShallow: mix3(NIGHT_L.water, season.waterShallow, day),
    waterDeep: mix3(scale3(NIGHT_L.water, 0.7), season.waterDeep, day),
    exposure: (1.0 + (1 - day) * 0.45) * (season.exposure || 1),
    stars: clamp01(1 - day * 1.7),
    sunElevation: elDeg,
    dayFactor: day,
  };
}

export function clockLabel(time) {
  const total = Math.round(((time % 1) + 1) % 1 * 1440);
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function timeName(time) {
  if (time < 0.22) return '深夜';
  if (time < 0.30) return '清晨';
  if (time < 0.45) return '上午';
  if (time < 0.55) return '正午';
  if (time < 0.72) return '午后';
  if (time < 0.80) return '黄昏';
  return '夜晚';
}
