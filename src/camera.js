// camera.js —— 双相机：飞行（自由升降）与漫游（贴地行走）
// 视角输入：点一下画面进入控制（Pointer Lock，之后只晃鼠标就转向，不用按住鼠标键），
// 再点一下退出控制；浏览器拒绝锁定时自动退回"按住左键拖动"的老办法。
import { insideTile, TILE_HALF, TILE_POW, WORLD_LIMIT } from './terrain.js';

const FLY_SPEED = 34;
const WALK_SPEED = 11;
const EYE = 1.7;          // 漫游时眼睛离地的高度
const CLEAR = 1.8;        // 飞行时离地最小间隙：比这更低就会看到地形背面 / 水面内侧，也就是"穿模"
const SENS_DEFAULT = 0.004;   // 弧度 / 像素，和原来拖动时的手感一致
const SENS_MIN = 0.0008;      // ［ ］ 键能调到的手感范围
const SENS_MAX = 0.02;
const CLICK_SLOP = 6;     // 按下到松开之间移动超过这么多像素，就不当成"单击"

// 把 (x, z) 沿中心方向推回可行走范围内：720 米世界里再往外就是沉到水下的海岸
function clampToTile(x, z, margin = 3) {
  const half = Math.min(TILE_HALF - margin, WORLD_LIMIT);
  const r = Math.pow(Math.abs(x) / half, TILE_POW) + Math.pow(Math.abs(z) / half, TILE_POW);
  if (r <= 1) return [x, z];
  const k = Math.pow(1 / r, 1 / TILE_POW);
  return [x * k, z * k];
}

export function createCamera(canvas) {
  const cam = {
    pos: vec3(-84, 44, 86),
    yaw: 0,
    pitch: 0,
    mode: 'fly',
    ground: null,   // main 里塞进 terrain.heightAt
    locked: false,  // 是否正处于"控制中"（鼠标已被画面锁住）
    sens: SENS_DEFAULT,   // 鼠标灵敏度，可运行时调整（［ ］ 键）
  };

  // 初始朝向地形中心：3/4 视角压低机位，材质与细节才看得见
  const dir = normalize(subtract(vec3(0, 8, 0), cam.pos));
  cam.yaw = Math.atan2(dir[0], dir[2]);
  cam.pitch = Math.asin(dir[1]);

  const forward = () => vec3(
    Math.cos(cam.pitch) * Math.sin(cam.yaw),
    Math.sin(cam.pitch),
    Math.cos(cam.pitch) * Math.cos(cam.yaw)
  );

  // 转视角：漫游模式俯仰限到 ±1.2，飞行放到 ±1.45（都不至于翻过去）
  const look = (dx, dy) => {
    cam.yaw -= dx * cam.sens;
    const limit = cam.mode === 'walk' ? 1.2 : 1.45;
    cam.pitch = Math.max(-limit, Math.min(limit, cam.pitch - dy * cam.sens));
  };

  // 灵敏度随时可调：0.0008（很稳，适合长时间看地形）→ 0.02（很快，适合快速巡游）
  cam.setSens = (v) => {
    cam.sens = Math.max(SENS_MIN, Math.min(SENS_MAX, v));
    return cam.sens;
  };

  // ---------- 指针锁定：点一下进入控制，再点一下退出 ----------
  const canLock = !!canvas.requestPointerLock;
  let pressed = false;   // 左键是不是正按着
  let moved = 0;         // 这次按下累计移动了多少像素：拖过视角就不算"单击"

  if (canLock) {
    canvas.addEventListener('click', () => {
      if (moved > CLICK_SLOP) return;      // 刚在拖视角，别把它当成点按
      if (cam.locked) { cam.unlock(); return; }
      const r = canvas.requestPointerLock();
      if (r && typeof r.catch === 'function') r.catch(() => {});
    });
  }
  document.addEventListener('pointerlockchange', () => {
    cam.locked = document.pointerLockElement === canvas;
    canvas.style.cursor = cam.locked ? 'none' : '';
  });
  document.addEventListener('pointerlockerror', () => {
    // 有些环境（iframe 预览、被策略拦掉的浏览器）会拒绝锁定，这时退回拖拽并给个提示
    cam.locked = false;
    if (cam.onLockError) cam.onLockError();
  });

  cam.lock = () => {
    if (canLock && document.pointerLockElement !== canvas) canvas.requestPointerLock();
  };
  cam.unlock = () => { if (document.pointerLockElement) document.exitPointerLock(); };

  // ---------- 鼠标：控制中走 movementX/Y，未控制时按住左键拖动兜底 ----------
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    pressed = true;
    moved = 0;
    if (cam.locked) return;        // 控制中不需要拖动
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
  });
  window.addEventListener('mouseup', () => {
    pressed = false;
    dragging = false;
  });
  window.addEventListener('mousemove', (e) => {
    if (cam.locked) {
      // 控制中只看 movementX/Y，鼠标不会撞到屏幕边缘
      const mx = e.movementX || 0;
      const my = e.movementY || 0;
      if (pressed) moved += Math.abs(mx) + Math.abs(my);
      look(mx, my);
      return;
    }
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (pressed) moved += Math.abs(dx) + Math.abs(dy);
    look(dx, dy);
    lastX = e.clientX;
    lastY = e.clientY;
  });

  const keys = new Set();
  window.addEventListener('keydown', (e) => keys.add(e.code));
  window.addEventListener('keyup', (e) => keys.delete(e.code));

  // 地面 / 水面：水面上也不许钻下去，否则看到的是水面内侧的背面
  const floorAt = (x, z) => {
    if (!cam.ground) return 0;
    const g = cam.ground(x, z);
    return Number.isFinite(g) ? Math.max(g, 0) : 0;
  };

  const snapToGround = () => {
    const g = floorAt(cam.pos[0], cam.pos[2]);
    cam.pos[1] = g + EYE;
  };

  cam.setMode = (mode) => {
    cam.mode = mode;
    if (mode === 'walk') {
      cam.pitch = Math.max(-1.2, Math.min(1.2, cam.pitch));
      snapToGround();
    }
  };

  cam.update = (dt) => {
    const f = forward();
    const walk = cam.mode === 'walk';
    // 漫游时视线朝哪走哪，但只在水平面上推进，避免往地里钻
    const moveDir = walk ? normalize(vec3(f[0], 0, f[2] || 0.0001)) : f;
    const right = normalize(cross(moveDir, vec3(0, 1, 0)));
    let move = vec3(0, 0, 0);
    if (keys.has('KeyW')) move = add(move, moveDir);
    if (keys.has('KeyS')) move = subtract(move, moveDir);
    if (keys.has('KeyD')) move = add(move, right);
    if (keys.has('KeyA')) move = subtract(move, right);
    if (!walk) {
      if (keys.has('KeyQ')) move[1] += 1;   // Q 上升
      if (keys.has('KeyE')) move[1] -= 1;   // E 下降
    }
    if (length(move) > 0) {
      const speed = (walk ? WALK_SPEED : FLY_SPEED) * (keys.has('ShiftLeft') ? (walk ? 2.4 : 3) : 1);
      cam.pos = add(cam.pos, scale((speed * dt) / length(move), move));
    }

    // 别飞出地块，也别钻进地面
    const [cx, cz] = clampToTile(cam.pos[0], cam.pos[2]);
    cam.pos[0] = cx;
    cam.pos[2] = cz;
    if (walk) {
      snapToGround();
    } else if (cam.pos[1] < floorAt(cx, cz) + CLEAR) {
      cam.pos[1] = floorAt(cx, cz) + CLEAR;     // 下降顶到地面就停住
    }
  };

  cam.view = () => lookAt(cam.pos, add(cam.pos, forward()), vec3(0, 1, 0));
  cam.forward = forward;
  cam.projection = (aspect) => perspective(52, aspect, 0.5, 900);

  return cam;
}
