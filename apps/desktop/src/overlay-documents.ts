/** Self-contained HTML/canvas overlay and live-control-bar documents loaded from safe data URLs. */
import type { DesktopOverlayState } from './overlay-types.ts'

/**
 * Serialize a value for inline script embedding without allowing tag or line-terminator injection.
 * @param value - validated overlay state or origin.
 * @returns JSON literal safe inside an inline script.
 */
export function serializeOverlayJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029')
}

/** Canvas overlay document drawing updates without stealing focus or capturing pointer input. */
function overlayRendererScript(): string {
  return `
const canvas = document.getElementById('overlay');
const ctx = canvas.getContext('2d');
let state = { visible: false, phase: '', statusText: '', theme: 'system', paused: false, takeover: false, stopped: false,
  highlights: [], ripples: [], pills: [], pointers: [], callouts: [], guides: [] };
let originX = 0;
let originY = 0;
let viewW = 1;
let viewH = 1;
let frame = 0;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const darkMotion = window.matchMedia('(prefers-color-scheme: dark)');
const FONT = '600 13px system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_SMALL = '500 12px system-ui, -apple-system, "Segoe UI", sans-serif';

function palette() {
  let mode = state.theme;
  if (mode !== 'light' && mode !== 'dark') mode = darkMotion.matches ? 'dark' : 'light';
  if (mode === 'dark') {
    return { card: 'rgba(15, 23, 42, 0.92)', strong: '#f8fafc', muted: '#cbd5e1', border: 'rgba(248, 250, 252, 0.2)',
      body: '#e2e8f0', tones: { info: '#38bdf8', accent: '#2dd4bf', success: '#4ade80', warning: '#fbbf24', danger: '#f87171' } };
  }
  return { card: 'rgba(255, 255, 255, 0.94)', strong: '#0f172a', muted: '#475569', border: 'rgba(15, 23, 42, 0.14)',
    body: '#334155', tones: { info: '#0284c7', accent: '#0d9488', success: '#16a34a', warning: '#d97706', danger: '#dc2626' } };
}

function toneColor(p, tone) {
  return p.tones[tone] || p.tones.accent;
}

function resize() {
  const ratio = Math.max(1, window.devicePixelRatio || 1);
  viewW = Math.max(1, window.innerWidth);
  viewH = Math.max(1, window.innerHeight);
  canvas.width = Math.max(1, Math.round(viewW * ratio));
  canvas.height = Math.max(1, Math.round(viewH * ratio));
  canvas.style.width = viewW + 'px';
  canvas.style.height = viewH + 'px';
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function roundRect(x, y, w, h, r) {
  const radius = Math.min(r, Math.max(0, w / 2), Math.max(0, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapLines(text, maxWidth) {
  const words = String(text).split(/\\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line.length === 0 ? word : line + ' ' + word;
    if (ctx.measureText(next).width <= maxWidth || line.length === 0) {
      line = next;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines.slice(0, 4);
}

function drawPill(text, x, y, options) {
  const p = palette();
  const tone = options.tone || 'accent';
  const fill = options.solid ? toneColor(p, tone) : p.card;
  const color = options.solid ? '#0f172a' : p.strong;
  ctx.font = options.small ? FONT_SMALL : FONT;
  const paddingX = 10;
  const height = 26;
  const textWidth = Math.min(ctx.measureText(text).width, options.maxWidth || 320);
  const width = textWidth + paddingX * 2;
  let left = x;
  if (options.align === 'center') left = x - width / 2;
  if (options.align === 'right') left = x - width;
  const top = y;
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  roundRect(left, top, width, height, height / 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 1;
  ctx.strokeStyle = options.solid ? fill : p.border;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + paddingX, top + height / 2 + 0.5, width - paddingX * 2);
  ctx.restore();
  return { left: left, top: top, width: width, height: height };
}

function resolveStatus() {
  if (state.statusText) return state.statusText;
  if (state.stopped) return 'Stopped';
  if (state.takeover) return 'You have control';
  if (state.paused) return 'Paused';
  if (state.phase) return state.phase.charAt(0).toUpperCase() + state.phase.slice(1);
  return '';
}

function drawHighlight(item, p) {
  const x = item.rect.x - originX;
  const y = item.rect.y - originY;
  const w = Math.max(1, item.rect.width);
  const h = Math.max(1, item.rect.height);
  const tone = toneColor(p, item.tone || 'accent');
  ctx.save();
  ctx.lineWidth = 6;
  ctx.strokeStyle = tone;
  ctx.globalAlpha = 0.22;
  roundRect(x - 3, y - 3, w + 6, h + 6, 10);
  ctx.stroke();
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = tone;
  roundRect(x, y, w, h, 8);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = tone;
  roundRect(x, y, w, h, 8);
  ctx.stroke();
  ctx.restore();
  if (item.label) drawPill(item.label, x, Math.max(6, y - 32), { tone: item.tone, maxWidth: 280 });
}

function drawRipple(item, p, index) {
  const x = item.x - originX;
  const y = item.y - originY;
  const tone = toneColor(p, item.tone || 'info');
  const animated = typeof item.at === 'number' && !reducedMotion.matches;
  const age = animated ? Math.max(0, Date.now() - item.at) : 0;
  const progress = animated ? Math.min(1, age / 800) : 0;
  const fade = animated ? 1 - progress : 0.85;
  if (animated && progress >= 1) return;
  ctx.save();
  ctx.strokeStyle = tone;
  ctx.lineWidth = 2.5;
  if (animated) {
    ctx.globalAlpha = fade;
    ctx.beginPath();
    ctx.arc(x, y, 8 + 46 * progress, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = fade * 0.6;
    ctx.beginPath();
    ctx.arc(x, y, 4 + 24 * progress, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(x, y, 16 + (index % 2) * 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.arc(x, y, 28 + (index % 2) * 8, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPointer(item, p) {
  const tone = toneColor(p, item.tone || 'accent');
  const toX = item.to.x - originX;
  const toY = item.to.y - originY;
  const from = item.from || { x: item.to.x - 64, y: item.to.y - 44 };
  const fromX = from.x - originX;
  const fromY = from.y - originY;
  ctx.save();
  ctx.strokeStyle = tone;
  ctx.fillStyle = tone;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  if (item.kind === 'dot') {
    ctx.beginPath();
    ctx.arc(toX, toY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = p.card;
    ctx.beginPath();
    ctx.arc(toX, toY, 11, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(toX, toY);
    ctx.stroke();
    if (item.kind === 'arrow') {
      const angle = Math.atan2(toY - fromY, toX - fromX);
      ctx.beginPath();
      ctx.moveTo(toX, toY);
      ctx.lineTo(toX - 14 * Math.cos(angle - 0.45), toY - 14 * Math.sin(angle - 0.45));
      ctx.lineTo(toX - 14 * Math.cos(angle + 0.45), toY - 14 * Math.sin(angle + 0.45));
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
  if (item.label) drawPill(item.label, toX + 14, toY + 12, { tone: item.tone, maxWidth: 240 });
}

function drawCallout(item, p, index) {
  const tone = toneColor(p, item.tone || 'accent');
  let anchorX = viewW - 280;
  let anchorY = 72 + index * 52;
  if (item.rect) {
    anchorX = item.rect.x - originX + Math.min(24, Math.max(0, item.rect.width / 2));
    anchorY = item.rect.y - originY + Math.min(24, Math.max(0, item.rect.height / 2));
  } else if (item.at) {
    anchorX = item.at.x - originX;
    anchorY = item.at.y - originY;
  }
  anchorX = Math.min(Math.max(16, anchorX), Math.max(16, viewW - 16));
  anchorY = Math.min(Math.max(16, anchorY), Math.max(16, viewH - 16));
  ctx.save();
  ctx.beginPath();
  ctx.arc(anchorX, anchorY, 13, 0, Math.PI * 2);
  ctx.fillStyle = tone;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = p.card;
  ctx.stroke();
  ctx.fillStyle = '#0f172a';
  ctx.font = FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(item.index), anchorX, anchorY + 0.5);
  ctx.restore();
  const textX = Math.min(anchorX + 20, Math.max(16, viewW - 300));
  const textY = Math.min(anchorY - 13, Math.max(12, viewH - 40));
  ctx.font = FONT_SMALL;
  const width = Math.min(280, Math.max(60, ctx.measureText(item.text).width + 24));
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  roundRect(textX, textY, width, 26, 8);
  ctx.fillStyle = p.card;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = p.border;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = p.strong;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(item.text, textX + 12, textY + 13.5, width - 24);
  ctx.restore();
}

function drawGuides(p) {
  if (!state.guides || state.guides.length === 0) return;
  const panelWidth = Math.min(340, Math.max(220, viewW - 32));
  const left = viewW - panelWidth - 16;
  let top = 64;
  ctx.save();
  ctx.font = FONT_SMALL;
  for (const step of state.guides) {
    const lines = wrapLines(step.text, panelWidth - 62);
    const detailLines = step.detail ? wrapLines(step.detail, panelWidth - 62) : [];
    const height = 22 + lines.length * 17 + detailLines.length * 16;
    if (top + height > viewH - 16) break;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 5;
    roundRect(left, top, panelWidth, height, 12);
    ctx.fillStyle = p.card;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = p.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    const tone = step.done ? p.tones.success : p.tones.accent;
    ctx.fillStyle = tone;
    ctx.beginPath();
    ctx.arc(left + 20, top + 20, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = p.body;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    let lineTop = top + 13;
    for (const line of lines) {
      ctx.fillStyle = step.done ? p.muted : p.strong;
      ctx.fillText(line, left + 38, lineTop);
      lineTop += 17;
    }
    for (const line of detailLines) {
      ctx.fillStyle = p.muted;
      ctx.fillText(line, left + 38, lineTop);
      lineTop += 16;
    }
    top += height + 10;
  }
  ctx.restore();
}

function needsAnimation() {
  if (reducedMotion.matches) return false;
  return state.ripples.some(item => typeof item.at === 'number' && Date.now() - item.at < 800);
}

function draw() {
  resize();
  ctx.clearRect(0, 0, viewW, viewH);
  if (!state.visible) return;
  const p = palette();
  drawGuides(p);
  for (const item of state.highlights) drawHighlight(item, p);
  for (const item of state.pointers) drawPointer(item, p);
  for (const item of state.callouts) drawCallout(item, p, state.callouts.indexOf(item));
  for (const item of state.ripples) drawRipple(item, p, state.ripples.indexOf(item));
  let pillTop = 16;
  const status = resolveStatus();
  if (status) {
    const tone = state.stopped ? 'danger' : state.paused ? 'warning' : state.takeover ? 'warning' : 'accent';
    drawPill(status, viewW / 2, 16, { tone: tone, align: 'center', maxWidth: 420 });
    pillTop = 50;
  }
  for (const item of state.pills) {
    if (typeof item.x === 'number' && typeof item.y === 'number') {
      drawPill(item.text, item.x - originX, item.y - originY, { tone: item.tone, maxWidth: 360 });
    } else {
      drawPill(item.text, viewW / 2, pillTop, { tone: item.tone, align: 'center', maxWidth: 360 });
      pillTop += 34;
    }
  }
}

function tick() {
  frame = 0;
  draw();
  if (needsAnimation()) frame = requestAnimationFrame(tick);
}

function render(next, ox, oy) {
  if (next && typeof next === 'object') state = next;
  if (typeof ox === 'number' && typeof oy === 'number') {
    originX = ox;
    originY = oy;
  }
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  draw();
  if (needsAnimation()) frame = requestAnimationFrame(tick);
}

window.addEventListener('resize', draw);
if (reducedMotion.addEventListener) reducedMotion.addEventListener('change', draw);
if (darkMotion.addEventListener) darkMotion.addEventListener('change', draw);
window.__dshOverlay = { render: render };
render(null, 0, 0);
`
}

/**
 * Build the transparent full-virtual-screen overlay document.
 * @param state - initial validated overlay state.
 * @param origin - virtual-screen coordinate of the overlay window's top-left corner.
 * @returns standalone HTML document.
 */
export function buildOverlayDocument(state: DesktopOverlayState, origin: { readonly x: number; readonly y: number }): string {
  const initial = serializeOverlayJson(state)
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}
canvas{position:fixed;inset:0;display:block;pointer-events:none}</style></head>
<body><canvas id="overlay"></canvas><script>${overlayRendererScript()}
window.__dshOverlay.render(${initial}, ${String(origin.x)}, ${String(origin.y)});
</script></body></html>`
}

/** Script of the small always-on-top live-control bar window. */
function controlBarScript(): string {
  return `
const state = { visible: false, phase: '', statusText: '', theme: 'system', paused: false, takeover: false, stopped: false };
const buttons = {
  pause: document.getElementById('pause'),
  resume: document.getElementById('resume'),
  takeover: document.getElementById('takeover'),
  stop: document.getElementById('stop'),
};
const statusText = document.getElementById('status-text');
const statusDot = document.getElementById('status-dot');

function send(kind) {
  const bridge = window.dshOverlayControl;
  if (bridge && typeof bridge.send === 'function') bridge.send(kind);
}

function applyTheme() {
  const root = document.documentElement;
  if (state.theme === 'light' || state.theme === 'dark') root.dataset.theme = state.theme;
  else delete root.dataset.theme;
}

function statusLabel() {
  if (state.stopped) return 'Stopped';
  if (state.takeover) return 'You have control';
  if (state.paused) return 'Paused';
  if (state.statusText) return state.statusText;
  if (state.phase) return 'Live: ' + state.phase;
  return 'Live talk';
}

function render(next) {
  if (next && typeof next === 'object') Object.assign(state, next);
  applyTheme();
  statusText.textContent = statusLabel();
  statusDot.dataset.state = state.stopped ? 'stopped' : state.paused ? 'paused' : 'live';
  buttons.pause.disabled = state.paused || state.stopped;
  buttons.resume.disabled = (!state.paused && !state.stopped) || (state.resumeAvailable === false);
  buttons.takeover.disabled = state.takeover || state.stopped;
  buttons.takeover.textContent = state.takeover ? 'Taken over' : 'Take over';
  buttons.stop.disabled = state.stopped;
}

for (const name of Object.keys(buttons)) {
  buttons[name].addEventListener('click', function () { send(name); });
}
window.__dshOverlayBar = { render: render };
render(null);
`
}

function controlBarStyles(): string {
  return `
:root{--bar-bg:rgba(255,255,255,0.94);--bar-fg:#0f172a;--bar-muted:#475569;--bar-border:rgba(15,23,42,0.14);
--btn-bg:rgba(15,23,42,0.06);--btn-hover:rgba(15,23,42,0.12);--accent:#0d9488;--danger:#dc2626;--dot:#94a3b8}
:root[data-theme='dark']{--bar-bg:rgba(15,23,42,0.92);--bar-fg:#f8fafc;--bar-muted:#cbd5e1;--bar-border:rgba(248,250,252,0.18);
--btn-bg:rgba(248,250,252,0.1);--btn-hover:rgba(248,250,252,0.18);--accent:#2dd4bf;--danger:#f87171;--dot:#64748b}
@media (prefers-color-scheme: dark){:root:not([data-theme='light']){--bar-bg:rgba(15,23,42,0.92);--bar-fg:#f8fafc;
--bar-muted:#cbd5e1;--bar-border:rgba(248,250,252,0.18);--btn-bg:rgba(248,250,252,0.1);--btn-hover:rgba(248,250,252,0.18);
--accent:#2dd4bf;--danger:#f87171;--dot:#64748b}}
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}
body{display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
.bar{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;height:40px;padding:6px 10px 6px 14px;
border-radius:999px;background:var(--bar-bg);color:var(--bar-fg);border:1px solid var(--bar-border);
box-shadow:0 6px 20px rgba(0,0,0,0.28);font-size:13px;font-weight:600;line-height:1}
.dot{width:8px;height:8px;border-radius:50%;background:var(--accent);flex:none}
.dot[data-state='paused']{background:#f59e0b}.dot[data-state='stopped']{background:var(--danger)}
.status{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--bar-muted);font-weight:500;
font-size:12px}
button{appearance:none;border:0;border-radius:999px;padding:7px 10px;background:var(--btn-bg);color:var(--bar-fg);
font:600 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;cursor:pointer;flex:none}
button:hover:not(:disabled){background:var(--btn-hover)}
button:disabled{opacity:0.45;cursor:default}
button.danger{color:var(--danger)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
`
}

/**
 * Build the small always-on-top live-control bar document with Pause, Resume, Take over, and Stop buttons.
 * @param state - initial validated overlay state.
 * @returns standalone HTML document.
 */
export function buildControlBarDocument(state: DesktopOverlayState): string {
  const initial = serializeOverlayJson(state)
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>${controlBarStyles()}</style></head>
<body><div class="bar" role="toolbar" aria-label="Live talk controls">
<span class="dot" id="status-dot" data-state="live"></span>
<span class="status" id="status-text">Live talk</span>
<button type="button" id="pause">Pause</button>
<button type="button" id="resume">Resume</button>
<button type="button" id="takeover">Take over</button>
<button type="button" id="stop" class="danger">Stop</button>
</div><script>${controlBarScript()}
window.__dshOverlayBar.render(${initial});
</script></body></html>`
}

/** JavaScript expression updating an already loaded overlay canvas renderer in place. */
export function overlayRenderExpression(state: DesktopOverlayState, origin: { readonly x: number; readonly y: number }): string {
  return `window.__dshOverlay && window.__dshOverlay.render(${serializeOverlayJson(state)}, ${String(origin.x)}, ${String(origin.y)})`
}

/** JavaScript expression updating an already loaded control bar in place. */
export function controlBarRenderExpression(state: DesktopOverlayState): string {
  return `window.__dshOverlayBar && window.__dshOverlayBar.render(${serializeOverlayJson(state)})`
}
