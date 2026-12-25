// ui.js —— 键盘控制 + 极简 HUD（原来的左侧参数面板已整体移除）
// 面板上所有滑条/按钮现在都挂到键盘上；按住不放会连发（浏览器按键重复），
// 而地形重建本来就有 130ms 防抖，所以连按不会一帧重建一次。
import { SEASONS, clockLabel, timeName } from './season.js';

// 每个参数的 [下限, 上限, 步长]，与原面板的取值范围严格一致
const LIMITS = {
  scale: [1.5, 8, 0.1],
  octaves: [2, 8, 1],
  amplitude: [0.4, 1.8, 0.05],
  fog: [0, 0.004, 0.0001],
  timeSpeed: [0.01, 0.25, 0.01],
};

export function buildHud(root, state, actions) {
  root.innerHTML = `
    <div class="hud-title">程序化地形 · 选题 4</div>
    <div class="hud-line" id="hud-env"></div>
    <div class="hud-line hud-dim" id="hud-params"></div>
    <div class="hud-line hud-dim" id="hud-perf"></div>
    <div class="hud-line hud-note" id="hud-note"></div>
    <div class="hud-keys">
      <b>单击画面</b> 进入控制（之后<b>只晃鼠标</b>转向，不用按住）· <b>再单击一次</b> 退出控制<br>
      <b>WASD</b> 移动 · <b>Shift</b> 加速 · <b>Q</b> 上升 · <b>E</b> 下降<br>
      <b>C</b> 飞行 ⇄ 漫游 · <b>1 2 3 4</b> 春 / 夏 / 秋 / 冬<br>
      <b>Z</b> 时间流动 · <b>← →</b> 时刻 · <b>Shift+← →</b> 微调 · <b>↑ ↓</b> 流速<br>
      <b>R</b> 换种子 · <b>U / I</b> 尺度 · <b>J / K</b> 倍频 · <b>B / N</b> 起伏 · <b>G / H</b> 雾<br>
      <b>［ / ］</b> 鼠标灵敏度 · <b>F</b> 隐藏 / 显示这块提示
    </div>
  `;

  const envEl = root.querySelector('#hud-env');
  const parEl = root.querySelector('#hud-params');
  const perfEl = root.querySelector('#hud-perf');
  const noteEl = root.querySelector('#hud-note');
  noteEl.style.display = 'none';
  const regen = () => { actions.onRegen(); actions.onChange(); };

  // 把一个参数朝 dir（+1 / -1）拨一格；返回是否真的变了（到边界就不该重建地形）
  function nudge(key, dir) {
    const [lo, hi, st] = LIMITS[key];
    const next = Math.min(hi, Math.max(lo, +(state[key] + dir * st).toFixed(6)));
    if (next === state[key]) return false;
    state[key] = next;
    return true;
  }

  // 数字键 1–4 → 四个季节（小键盘同样支持）
  const seasonKeys = {
    Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3,
    Numpad1: 0, Numpad2: 1, Numpad3: 2, Numpad4: 3,
  };

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;   // 别抢浏览器自己的快捷键
    const code = e.code;

    if (code in seasonKeys) {
      const i = seasonKeys[code];
      if (state.season !== i) {
        state.season = i;
        // 换季只重撒树/草/落叶/粒子，地形几何不动
        if (actions.onSeason) actions.onSeason(i);
        actions.onChange();
      }
      return;
    }

    switch (code) {
      case 'KeyC':
        state.camMode = state.camMode === 'walk' ? 'fly' : 'walk';
        actions.onCamera(state.camMode);
        actions.onChange();
        break;

      case 'KeyZ':
        // 时间流动开关（原来挂在空格上，空格在浏览器里容易误触滚动/翻页，换成 Z）
        state.playing = !state.playing;
        actions.onChange();
        break;

      case 'ArrowLeft':
      case 'ArrowRight': {
        e.preventDefault();
        // 默认 0.03（约 43 分钟），按住 Shift 变 0.01 做微调
        const d = (code === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 0.01 : 0.03);
        state.time = (state.time + d + 1) % 1;
        actions.onChange();
        break;
      }

      case 'ArrowUp':
      case 'ArrowDown':
        e.preventDefault();
        if (nudge('timeSpeed', code === 'ArrowUp' ? 1 : -1)) actions.onChange();
        break;

      case 'KeyR':
        state.seed = 1 + Math.floor(Math.random() * 99999);
        regen();
        break;

      case 'KeyU':
        if (nudge('scale', -1)) regen();
        break;
      case 'KeyI':
        if (nudge('scale', 1)) regen();
        break;

      case 'KeyJ':
        if (nudge('octaves', -1)) regen();
        break;
      case 'KeyK':
        if (nudge('octaves', 1)) regen();
        break;

      case 'KeyB':
        if (nudge('amplitude', -1)) regen();
        break;
      case 'KeyN':
        if (nudge('amplitude', 1)) regen();
        break;

      case 'KeyG':
        if (nudge('fog', -1)) actions.onChange();     // 雾只改 uniform，不重建地形
        break;
      case 'KeyH':
        if (nudge('fog', 1)) actions.onChange();
        break;

      case 'KeyF':
        root.classList.toggle('off');
        break;

      case 'BracketLeft':
      case 'BracketRight': {
        // 灵敏度按 1.15 倍步进：比线性加减小步更好调，取值范围 0.0008–0.02 弧度/像素
        const k = code === 'BracketRight' ? 1.15 : 1 / 1.15;
        const next = Math.max(0.0008, Math.min(0.02, +(state.sens * k).toFixed(5)));
        if (next !== state.sens) {
          state.sens = next;
          actions.onSens(next);
          actions.onChange();
        }
        break;
      }
    }
  });

  // 每帧只刷这一行（时间流动时调用），整块 HUD 不用重排
  function syncEnv() {
    const cam = state.camMode === 'walk' ? '漫游' : '飞行';
    const flow = state.playing ? ` · 流动 ×${state.timeSpeed.toFixed(2)}` : '';
    envEl.textContent =
      `${SEASONS[state.season].name} · ${clockLabel(state.time)} ${timeName(state.time)} · ${cam}${flow}`;
  }

  // fps 与当前渲染比例（main 每半秒喂一次）
  function setPerf(text) {
    perfEl.textContent = text;
  }

  // 一次性提示（例如浏览器拒绝指针锁定），5 秒后自动消失
  let noteTimer = 0;
  function notice(text) {
    noteEl.textContent = text;
    noteEl.style.display = text ? 'block' : 'none';
    clearTimeout(noteTimer);
    if (text) noteTimer = setTimeout(() => { notice(''); }, 5000);
  }

  function sync() {
    parEl.textContent =
      `种子 ${state.seed} · 尺度 ${state.scale.toFixed(1)} · 倍频 ${state.octaves}` +
      ` · 起伏 ${state.amplitude.toFixed(2)} · 雾 ${state.fog.toFixed(5)}` +
      ` · 灵敏度 ${state.sens.toFixed(4)}`;
    syncEnv();
  }

  sync();
  return { sync, syncEnv, setPerf, notice };
}
