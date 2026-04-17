/**
 * Present Wall — 沉浸式花园墙面
 * p5.js + MediaPipe Hand Landmarker；可选将摄像头作为底层预览叠入画布
 */

import {
  HandLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";

const TAU = Math.PI * 2;

// —— 可调参数（HUD 会生成滑块同步这些键）——
export const PARAMS = {
  breathSpeed: 0.0004,
  breathAmp: 0.14,
  idleWander: 0.42,
  globalPulse: 0.08,

  handLerpIn: 0.07,
  handLerpOut: 0.028,
  handLostMs: 900,

  vineCount: 14,
  vineGrow: 0.65,
  vineCurl: 0.11,
  vineMaxPts: 88,
  vineJitter: 0.35,
  vineThickness: 1.15,
  vineHueShift: 18,

  heatCols: 36,
  heatRows: 28,
  dwellAdd: 0.022,
  heatDecay: 0.986,
  heatBlurPass: 1,

  budChance: 0.34,
  budSize: 3.2,
  sproutChance: 0.08,

  velSmooth: 0.18,
  waveThresh: 0.022,
  /** 单帧位移超过此值（相对屏对角线）也触发挥动，用于捕捉快速甩手 */
  waveInstant: 0.038,
  waveCooldown: 480,
  rippleMaxR: 0.42,
  rippleLife: 95,
  rippleGrowth: 2.2,
  rippleCount: 3,
  dewBurst: 16,
  ringLayers: 5,

  traceFade: 0.994,
  activityDecay: 0.991,
  overlayStrength: 0.55,

  /** 在画布底层绘制摄像头画面（与镜像选项一致） */
  cameraPreview: true,
  /** 摄像头图层不透明度 0–1，越大越能看清自己 */
  cameraStrength: 0.92,
  /** 暗色罩层不透明度 0–255，越大画面越「花园化」、人像越淡 */
  cameraVeil: 88,

  /** —— Cube 沉浸空间（单墙投影上的浅透视与立体噪声）—— */
  cubeStrength: 0.9,
  /** 墙角张开，影响线框汇聚 */
  cubeYaw: 1,
  /** 视平线垂直偏移系数 */
  cubePitch: 0.35,
  /** 立体噪声沿 Z 向漂移速度 */
  cubeNoiseZ: 1,
  /** 手部位移带动整层有机物的视差强度 */
  cubeParallax: 1,
  /** 角点线框不透明度，0 关闭 */
  cubeWireAlpha: 0.07,
  /** 挥动涟漪压扁成“贴地”椭圆的程度 */
  ringGroundFlat: 0.42,

  mirror: true,
  showHeatDebug: false,
};

/** 用于「恢复默认」与防止滑块被拖到「全黑」无效区 */
const PARAMS_DEFAULT = JSON.parse(JSON.stringify(PARAMS));

/** @type {Map<string, HTMLInputElement>} */
const hudRanges = new Map();
let hudMirrorEl = null;
let hudHeatDbgEl = null;
let hudCamPrevEl = null;

let handLandmarker = null;
let lastVideoTime = -1;
let statusEl = null;
let hudCollapsed = false;

/** @type {{ x: number, y: number } | null} */
let rawHand = null;
/** @type {{ x: number, y: number } | null} */
let smoothHand = null;
let handPresent = false;
let handLostAt = 0;
let prevSmooth = null;
let velEma = 0;
let prevDn = 0;
let lastWaveAt = 0;
let globalActivity = 0;
/** 平滑后的视差偏移（屏幕空间），有机物在此坐标系内绘制再平移回屏幕 */
let cubeParallaxSm = { x: 0, y: 0 };

/** @type {number[][]} */
let heat;
let heatW = 0;
let heatH = 0;

function clampParams() {
  const n = (v, lo, hi, fallback) => {
    const x = Number(v);
    if (!Number.isFinite(x)) return fallback;
    return Math.min(hi, Math.max(lo, x));
  };
  PARAMS.breathSpeed = n(
    PARAMS.breathSpeed,
    0.00005,
    0.002,
    PARAMS_DEFAULT.breathSpeed
  );
  PARAMS.breathAmp = n(PARAMS.breathAmp, 0.02, 0.35, PARAMS_DEFAULT.breathAmp);
  PARAMS.idleWander = n(PARAMS.idleWander, 0.05, 1.2, PARAMS_DEFAULT.idleWander);
  PARAMS.handLerpIn = n(PARAMS.handLerpIn, 0.02, 0.2, PARAMS_DEFAULT.handLerpIn);
  PARAMS.handLerpOut = n(PARAMS.handLerpOut, 0.01, 0.08, PARAMS_DEFAULT.handLerpOut);
  PARAMS.vineCount = Math.round(n(PARAMS.vineCount, 4, 40, PARAMS_DEFAULT.vineCount));
  PARAMS.vineGrow = n(PARAMS.vineGrow, 0.2, 1.8, PARAMS_DEFAULT.vineGrow);
  PARAMS.vineCurl = n(PARAMS.vineCurl, 0.02, 0.28, PARAMS_DEFAULT.vineCurl);
  PARAMS.dwellAdd = n(PARAMS.dwellAdd, 0.005, 0.06, PARAMS_DEFAULT.dwellAdd);
  PARAMS.heatDecay = n(PARAMS.heatDecay, 0.96, 0.999, PARAMS_DEFAULT.heatDecay);
  PARAMS.waveThresh = n(PARAMS.waveThresh, 0.008, 0.06, PARAMS_DEFAULT.waveThresh);
  PARAMS.waveInstant = n(PARAMS.waveInstant, 0.015, 0.09, PARAMS_DEFAULT.waveInstant);
  PARAMS.waveCooldown = Math.round(
    n(PARAMS.waveCooldown, 200, 1200, PARAMS_DEFAULT.waveCooldown)
  );
  PARAMS.traceFade = n(PARAMS.traceFade, 0.985, 0.999, PARAMS_DEFAULT.traceFade);
  PARAMS.overlayStrength = n(
    PARAMS.overlayStrength,
    0.15,
    0.95,
    PARAMS_DEFAULT.overlayStrength
  );
  PARAMS.cameraStrength = n(
    PARAMS.cameraStrength,
    0.08,
    1,
    PARAMS_DEFAULT.cameraStrength
  );
  PARAMS.cameraVeil = Math.round(
    n(PARAMS.cameraVeil, 40, 250, PARAMS_DEFAULT.cameraVeil)
  );
}

function syncHudFromParams() {
  for (const [key, el] of hudRanges) {
    if (PARAMS[key] !== undefined && el) el.value = String(PARAMS[key]);
  }
  if (hudMirrorEl) hudMirrorEl.checked = PARAMS.mirror;
  if (hudHeatDbgEl) hudHeatDbgEl.checked = PARAMS.showHeatDebug;
  if (hudCamPrevEl) hudCamPrevEl.checked = PARAMS.cameraPreview;
}

function initHeat(cols, rows) {
  heatW = cols;
  heatH = rows;
  heat = Array.from({ length: cols }, () => Array(rows).fill(0));
}

function decayHeat() {
  const d = PARAMS.heatDecay;
  for (let i = 0; i < heatW; i++) {
    for (let j = 0; j < heatH; j++) {
      heat[i][j] *= d;
    }
  }
}

function addHeatAt(wx, wy, w, h, radiusPx, amount) {
  const cx = Math.floor((wx / w) * heatW);
  const cy = Math.floor((wy / h) * heatH);
  const r = Math.max(2, (radiusPx / w) * heatW);
  const r2 = r * r;
  for (let i = 0; i < heatW; i++) {
    for (let j = 0; j < heatH; j++) {
      const dx = i - cx;
      const dy = j - cy;
      if (dx * dx + dy * dy <= r2) {
        const falloff = 1 - (dx * dx + dy * dy) / r2;
        heat[i][j] += amount * falloff;
      }
    }
  }
}

function blurHeatPass() {
  const next = heat.map((col) => col.slice());
  for (let i = 1; i < heatW - 1; i++) {
    for (let j = 1; j < heatH - 1; j++) {
      let s = 0;
      let c = 0;
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          s += heat[i + di][j + dj];
          c++;
        }
      }
      next[i][j] = s / c;
    }
  }
  heat = next;
}

class Vine {
  constructor(p, i, total) {
    this.p = p;
    this.i = i;
    this.total = total;
    this.reset(true);
  }

  reset(initial) {
    const p = this.p;
    const w = p.width;
    const h = p.height;
    const a = (this.i / this.total) * Math.PI * 2 + (initial ? 0 : p.random(TAU));
    const r = initial ? p.random(40, Math.min(w, h) * 0.35) : p.random(60, Math.min(w, h) * 0.42);
    this.points = [];
    const sx = w * 0.5 + Math.cos(a) * r * 0.2;
    const sy = h * 0.5 + Math.sin(a) * r * 0.2;
    this.points.push({ x: sx, y: sy });
    this.ang = a + p.random(-0.8, 0.8);
    this.delayed = { x: sx, y: sy };
    this.hueOff = this.p.random(-PARAMS.vineHueShift, PARAMS.vineHueShift);
    this.thick = this.p.random(0.75, 1.35) * PARAMS.vineThickness;
    /** 抽象“立方体面片”索引，用于立体噪声不同切片 */
    this.face = this.i % 3;
  }

  step(target, hasTarget, activity, breath) {
    const p = this.p;
    const head = this.points[this.points.length - 1];
    const lerpAmt = hasTarget ? PARAMS.handLerpIn : PARAMS.handLerpOut;
    this.delayed.x += (target.x - this.delayed.x) * lerpAmt;
    this.delayed.y += (target.y - this.delayed.y) * lerpAmt;

    const cs = PARAMS.cubeStrength;
    const zSlice =
      p.frameCount * 0.0018 * PARAMS.cubeNoiseZ +
      breath * 1.65 +
      this.face * 8.31 +
      activity * 0.55 * cs;
    const nx = p.noise(
      head.x * 0.0027 + this.i + this.face * 14,
      head.y * 0.0027,
      zSlice
    );
    const ny = p.noise(
      head.y * 0.0027,
      head.x * 0.0027 + this.face * 11,
      zSlice + 3.2
    );
    let tx = this.delayed.x + (nx - 0.5) * PARAMS.vineCurl * (80 + activity * 120);
    let ty = this.delayed.y + (ny - 0.5) * PARAMS.vineCurl * (80 + activity * 120);

    if (!hasTarget) {
      const w = p.width;
      const h = p.height;
      const wander = PARAMS.idleWander * (40 + breath * 60);
      tx = head.x + Math.cos(this.ang) * PARAMS.vineGrow + (nx - 0.5) * wander;
      ty = head.y + Math.sin(this.ang) * PARAMS.vineGrow + (ny - 0.5) * wander;
      this.ang += (ny - 0.5) * PARAMS.vineJitter * 0.06;
    }

    let dx = tx - head.x;
    let dy = ty - head.y;
    const m = Math.hypot(dx, dy) || 1;
    dx = (dx / m) * PARAMS.vineGrow * (0.85 + activity * 0.35);
    dy = (dy / m) * PARAMS.vineGrow * (0.85 + activity * 0.35);

    const jx = (nx - 0.5) * PARAMS.vineJitter * (hasTarget ? 1.2 : 0.6);
    const jy = (ny - 0.5) * PARAMS.vineJitter * (hasTarget ? 1.2 : 0.6);

    this.points.push({
      x: head.x + dx + jx,
      y: head.y + dy + jy,
    });

    const maxPts = Math.floor(PARAMS.vineMaxPts * (0.85 + globalActivity * 0.25));
    while (this.points.length > maxPts) this.points.shift();

    if (
      head.x < -80 ||
      head.x > p.width + 80 ||
      head.y < -80 ||
      head.y > p.height + 80
    ) {
      this.reset(false);
    }
  }

  drawLayer(alphaMul, breath) {
    const p = this.p;
    if (this.points.length < 2) return;
    const baseA = (handPresent ? 0.38 : 0.14) + globalActivity * 0.22 + breath * 0.06;
    const hh = 128 + this.hueOff + breath * 8;
    p.noFill();
    p.stroke(hh % 360, 38, 72, baseA * alphaMul * 255);
    p.strokeWeight(this.thick * (0.8 + breath * 0.15));
    p.beginShape();
    for (const pt of this.points) p.vertex(pt.x, pt.y);
    p.endShape();
  }
}

/** @type {Vine[]} */
let vines = [];

class Ripple {
  constructor(x, y, p) {
    this.x = x;
    this.y = y;
    this.p = p;
    this.r = 0;
    this.life = PARAMS.rippleLife + p.random(-18, 28);
    this.lifeMax = Math.max(8, this.life);
    this.maxR = Math.min(p.width, p.height) * (PARAMS.rippleMaxR * p.random(0.75, 1.15));
    this.w = p.random(0.8, 1.8);
  }
  step() {
    this.r += PARAMS.rippleGrowth * (this.maxR / this.lifeMax);
    this.life--;
  }
  drawRipple() {
    const p = this.p;
    const t = Math.max(0, this.life / this.lifeMax);
    p.noFill();
    p.stroke(165, 40, 92, 120 * t * t);
    p.strokeWeight(this.w * (0.5 + t));
    p.circle(this.x, this.y, this.r * 2);
  }
}

/** @type {Ripple[]} */
let ripples = [];

class Dew {
  constructor(x, y, p) {
    this.x = x + p.random(-40, 40);
    this.y = y + p.random(-40, 40);
    this.vx = p.random(-0.35, 0.35);
    this.vy = p.random(0.25, 1.1);
    this.life = 120 + p.random(40);
    this.r = p.random(1.2, 3.2);
    this.p = p;
  }
  step() {
    this.x += this.vx;
    this.y += this.vy;
    this.vy += 0.02;
    this.life--;
  }
  drawDew() {
    const p = this.p;
    const t = this.life / 160;
    p.noStroke();
    p.fill(175, 25, 96, 200 * t * t);
    p.circle(this.x, this.y, this.r * (0.6 + t));
  }
}

/** @type {Dew[]} */
let dew = [];

class RingPath {
  constructor(cx, cy, p) {
    this.cx = cx;
    this.cy = cy;
    this.p = p;
    this.age = 0;
    this.layers = Math.floor(PARAMS.ringLayers + p.random(-1, 2));
    this.spin = p.random(-0.012, 0.012);
    this.a0 = p.random(TAU);
  }
  step() {
    this.age++;
    this.a0 += this.spin;
  }
  drawRings() {
    const p = this.p;
    const maxAge = 140;
    const t = 1 - this.age / maxAge;
    if (t <= 0) return;
    p.noFill();
    const flat =
      PARAMS.ringGroundFlat * PARAMS.cubeStrength + (1 - PARAMS.cubeStrength) * 0.92;
    for (let k = 0; k < this.layers; k++) {
      const rr = (k + 1) * 22 + this.age * 0.55;
      p.stroke(140 + k * 6, 35, 70, 90 * t * t * (1 - k / (this.layers + 2)));
      p.strokeWeight(0.6 + (1 - t));
      p.push();
      p.translate(this.cx, this.cy);
      p.rotate(this.a0 * 0.12 * PARAMS.cubeStrength);
      p.scale(1, flat);
      p.arc(
        0,
        0,
        rr * 2,
        rr * 2,
        this.a0 + k * 0.4,
        this.a0 + Math.PI * 1.25 + k * 0.2
      );
      p.pop();
    }
  }
  dead() {
    return this.age > 140;
  }
}

/** @type {RingPath[]} */
let rings = [];

function triggerWaveBurst(p, hx, hy, parallaxX, parallaxY) {
  const now = performance.now();
  if (now - lastWaveAt < PARAMS.waveCooldown) return;
  lastWaveAt = now;
  globalActivity = Math.min(1, globalActivity + 0.35);
  const lx = hx - parallaxX;
  const ly = hy - parallaxY;
  for (let i = 0; i < PARAMS.rippleCount; i++) {
    ripples.push(new Ripple(lx + p.random(-20, 20), ly + p.random(-20, 20), p));
  }
  const n = Math.floor(PARAMS.dewBurst * p.random(0.75, 1.2));
  for (let i = 0; i < n; i++) dew.push(new Dew(lx, ly, p));
  rings.push(new RingPath(lx, ly, p));
}

function drawCubeScaffold(p, w, h, bgHue, breath, activity) {
  const s = PARAMS.cubeStrength;
  const alpha = PARAMS.cubeWireAlpha * (0.3 + activity * 0.5 + Math.abs(breath) * 0.35);
  if (s < 0.02 || alpha < 0.001) return;
  p.push();
  p.blendMode(p.ADD);
  const vpX = w * 0.5 + cubeParallaxSm.x * 0.35;
  const vpY = h * (0.36 + PARAMS.cubePitch * 0.05 * s) + breath * 14;
  const yaw = PARAMS.cubeYaw * (0.26 + breath * 0.035) * s;
  const spread = Math.min(w, h) * (0.46 + activity * 0.07);
  p.noFill();
  p.stroke((bgHue + 38) % 360, 42, 52, alpha * 200);
  p.strokeWeight(0.55 * s);
  p.line(vpX, vpY, vpX - spread * (1 + yaw), h + 100);
  p.line(vpX, vpY, vpX + spread * (1 + yaw), h + 100);
  p.stroke((bgHue + 22) % 360, 32, 44, alpha * 130);
  p.strokeWeight(0.38 * s);
  p.line(vpX, vpY, vpX - spread * (0.74 + yaw * 0.45), -80);
  p.line(vpX, vpY, vpX + spread * (0.74 + yaw * 0.45), -80);
  const zd = spread * 0.2 * s;
  p.stroke((bgHue + 28) % 360, 28, 38, alpha * 85);
  p.strokeWeight(0.32 * s);
  p.beginShape();
  p.vertex(vpX - zd, vpY - zd * 0.75);
  p.vertex(vpX + zd, vpY - zd * 0.85);
  p.vertex(vpX + zd * 0.82, vpY + zd * 0.65);
  p.vertex(vpX - zd * 0.82, vpY + zd * 0.72);
  p.endShape(p.CLOSE);
  p.pop();
}

/** 摄像头走 DOM 全屏层 + 透明画布合成，避免 HSB 下 p.tint+p.image 把人像涂没 */
function syncCameraDom(video, streamOk) {
  if (!video) return;
  const show = PARAMS.cameraPreview && streamOk;
  if (show) {
    video.classList.add("cam-on");
    video.style.opacity = String(PARAMS.cameraStrength);
    video.style.transform = PARAMS.mirror ? "scaleX(-1)" : "none";
  } else {
    video.classList.remove("cam-on");
    video.style.opacity = "0";
    video.style.width = "1px";
    video.style.height = "1px";
    video.style.transform = "";
  }
}

function palmFromResult(lm, w, h) {
  const idx = [0, 5, 9, 13, 17];
  let x = 0;
  let y = 0;
  for (const i of idx) {
    x += lm[i].x;
    y += lm[i].y;
  }
  x /= idx.length;
  y /= idx.length;
  let px = x * w;
  let py = y * h;
  if (PARAMS.mirror) px = w - px;
  return { x: px, y: py };
}

async function setupHands() {
  const fileset = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
  );
  const make = (delegate) =>
    HandLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        delegate,
      },
      runningMode: "VIDEO",
      numHands: 2,
    });
  try {
    handLandmarker = await make("GPU");
  } catch (e) {
    console.warn("HandLandmarker GPU 回退 CPU", e);
    handLandmarker = await make("CPU");
  }
  return handLandmarker;
}

function bindHud() {
  const hud = document.getElementById("hud");
  const title = hud.querySelector("h1");
  title.addEventListener("click", () => {
    hudCollapsed = !hudCollapsed;
    hud.classList.toggle("collapsed", hudCollapsed);
  });

  const keys = [
    ["breathSpeed", 0.00005, 0.002, "呼吸速度"],
    ["breathAmp", 0.02, 0.35, "呼吸幅度"],
    ["idleWander", 0.05, 1.2, "无人时藤蔓漫游"],
    ["handLerpIn", 0.02, 0.2, "手跟随延迟(进入)"],
    ["handLerpOut", 0.01, 0.08, "手离开后惯性"],
    ["vineCount", 4, 40, "藤蔓条数", 1],
    ["vineGrow", 0.2, 1.8, "生长步长"],
    ["vineCurl", 0.02, 0.28, "卷曲噪声"],
    ["dwellAdd", 0.005, 0.06, "停留增密强度"],
    ["heatDecay", 0.96, 0.999, "热度衰减"],
    ["waveThresh", 0.008, 0.06, "挥动触发阈值(平滑速度)"],
    ["waveInstant", 0.015, 0.09, "瞬时甩动阈值"],
    ["waveCooldown", 200, 1200, "挥动冷却 ms", 1],
    ["traceFade", 0.985, 0.999, "离开后痕迹淡出"],
    ["overlayStrength", 0.15, 0.95, "雾面叠加强度"],
    ["cameraStrength", 0.08, 1, "摄像头可见度"],
    ["cameraVeil", 40, 250, "暗罩浓度(低=更看清脸)", 1],
  ];

  const box = document.getElementById("controls");
  const frag = document.createDocumentFragment();
  for (const row of keys) {
    const [k, lo, hi, label, step] = row;
    const lab = document.createElement("label");
    const span = document.createElement("span");
    span.textContent = `${label} (${k})`;
    const input = document.createElement("input");
    input.type = "range";
    input.min = lo;
    input.max = hi;
    input.step = step ? step : (hi - lo) / 200;
    input.value = PARAMS[k];
    hudRanges.set(k, input);
    input.addEventListener("input", () => {
      PARAMS[k] = parseFloat(input.value);
      clampParams();
      syncHudFromParams();
    });
    lab.appendChild(span);
    lab.appendChild(input);
    frag.appendChild(lab);
  }
  const row = document.createElement("div");
  row.className = "row";
  const mir = document.createElement("label");
  mir.innerHTML = '<span>镜像摄像头</span><input type="checkbox" checked />';
  hudMirrorEl = mir.querySelector("input");
  hudMirrorEl.addEventListener("change", (e) => {
    PARAMS.mirror = e.target.checked;
  });
  const dbg = document.createElement("label");
  dbg.innerHTML = '<span>调试热度图</span><input type="checkbox" />';
  hudHeatDbgEl = dbg.querySelector("input");
  hudHeatDbgEl.addEventListener("change", (e) => {
    PARAMS.showHeatDebug = e.target.checked;
  });
  const camL = document.createElement("label");
  camL.innerHTML = '<span>摄像头底层预览</span><input type="checkbox" checked />';
  hudCamPrevEl = camL.querySelector("input");
  hudCamPrevEl.addEventListener("change", (e) => {
    PARAMS.cameraPreview = e.target.checked;
  });
  row.appendChild(mir);
  row.appendChild(dbg);
  frag.appendChild(row);
  const rowCam = document.createElement("div");
  rowCam.className = "row";
  rowCam.style.gridTemplateColumns = "1fr";
  rowCam.appendChild(camL);
  frag.appendChild(rowCam);
  const resetRow = document.createElement("div");
  resetRow.style.marginTop = "10px";
  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.textContent = "恢复默认参数";
  resetBtn.style.cssText =
    "width:100%;padding:8px 10px;cursor:pointer;border-radius:4px;border:1px solid rgba(120,180,140,0.35);background:rgba(30,45,38,0.6);color:rgba(220,235,225,0.9);font-size:11px;";
  resetBtn.addEventListener("click", () => {
    Object.assign(PARAMS, JSON.parse(JSON.stringify(PARAMS_DEFAULT)));
    clampParams();
    syncHudFromParams();
  });
  resetRow.appendChild(resetBtn);
  frag.appendChild(resetRow);
  box.appendChild(frag);
  clampParams();
  syncHudFromParams();

  window.addEventListener("keydown", (e) => {
    if (e.key === "h" || e.key === "H") {
      hud.style.opacity = hud.style.opacity === "0" ? "1" : "0";
    }
  });

  document.body.addEventListener("dblclick", () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
    else document.exitFullscreen().catch(() => {});
  });
}

const sketch = (p) => {
  let video;
  let handsReady = false;
  /** @type {{ x: number, phase: number, wobble: number }[]} */
  let drips = [];

  p.setup = () => {
    p.createCanvas(p.windowWidth, p.windowHeight);
    p.canvas.style.backgroundColor = "transparent";
    p.colorMode(p.HSB, 360, 100, 100, 255);
    p.noiseDetail(4, 0.55);

    statusEl = document.getElementById("status");
    bindHud();

    initHeat(PARAMS.heatCols, PARAMS.heatRows);
    vines = [];
    for (let i = 0; i < PARAMS.vineCount; i++) vines.push(new Vine(p, i, PARAMS.vineCount));
    drips = [];
    const nD = 28;
    for (let i = 0; i < nD; i++) {
      drips.push({
        x: (i + 0.5) * (p.width / nD) + p.random(-20, 20),
        phase: p.random(TAU),
        wobble: p.random(0.4, 1.6),
      });
    }

    video = document.getElementById("cam");
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: 1280, height: 720 },
          audio: false,
        });
        video.srcObject = stream;
        await video.play();
        statusEl.textContent = "加载手势模型…";
        await setupHands();
        handsReady = true;
        statusEl.textContent = "";
        statusEl.style.opacity = "0";
      } catch (err) {
        console.error(err);
        statusEl.textContent = "摄像头或模型不可用 — 纯呼吸模式";
        handsReady = false;
      }
    })();
  };

  p.windowResized = () => {
    p.resizeCanvas(p.windowWidth, p.windowHeight);
    p.canvas.style.backgroundColor = "transparent";
    if (drips.length) {
      const nD = drips.length;
      for (let i = 0; i < nD; i++) {
        drips[i].x = (i + 0.5) * (p.width / nD);
      }
    }
  };

  p.draw = () => {
    if (!heat || heatW === 0) return;
    clampParams();

    const w = p.width;
    const h = p.height;
    const t = p.millis();
    const breath = Math.sin(t * PARAMS.breathSpeed * 1000) * PARAMS.breathAmp;
    const pulse = Math.sin(t * PARAMS.breathSpeed * 670) * PARAMS.globalPulse;

    rawHand = null;
    if (handsReady && handLandmarker && video.readyState >= 2) {
      if (lastVideoTime !== video.currentTime) {
        lastVideoTime = video.currentTime;
        const res = handLandmarker.detectForVideo(video, performance.now());
        if (res.landmarks && res.landmarks.length > 0) {
          rawHand = palmFromResult(res.landmarks[0], w, h);
        }
      }
    }

    const now = performance.now();
    if (rawHand) {
      handPresent = true;
      handLostAt = now;
      if (!smoothHand) smoothHand = { ...rawHand };
      else {
        smoothHand.x += (rawHand.x - smoothHand.x) * PARAMS.handLerpIn;
        smoothHand.y += (rawHand.y - smoothHand.y) * PARAMS.handLerpIn;
      }
    } else {
      if (now - handLostAt > PARAMS.handLostMs) handPresent = false;
      if (smoothHand) {
        const l = PARAMS.handLerpOut;
        smoothHand.x += (w * 0.5 - smoothHand.x) * l * 0.35;
        smoothHand.y += (h * 0.5 - smoothHand.y) * l * 0.35;
      }
    }

    if (smoothHand && prevSmooth) {
      const d = p.dist(smoothHand.x, smoothHand.y, prevSmooth.x, prevSmooth.y);
      const dn = d / Math.max(1, Math.hypot(w, h));
      velEma = velEma * (1 - PARAMS.velSmooth) + dn * PARAMS.velSmooth;
      const accel = dn - prevDn;
      prevDn = dn;
      const burst =
        handPresent &&
        (dn > PARAMS.waveInstant ||
          (velEma > PARAMS.waveThresh && accel > PARAMS.waveThresh * 0.35));
      if (burst && p.frameCount > 40) {
        triggerWaveBurst(p, smoothHand.x, smoothHand.y, cubeParallaxSm.x, cubeParallaxSm.y);
      }
    } else prevDn *= 0.85;
    prevSmooth = smoothHand ? { ...smoothHand } : null;

    globalActivity *= PARAMS.activityDecay;
    globalActivity += handPresent ? 0.004 : -0.001;
    globalActivity = p.constrain(globalActivity, 0, 1);

    const cs = PARAMS.cubeStrength;
    const cp = PARAMS.cubeParallax;
    const wantPx =
      (smoothHand ? smoothHand.x / w - 0.5 : 0) *
      w *
      0.11 *
      cp *
      cs *
      (handPresent ? 1 : 0);
    const wantPy =
      (smoothHand ? smoothHand.y / h - 0.5 : 0) *
      h *
      0.085 *
      cp *
      cs *
      (handPresent ? 1 : 0);
    cubeParallaxSm.x += (wantPx - cubeParallaxSm.x) * (handPresent ? 0.055 : 0.028);
    cubeParallaxSm.y += (wantPy - cubeParallaxSm.y) * (handPresent ? 0.055 : 0.028);

    decayHeat();
    if (handPresent && smoothHand) {
      addHeatAt(smoothHand.x, smoothHand.y, w, h, 140, PARAMS.dwellAdd * (0.5 + globalActivity));
    }
    for (let b = 0; b < PARAMS.heatBlurPass; b++) blurHeatPass();

    const streamOk = !!(video && video.srcObject && video.readyState >= 2);
    syncCameraDom(video, streamOk);

    const bgHue = 150 + breath * 30 + pulse * 20;
    const bgb = 10 + breath * 6 + globalActivity * 8;

    if (PARAMS.cameraPreview && streamOk) {
      p.blendMode(p.BLEND);
      p.clear();
      p.noStroke();
      p.fill(bgHue, 42, bgb, PARAMS.cameraVeil);
      p.rect(0, 0, w, h);
    } else {
      p.blendMode(p.BLEND);
      p.background(bgHue, 42, bgb);
    }

    p.push();
    p.blendMode(p.ADD);
    const g = p.drawingContext.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, `hsla(${bgHue + 20}, 45%, 18%, ${0.12 + breath * 0.08})`);
    g.addColorStop(0.5, `hsla(${bgHue - 10}, 35%, 12%, ${0.08})`);
    g.addColorStop(1, `hsla(${bgHue + 40}, 40%, 15%, ${0.14 + pulse * 0.06})`);
    p.drawingContext.fillStyle = g;
    p.noStroke();
    p.rect(0, 0, w, h);
    p.pop();

    drawCubeScaffold(p, w, h, bgHue, breath, globalActivity);

    let vineTarget = { x: w * 0.5, y: h * 0.5 };
    if (smoothHand) vineTarget = { x: smoothHand.x, y: smoothHand.y };
    vineTarget = {
      x: vineTarget.x - cubeParallaxSm.x,
      y: vineTarget.y - cubeParallaxSm.y,
    };

    const vineTargetMul = handPresent ? 1 : PARAMS.traceFade;
    while (vines.length < Math.floor(PARAMS.vineCount)) {
      vines.push(new Vine(p, vines.length, Math.max(4, PARAMS.vineCount)));
    }
    while (vines.length > Math.floor(PARAMS.vineCount)) vines.pop();

    for (const v of vines) {
      v.step(vineTarget, handPresent, globalActivity, breath);
    }

    for (let i = ripples.length - 1; i >= 0; i--) {
      ripples[i].step();
    }
    for (let i = dew.length - 1; i >= 0; i--) {
      dew[i].step();
    }
    for (let i = rings.length - 1; i >= 0; i--) {
      rings[i].step();
    }

    p.push();
    p.translate(cubeParallaxSm.x, cubeParallaxSm.y);
    for (const v of vines) {
      v.drawLayer(vineTargetMul, breath);
    }
    for (let i = ripples.length - 1; i >= 0; i--) {
      ripples[i].drawRipple();
      if (ripples[i].life <= 0) ripples.splice(i, 1);
    }
    for (let i = dew.length - 1; i >= 0; i--) {
      dew[i].drawDew();
      if (dew[i].life <= 0) dew.splice(i, 1);
    }
    for (let i = rings.length - 1; i >= 0; i--) {
      rings[i].drawRings();
      if (rings[i].dead()) rings.splice(i, 1);
    }
    p.pop();

    p.push();
    p.blendMode(p.SCREEN);
    for (let i = 0; i < heatW; i += 1) {
      for (let j = 0; j < heatH; j += 1) {
        const val = heat[i][j];
        if (val < 0.04) continue;
        const px = (i + 0.5) * (w / heatW);
        const py = (j + 0.5) * (h / heatH);
        if (PARAMS.showHeatDebug) {
          p.noStroke();
          p.fill(100, 70, 80, val * 180);
          p.rect(px - w / heatW * 0.5, py - h / heatH * 0.5, w / heatW, h / heatH);
        } else if (p.random(1) < PARAMS.budChance * val) {
          p.noStroke();
          p.fill(135 + breath * 10, 55, 78, val * 200);
          const s = PARAMS.budSize * val * p.random(0.6, 1.2);
          p.ellipse(px, py, s, s * p.random(0.85, 1.15));
        }
        if (p.random(1) < PARAMS.sproutChance * val * val) {
          p.stroke(125, 50, 70, val * 160);
          p.strokeWeight(0.4);
          const ang = p.noise(i * 0.2, j * 0.2) * Math.PI * 2;
          const len = 6 + val * 14;
          p.line(px, py, px + Math.cos(ang) * len, py + Math.sin(ang) * len);
        }
      }
    }
    p.pop();

    p.push();
    p.blendMode(p.MULTIPLY);
    const ov = p.drawingContext.createRadialGradient(
      w * 0.5,
      h * 0.48,
      Math.min(w, h) * 0.12,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.72
    );
    const os = PARAMS.overlayStrength;
    ov.addColorStop(0, `rgba(40,55,48,${0.15 * os})`);
    ov.addColorStop(1, `rgba(5,8,7,${0.75 * os})`);
    p.drawingContext.fillStyle = ov;
    p.noStroke();
    p.rect(0, 0, w, h);
    p.pop();

    const dripAlpha = (handPresent ? 18 : 7) + globalActivity * 28 + breath * 10;
    const dripPull = 0.35 + globalActivity * 0.85 + (handPresent ? 0.4 : 0);
    for (const d of drips) {
      d.phase += 0.004 * d.wobble * (0.6 + dripPull);
      const sway = Math.sin(d.phase) * 10 * (0.5 + PARAMS.idleWander);
      const gx = d.x + sway + (p.noise(d.phase * 0.3) - 0.5) * 16;
      p.stroke(160, 22, 88, dripAlpha);
      p.strokeWeight(0.28 + dripPull * 0.15);
      p.line(gx, -10, gx + Math.sin(d.phase * 1.7) * dripPull * 12, h + 10);
    }
  };
};

new p5(sketch);
