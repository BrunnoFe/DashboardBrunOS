// BrunOS — casca da interface: login, área de trabalho, dock, widgets, configurações.
import { paintBattery, batteryDialog } from './battery.js';
import { BRUNOS_METRICS, brunosValue, normalize, defaultWidgets, innerHTML, widgetHTML, autoClick, newId, posStyle, minSize, sizeLabel, MAX_W, MAX_H, torUI } from './widgets.js';
import {
  fits, firstFree, place, dragPlan, compact, usedRows, Q, iconSizeKey, iconMetrics, appCols, ICON_SIZES, ICON_GAPS, LAST_ROW, HOME_FIT,
  MOBILE_W, areaUtil, reguaFor, fitStack, fitSide, rowsFit,
} from './layout.js';
import { api, initApi } from './api.js';
import { mountChart, periodSeg, PERIOD_LONG } from './charts.js';
import { refreshNotifications, onNotify, closePanel, notificationsOpen, toggleNotifications, setNotifActions } from './notifications.js';
import { initPowerMenu, closePowerMenu, powerMenuOpen, powerAction, cancelPowerManual, refreshPowerMenu, powerPending } from './powermenu.js';
import { initUpdates, paintUpdates, closeUpdates, updatesOpen, showUpdates } from './updates.js';
import { initAdguard } from './adguard.js';
import { powerDialog, refreshPowerBanner, paintBanner, outagesHTML } from './power.js';
import { diskRowsHTML } from './disks.js';
import { internetDialog } from './internet.js';
import { initLock, lockNow, showLock, hideLock, isScreenLocked } from './lockscreen.js';
import { mountNotes, noteFocus, restoreNoteFocus, noteChanged, deleteNote, refreshNotes } from './notes.js';
import * as wins from './windows.js';
import { appWindow } from './appwindow.js';
import { parseIconInput, cdnIcon, ICON_ACCEPT, ICON_MAX } from './icons.js';
import { brunosForm, portHost, accessUrls, formStatus, pickForm, staleServerHost } from './access.js';
import { SCALE, scaleOf, scalePct, scaleMin, setScale, applyScale } from './scale.js';
import {
  $, $$, esc, html, clamp, fmt, fmtBytes, fmtRate, fmtDuration, debounce, on, emit, svg, folderSVG,
  toast, toastError, contextMenu, closeMenu, menuOpen, dialogs, openDialog, confirmDialog, promptDialog,
  cssVal, safeUrl,
} from './ui.js';

/* ── Estado ────────────────────────────────────────────────────── */
const BUILTIN_WALLPAPERS = ['24', '2', '23', '19', '16', '14', '4', '1', '12', '6', '13', '10'];
const BUILTIN_ICONS = ['adguard-home', 'cloudflare', 'dashdot', 'filebrowser', 'homarr', 'immich', 'nextcloud', 'plex', 'qbittorrent', 'speedtest-tracker', 'syncthing', 'tailscale', 'tipi', 'transmission', 'vaultwarden', 'watchyourlan'];
const DEFAULTS = {
  wallpaper: 'builtin:24', wallpaperMode: 'single', wallpaperSchedule: [], accentMode: 'auto', manualHue: 209, glass: true, blur: 24, iconSize: 'g', iconGap: 'fixo', lastRow: 'centro', homeFit: 'encolher',
  widgets: ['files', 'storage', 'system'], widgets2: null, appPlace: {}, showStatus: true, reduceMotion: false, diskForecast: false, appMonitor: true, netMonitor: true, appPages: true, pageCfg: {}, mobileSplit: true, folders: [], openIn: 'tab',
  urlMode: 'auto', serverHost: '', runtipiUrl: '', dock: [], order: [], apps: {}, links: [], favorites: [], welcomed: false,
  // 0.10.0: Bloqueio (J1) e Terminal (K1–K3)
  lockMode: 'senha', lockIdleMin: 15, termIdleMin: 15, termConnections: [], termSnippets: [], termSnippetBar: true,
  appUpdateNotify: true, // 0.11.0: aviso no sino de versão nova de app
  // 0.17.0: Janelas de app (openIn 'brunos'), Estilo das janelas, dock com app maximizado, limite de apps abertos
  winStyle: 'float', dockWithMax: 'auto', winLimitPc: 8, winLimitMobile: 5,
  storeFavs: [], // 0.18.0: apps favoritos da Loja (urn)
};
// Endereço do painel do Runtipi: o que o usuário configurou ou http://<servidor>[:porta].
function runtipiBase() {
  const custom = (set().runtipiUrl || '').trim().replace(/\/+$/, '');
  if (custom) return /^https?:\/\//.test(custom) ? custom : `http://${custom}`;
  return runtipiAuto();
}
function runtipiAuto() {
  const host = set().serverHost || S.tipi.internalIp || location.hostname;
  const port = S.tipi.port && S.tipi.port !== 80 ? `:${S.tipi.port}` : '';
  return `http://${host}${port}`;
}
let termMod = null; // carregado na primeira vez que o Terminal abre (a busca usa os Comandos salvos dele)
// Terminal (0.23.0): janela do sistema comum; minimizar e fechar são os da janela (as Abas continuam no servidor)
const TERM_WIN = 'sys:terminal';
function openTerminal(opts = {}) {
  import('./terminal.js').then((m) => {
    termMod = m;
    const base = { settings: set(), saveSetting: (k, v) => { set()[k] = v; save(); }, saveNow, defaultHost: S.tipi.internalIp || location.hostname, onTabs: () => renderDock(), ...opts };
    if (wins.has(TERM_WIN)) { wins.restore(TERM_WIN); wins.focus(TERM_WIN); m.terminalWindow(base); return; } // já aberta: digita o comando pedido
    wins.open({ id: TERM_WIN, title: 'Terminal', icon: `<span class="win-app-ico" style="--tile:${SYS.terminal.tile}">${svg('terminal')}</span>`, originEl: $('[data-sys="terminal"]'),
      mount: (body) => m.terminalWindow({ ...base, host: body, closeWin: () => wins.close(TERM_WIN), minimizeWin: () => wins.minimize(TERM_WIN) }) });
  }).catch((e) => toastError(e, 'Não deu para abrir o terminal'));
}
const openPower = () => powerDialog({ openTerminal: S.terminal === false ? null : openTerminal });
function openBattery() {
  batteryDialog(() => S.snapshot?.battery, (fn) => on('stats', fn), {
    loadOutages: async () => outagesHTML((await api.power.get()).outages, 5), openPower,
  });
}
function openUrl(href) {
  href = safeUrl(href); // javascript:, data:... nunca são abertos (mesmo vindos de preferências antigas)
  if (!href) { toast('Endereço não permitido', 'Use um endereço http:// ou https://.', null, { error: true }); return; }
  const l = document.createElement('a'); l.href = href; l.target = '_blank'; l.rel = 'noopener'; l.click();
}
const S = {
  pub: {}, me: null, settings: structuredClone(DEFAULTS), apps: [], tipi: {}, docker: false, dockerActions: false,
  system: null, snapshot: null, history: [], roots: [], wallpapers: [], localWallpaper: null, stopStream: null,
  kinds: [], integrations: [], metrics: {}, internet: null, gpuHist: [],
};
const set = () => S.settings;
// Só salva depois de as preferências do servidor chegarem: antes disso S.settings é o padrão, e
// gravar o padrão apagaria widgets, páginas e tudo o mais (bug da 0.11.0)
const saveNow = async () => {
  if (!S.settingsLoaded) return;
  try { await api.saveSettings(S.settings); } catch (e) { toastError(e, 'Não foi possível salvar as preferências'); }
};
const save = debounce(saveNow, 400);

/* ── Tema a partir do papel de parede ──────────────────────────── */
function extractBrand(img, mode) {
  const W = 64, H = 36, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  let data;
  try { data = ctx.getImageData(0, 0, W, H).data; } catch { return null; }
  const bins = new Float64Array(36), cx = new Float64Array(36), cy = new Float64Array(36), cs = new Float64Array(36);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    if (d === 0) continue;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (l < 0.08 || l > 0.95 || s < 0.12) continue;
    let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
    const w = mode === 'vibrant' ? s ** 4 * Math.max(0, 1 - Math.abs(l - 0.55) * 1.6) : s * s * Math.max(0, 1 - Math.abs(l - 0.5) * 1.4);
    if (w <= 0) continue;
    const k = Math.floor(h * 36) % 36, a = h * Math.PI * 2;
    bins[k] += w; cx[k] += Math.cos(a) * w; cy[k] += Math.sin(a) * w; cs[k] += s * w;
  }
  let best = -1, bestV = 0;
  for (let i = 0; i < 36; i++) { const v = bins[(i + 35) % 36] + bins[i] * 2 + bins[(i + 1) % 36]; if (v > bestV) { bestV = v; best = i; } }
  if (best < 0) return { h: 220, s: 10, l: 50 };
  let X = 0, Y = 0, Sm = 0, Wt = 0;
  for (const j of [-1, 0, 1]) { const k = (best + j + 36) % 36; X += cx[k]; Y += cy[k]; Sm += cs[k]; Wt += bins[k]; }
  return { h: Math.round((Math.atan2(Y, X) * 180 / Math.PI + 360) % 360), s: Math.round(clamp((Sm / Wt) * 135, 55, 100)), l: mode === 'vibrant' ? 50 : 45 };
}
let extracted = { auto: null, vibrant: null }, brandNow = { h: 209, s: 85, l: 45 };
function applyBrand() {
  const st = set();
  const b = st.accentMode === 'manual' ? { h: st.manualHue, s: 80, l: 48 } : (extracted[st.accentMode] || extracted.auto || brandNow);
  brandNow = b;
  const r = document.documentElement.style;
  r.setProperty('--bh', b.h); r.setProperty('--bs', b.s + '%'); r.setProperty('--bl', b.l + '%');
  $('meta[name=theme-color]')?.setAttribute('content', `hsl(${b.h} 30% 12%)`);
}
try {
  CSS.registerProperty({ name: '--bh', syntax: '<number>', inherits: true, initialValue: '209' });
  CSS.registerProperty({ name: '--bs', syntax: '<percentage>', inherits: true, initialValue: '85%' });
  CSS.registerProperty({ name: '--bl', syntax: '<percentage>', inherits: true, initialValue: '45%' });
  document.documentElement.style.transition = '--bh 900ms ease, --bs 900ms ease, --bl 900ms ease';
} catch { /* sem @property: troca instantânea */ }

/* ── Papel de parede ───────────────────────────────────────────── */
function wallpaperUrl(id, { thumb = false, pub = false } = {}) {
  if (!id) id = DEFAULTS.wallpaper;
  if (id === 'local') return S.localWallpaper;
  const [kind, name] = id.split(':');
  if (kind === 'builtin') return `assets/${thumb ? 'thumbs' : 'wallpapers'}/${name}.avif`;
  if (kind === 'upload') return pub ? api.publicWallpaperUrl() : api.wallpaperUrl(name);
  return `assets/wallpapers/24.avif`;
}
function setWallpaper(id, { instant = false, pub = false } = {}) {
  const url = wallpaperUrl(id, { pub });
  if (!url) return;
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    extracted = { auto: extractBrand(img, 'auto'), vibrant: extractBrand(img, 'vibrant') };
    applyBrand();
    const sharp = $('.wp-sharp'), blur = $('.wp-blur'), css = `url("${url}")`;
    blur.style.backgroundImage = css;
    if (instant || !sharp.style.backgroundImage) sharp.style.backgroundImage = css;
    else {
      const layer = html('<div class="wp-layer" style="opacity:0"></div>');
      layer.style.backgroundImage = css;
      sharp.after(layer);
      requestAnimationFrame(() => requestAnimationFrame(() => { layer.style.opacity = '1'; }));
      setTimeout(() => { sharp.style.backgroundImage = css; layer.remove(); }, 750);
    }
    document.body.classList.remove('is-booting');
  };
  img.onerror = () => { if (id !== DEFAULTS.wallpaper) setWallpaper(DEFAULTS.wallpaper, { instant }); else document.body.classList.remove('is-booting'); };
  img.src = url;
}
/* Papel de parede por horário (J2, lista livre): cada um vale da hora marcada até a próxima */
let wpsPick = null; // linha da lista escolhendo papel de parede
const toMin = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
function scheduledWallpaper() {
  const st = set(), list = (st.wallpaperSchedule || []).filter((e) => e && e.wp);
  if (st.wallpaperMode !== 'schedule' || !list.length) return null;
  const sorted = [...list].sort((a, b) => toMin(a.at) - toMin(b.at));
  const d = new Date(), now = d.getHours() * 60 + d.getMinutes();
  return (sorted.filter((e) => toMin(e.at) <= now).pop() || sorted[sorted.length - 1]).wp; // antes do 1º: o último de ontem
}
function applySchedule() {
  const id = scheduledWallpaper();
  if (!id || id === set().wallpaper) return;
  set().wallpaper = id; save(); // a tela de login também passa a mostrar este
  setWallpaper(id);
}
function scheduleHTML(wps) {
  const list = set().wallpaperSchedule || [];
  const thumb = (id) => esc(wallpaperUrl(id, { thumb: true }) || '');
  return `<div class="wps">${list.map((e, i) => `<div class="wps-row ${wpsPick === i ? 'picking' : ''}"><input type="time" class="text-input sm" data-wps-at="${i}" value="${esc(e.at)}" aria-label="Horário">
      <button class="wp-thumb sm ${wpsPick === i ? 'on' : ''}" data-wps-pick="${i}" style="background-image:url('${thumb(e.wp)}')" aria-label="Trocar o papel de parede deste horário"></button>
      <button class="icon-btn danger" data-wps-del="${i}" aria-label="Tirar horário">${svg('x')}</button></div>`).join('')}
    <button class="pill-btn sm" data-wps-add>${svg('plus')}Adicionar horário</button>
    ${wpsPick != null && list[wpsPick] ? `<div class="wp-thumbs wps-pick"><small class="hint">Escolha o papel de parede das ${esc(list[wpsPick].at)}:</small>${wps.map((id) => `<button class="wp-thumb ${list[wpsPick].wp === id ? 'on' : ''}" data-wps-set="${esc(id)}" style="background-image:url('${thumb(id)}')" aria-label="Papel de parede"></button>`).join('')}</div>` : ''}</div>`;
}
async function uploadWallpaper(file) {
  if (!file || !file.type.startsWith('image/')) return;
  if (api.demo) {
    const r = new FileReader();
    r.onload = () => { S.localWallpaper = r.result; set().wallpaper = 'local'; setWallpaper('local'); refreshSettings(); };
    r.readAsDataURL(file);
    return;
  }
  try {
    toast('Enviando papel de parede…');
    const { name } = await api.uploadWallpaper(file);
    S.wallpapers = await api.wallpapers();
    set().wallpaper = `upload:${name}`; save();
    setWallpaper(set().wallpaper);
    refreshSettings();
  } catch (e) { toastError(e, 'Não foi possível usar a imagem'); }
}

/* ── Apps: Runtipi + atalhos próprios, com personalizações ─────── */
function allApps() {
  const st = set();
  const list = [
    ...S.apps.map((a) => ({ ...a, id: a.urn, kind: 'runtipi' })),
    ...st.links.map((l) => ({ id: `link:${l.id}`, kind: 'link', name: l.name, url: l.url, icon: l.icon, tile: l.tile, state: 'unknown' })),
  ].map((a) => {
    const o = st.apps[a.id] || {};
    return { ...a, name: o.name || a.name, o };
  });
  const idx = new Map(st.order.map((id, i) => [id, i]));
  return list.sort((a, b) => (idx.has(a.id) ? idx.get(a.id) : 1e6) - (idx.has(b.id) ? idx.get(b.id) : 1e6) || a.name.localeCompare(b.name, 'pt-BR'));
}
const appById = (id) => allApps().find((a) => a.id === id);
// Formas de acesso (0.26.0, decisão 65; regra em access.js): Domínio ou Porta. No Automático o app segue a
// forma usada para abrir o BrunOS e troca para a outra se a escolhida não respondeu no último teste.
const serverHost = () => portHost({ serverHost: set().serverHost, loc: location, localDomain: S.tipi.localDomain, internalIp: S.tipi.internalIp });
const appUrls = (a) => accessUrls(a, serverHost());
const appForm = (a, forceMode) => pickForm(a, appUrls(a), forceMode || a.o.urlMode || set().urlMode, brunosForm(location));
function appUrl(a, forceMode) {
  if (a.kind === 'link') return a.url || '';
  if (!forceMode && a.o.url) return a.o.url;
  if (a.demoUrl) return a.demoUrl; // só no modo demonstração (página de exemplo local)
  return appUrls(a)[appForm(a, forceMode)] || '';
}
// Bolinha de uma Forma de acesso: verde = respondeu no último teste; cinza = não respondeu ou sem teste.
const FORM_TIP = { up: 'respondeu no último teste', down: 'não respondeu no último teste', '': 'ainda sem teste' };
const formDot = (a, form) => `<i class="acc-dot ${formStatus(a, form) === 'up' ? 'up' : ''}" title="${FORM_TIP[formStatus(a, form)]}"></i>`;
// Bolinhas compactas (D = Domínio, P = Porta) na lista de apps do Monitor.
function accessDots(a) {
  const u = appUrls(a);
  return `<span class="acc-dots">${u.domain ? `<span title="Domínio: ${FORM_TIP[formStatus(a, 'domain')]}">${formDot(a, 'domain')}D</span>` : ''}${u.port ? `<span title="Porta: ${FORM_TIP[formStatus(a, 'port')]}">${formDot(a, 'port')}P</span>` : ''}</span>`;
}
// Linha com as duas formas do app (endereço e situação), usada no Personalizar e nos Detalhes do app.
function accessHint(a) {
  const u = appUrls(a), bits = [];
  if (u.domain) bits.push(`${formDot(a, 'domain')}Domínio: ${esc(u.domain.replace(/^https?:\/\//, ''))}`);
  else bits.push('Sem domínio (o app não está no domínio local do Runtipi)');
  if (u.port) bits.push(`${formDot(a, 'port')}Porta: ${esc(u.port.replace(/^https?:\/\//, ''))}`);
  return bits.map((b) => `<span class="acc-form">${b}</span>`).join(' ');
}
// 0.24.0: os ícones do catálogo e os enviados vêm do servidor (Ícones guardados, funcionam sem internet);
// o do catálogo tem o CDN como reserva (fb) se o servidor não conseguir baixar.
function iconInfo(a) {
  const pref = a.o.icon || a.icon || 'auto';
  if (pref.startsWith('di:')) return { src: api.catalogIconUrl(pref.slice(3)), fb: cdnIcon(pref.slice(3)) };
  if (pref.startsWith('up:')) return { src: api.iconUrl(pref.slice(3)) };
  if (pref.startsWith('builtin:')) return { src: `assets/icons/${pref.slice(8)}.webp` };
  if (pref === 'letter') return {};
  if (a.hasLogo) return { src: api.logoUrl(a.urn), full: true };
  if (a.builtinIcon) return { src: `assets/icons/${a.builtinIcon}.webp` };
  return {};
}
// Imagem que não carregou: tenta a reserva (data-fb) e depois mostra a inicial (data-ini); miniatura do
// Arquivos (data-thumb) ganha o aspecto de erro. Fica aqui, e não num onerror escrito no HTML, porque a CSP
// do BrunOS (script-src 'self') bloqueia script no próprio HTML: o onerror antigo nunca rodava e o atalho
// ficava com a imagem quebrada, sem nem a inicial (corrigido na 0.24.0).
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement)) return;
  if (img.hasAttribute('data-thumb')) { img.parentElement?.classList.add('err'); return; }
  if (!img.hasAttribute('data-ini')) return;
  if (img.dataset.fb) { const fb = img.dataset.fb; delete img.dataset.fb; img.src = fb; return; }
  img.replaceWith(Object.assign(document.createElement('span'), { className: 'initial', textContent: img.dataset.ini }));
}, true);
function tileCss(a, info) {
  const t = a.o.tile || a.tile;
  if (t === 'brand') return 'var(--brand)';
  if (t && cssVal(t)) return cssVal(t); // só cor/gradiente (vai dentro de style="...")
  if (!info.src) return 'linear-gradient(160deg, var(--brand-lightest), var(--brand))'; // sem ícone: inicial sobre a cor de destaque
  return info.full ? '#2a2a30' : '#ffffff';
}
function appIconHTML(a, cls = 'app-icon', extra = '') {
  const info = iconInfo(a);
  const inner = info.src
    ? `<img src="${esc(info.src)}" alt="" loading="lazy" draggable="false" class="${info.full ? 'full' : ''}" data-ini="${esc((a.name || '?')[0])}"${info.fb ? ` data-fb="${esc(info.fb)}"` : ''}>`
    : `<span class="initial">${esc((a.name || '?')[0])}</span>`;
  // tile-auto: se a imagem falhar e virar a inicial, o fundo automático passa a ser a cor de destaque
  // (a inicial é branca e sumia no fundo branco)
  return `<span class="${cls}${a.o.tile || a.tile ? '' : ' tile-auto'}" style="--tile:${tileCss(a, info)}">${inner}${extra}</span>`;
}
// Por que um app não abre em Janela de app ('' = abre). Só em aba (o próprio app recusa, conferido pelo
// servidor) ou BrunOS em https com app em http (o navegador bloqueia). Decisão 58.
function windowBlock(a, url = appUrl(a)) {
  if (a.frame === 'no') return 'O próprio app não permite ser mostrado dentro de outra página (proteção dele). Ele abre em nova aba.';
  if (location.protocol === 'https:' && /^http:/i.test(url)) return 'O BrunOS está em https e o app em http: o navegador bloqueia. Abra o app em nova aba ou use o mesmo tipo de endereço nos dois.';
  return '';
}
const opensInWindow = (a) => set().openIn === 'brunos' && !a.o.forceTab && !windowBlock(a);
// mode: undefined = conforme "Abrir apps em"; 'window' = Abrir em janela; 'tab' = Abrir em nova aba
function openApp(a, { mode, originEl } = {}) {
  if (!a) return;
  const url = appUrl(a);
  if (!url) { toast(`${a.name} não tem endereço`, 'Clique com o botão direito no ícone → Editar.'); return; }
  if (mode === 'window' || (mode !== 'tab' && opensInWindow(a))) {
    if (currentSheet) closeSheet(); // a folha do sistema ficaria por cima do app
    wins.open(appWindow(a, url, { iconHTML: appIconHTML(a, 'win-app-ico'), originEl, blocked: windowBlock(a, url) }));
    return;
  }
  const link = document.createElement('a');
  link.href = url; link.rel = 'noopener noreferrer';
  if (mode === 'tab' || set().openIn !== 'same') link.target = '_blank';
  link.click();
}
// Clique normal num ícone de app (<a href>): no modo "No BrunOS" vira Janela de app. Ctrl/Shift/clique
// do meio continuam com o navegador (nova aba). Devolve true quando tratou o clique.
function appClick(e, a, el) {
  if (!a) return false;
  if (!appUrl(a)) { e.preventDefault(); openApp(a); return true; }
  if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !opensInWindow(a)) return false;
  e.preventDefault();
  openApp(a, { originEl: el?.querySelector('.app-icon') || el });
  return true;
}

/* ── Saudação ──────────────────────────────────────────────────── */
const displayName = () => (S.me?.displayName || S.pub.displayName || '').trim();
function greeting() {
  const h = new Date().getHours();
  const part = h < 5 ? 'Boa noite' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
  const n = displayName().split(' ')[0];
  return n ? `${part}, ${n}.` : `${part}.`;
}
const renderGreeting = () => { $('#greeting').textContent = greeting(); };

/* ── Widgets (etapa 7; termos em CONTEXT.md) ───────────────────── */
function favorites() {
  const fav = set().favorites.filter((f) => S.roots.some((r) => r.id === f.root));
  if (fav.length) return fav;
  return S.roots.map((r) => ({ root: r.id, path: '', name: r.name }));
}
function storageTotals() {
  const disks = S.snapshot?.disks || [];
  return disks.reduce((acc, d) => ({ used: acc.used + d.used, total: acc.total + d.total }), { used: 0, total: 0 });
}
/* Widgets e Páginas (0.13.0, decisão 48). widgets2 v3 = { v: 3, areas: { página: [{ id, x, y }] },
   items: { id: widget com w × h } }; a antiga `widgets` (0.8.x) vira Modelos. Cada Página tem a sua
   Disposição e Medidas em set().pageCfg[página] = { disp, wm: [colunas, linhas], am: 'auto' | [c, l] }. */
const DISPS = ['wtop', 'atop', 'wleft', 'wright', 'wonly', 'aonly'];
const DEF_WM = [4, 3];
function pageCfg(p) {
  const c = (set().pageCfg ||= {})[p] || {};
  const pair = (v, mc, mr) => [clamp(v[0] | 0, 1, mc), clamp(v[1] | 0, 1, mr)];
  return {
    disp: DISPS.includes(c.disp) ? c.disp : 'wtop',
    wm: Array.isArray(c.wm) ? pair(c.wm, MAX_W, MAX_H) : [...DEF_WM],
    am: Array.isArray(c.am) ? pair(c.am, 20, 8) : 'auto',
  };
}
function setPageCfg(p, patch) { (set().pageCfg ||= {})[p] = { ...pageCfg(p), ...patch }; }
function W2() {
  const st = set();
  if (!st.widgets2 || typeof st.widgets2 !== 'object' || !st.widgets2.items) { st.widgets2 = firstWidgets(st); save(); }
  st.widgets2.areas ||= {};
  return st.widgets2;
}
// Primeira vez (instalação nova): os Modelos da lista padrão lado a lado na Página 1, numa grade da
// largura deles (até 6) com uma linha livre para crescer. A conversão das preferências antigas
// (v1/v2 da 0.12 → v3) saiu na 0.29.0, combinado com o Bruno.
function firstWidgets(st) {
  const w = defaultWidgets(st.widgets);
  const items = Object.keys(w.items).map((id) => { const it = normalize(w.items[id]); return { id, w: it.w, h: it.h }; });
  if (!items.length) return w;
  const cols = clamp(items.reduce((s, it) => s + it.w, 0), Math.max(...items.map((it) => it.w)), 6);
  const placed = place([], cols, 4, items).list;
  for (const o of placed) Object.assign(w.items[o.id], { w: o.w, h: o.h });
  for (const id of Object.keys(w.items)) if (!placed.some((o) => o.id === id)) delete w.items[id];
  w.areas = { 0: placed.map(({ id, x, y }) => ({ id, x, y })) };
  (st.pageCfg ||= {})[0] ||= { disp: 'wtop', wm: [cols, clamp(usedRows(placed) + 1, 2, 4)], am: 'auto' };
  return w;
}
const widgetById = (id) => { const it = W2().items[id]; return it ? normalize(it) : null; };
const areaOf = (p) => { const w = W2(); return (w.areas[p] || []).filter((o) => o && w.items[o.id]); };
/** [id, item, lugar] dos widgets de uma Página; o lugar é limitado à Medida (sem sair da grade). */
function widgetsOn(page) {
  const w = W2();
  return areaOf(page).map((o) => { const it = normalize(w.items[o.id]); return [o.id, it, { x: Math.max(0, o.x | 0), y: Math.max(0, o.y | 0), w: it.w, h: it.h }]; });
}
const rectsOn = (p) => widgetsOn(p).map(([id, , pos]) => ({ id, ...pos }));
const widgetPages = () => Object.keys(W2().areas).map(Number).filter((p) => areaOf(p).length).sort((a, b) => a - b);
function pageOfWidget(id) { for (const [p, l] of Object.entries(W2().areas)) if (l.some((o) => o?.id === id)) return +p; return 0; }
function removeFromAreas(id) { const w = W2(); for (const p of Object.keys(w.areas)) { w.areas[p] = w.areas[p].filter((o) => o?.id !== id); if (!w.areas[p].length) delete w.areas[p]; } }
/** Guarda o widget na Página: no lugar pedido (se couber) ou no primeiro livre; não cabendo, numa Página nova. */
function putWidget(id, item, page, at = null) {
  const w = W2();
  w.items[id] = item;
  removeFromAreas(id);
  const it = normalize(item), [cols, rows] = pageCfg(page).wm, list = rectsOn(page);
  const ww = Math.min(it.w, cols), hh = Math.min(it.h, rows);
  let pos = at && fits(list, cols, rows, at.x, at.y, ww, hh) ? at : firstFree(list, cols, rows, ww, hh);
  if (!pos) {
    const to = realPageCount();
    toast('Não coube nesta página', `O widget foi para a Página ${to + 1}.`);
    page = to; pos = { x: 0, y: 0 };
    const [c2, r2] = pageCfg(to).wm;
    if (ww > c2 || hh > r2) setPageCfg(to, { wm: [Math.max(c2, ww), Math.max(r2, hh)] });
  }
  if (ww !== it.w || hh !== it.h) Object.assign(item, { w: ww, h: hh });
  (w.areas[page] ||= []).push({ id, x: pos.x, y: pos.y });
  return page;
}
function deleteWidget(id) {
  if (W2().items[id]?.format === 'notes') deleteNote(id); // o texto da nota sai do servidor junto
  removeFromAreas(id); delete W2().items[id]; save(); renderApps();
}

// Definições das Métricas: fonte BrunOS + cada Integração (nomes "Integração › Métrica")
let defsCache = null;
function metricDefs() {
  if (defsCache) return defsCache;
  const m = new Map(BRUNOS_METRICS.map((d) => [d.id, { ...d, chartable: !!d.hist }]));
  for (const it of S.integrations || []) {
    const k = (S.kinds || []).find((x) => x.id === it.kind);
    for (const d of k?.metrics || []) {
      m.set(`${it.id}.${d.id}`, { ...d, id: `${it.id}.${d.id}`, local: d.id, name: `${it.name} › ${d.name}`, source: it.name, iid: it.id, kindId: it.kind, chartable: d.kind === 'num' });
    }
  }
  return (defsCache = m);
}
const resetDefs = () => { defsCache = null; };

// Séries para gráficos: BrunOS (histórico do servidor) e coleta em segundo plano das integrações
const seriesCache = new Map(); // chave → { pts, at, busy }
function cachedSeries(key, maxAge, load) {
  const c = seriesCache.get(key);
  if (!c || (!c.busy && Date.now() - c.at > maxAge)) {
    const next = { pts: c?.pts || null, at: Date.now(), busy: true };
    seriesCache.set(key, next);
    load().then((pts) => { next.pts = pts; }).catch(() => { /* tenta de novo depois */ }).finally(() => { next.busy = false; next.at = Date.now(); paintWidgets(); emit('widgets:data'); });
  }
  return seriesCache.get(key);
}
const RANGE_S = { live: 300, '1h': 3600, '24h': 86400, '48h': 2 * 86400, '7d': 7 * 86400, '30d': 30 * 86400 };
function downsample(pts, max = 240) {
  if (pts.length <= max) return pts;
  const out = [], step = pts.length / max;
  for (let i = 0; i < max; i++) {
    const part = pts.slice(Math.floor(i * step), Math.floor((i + 1) * step)), ok = part.filter((p) => p.v != null);
    out.push({ t: part[0].t, v: ok.length ? ok.reduce((s, p) => s + p.v, 0) / ok.length : null });
  }
  return out;
}
const seriesPts = (sd) => (sd?.points || []).map((v, i) => ({ t: sd.start + i * sd.step, v })).filter((p) => p.v != null);
const integValue = (id) => { const i = id.indexOf('.'); return S.metrics[id.slice(0, i)]?.values?.[id.slice(i + 1)]; };
function widgetCtx() {
  const defs = metricDefs();
  const S2 = { snapshot: S.snapshot, internet: S.internet, apps: S.apps, energy: S.energy, updates: S.updates };
  const energyPts = () => cachedSeries('energy', 60e3, async () => ((await api.energy.history()).minutes || []).filter((p) => p.v != null)).pts;
  const netPts = () => (S.internet?.points || []).map((p) => ({ t: p.t, v: p.ms >= 0 ? p.ms : null }));
  const ctx = {
    def: (id) => defs.get(id),
    value: (id) => (id.startsWith('brunos.') ? brunosValue(id, S2) : integValue(id)),
    err: (id) => (id.startsWith('brunos.') ? '' : S.metrics[id.split('.')[0]]?.err || ''),
    favorites,
    roots: () => S.roots,
    imageUrl: (iid, ref) => api.integrationImage(iid, ref),
    maxGap: (id) => (id === 'brunos.net_latency' ? 180 : undefined),
    spark(id) {
      const d = defs.get(id); if (!d) return null;
      if (d.hist === 'net') return netPts().slice(-120);
      if (d.hist === 'energy') return (energyPts() || []).slice(-180);
      if (d.hist === 'gpu') return S.gpuHist.map((p) => ({ t: p.t, v: p[d.gk] ?? null })); // 0.36.0
      if (d.hist) return S.history.map((p) => ({ t: p.t, v: p[d.hist] ?? null }));
      if (d.kind === 'series') return seriesPts(ctx.value(id)?.s).slice(-48);
      if (d.history) return seriesPts(integValue(`${d.iid}.${d.history}`)?.s).slice(-48);
      if (d.iid) return cachedSeries(`bg:${id}:24h`, 300e3, async () => seriesPts((await api.metricSeries(id, '24h')).series)).pts;
      return null;
    },
    series(id, range) {
      const d = defs.get(id); if (!d) return null;
      const since = Date.now() / 1000 - (RANGE_S[range] || 86400);
      const crop = (pts) => downsample((pts || []).filter((p) => p.t >= since));
      if (d.hist === 'net') {
        if (['48h', '7d', '30d'].includes(range)) { // mais de 24 h: vem dos Históricos
          const c = cachedSeries(`hist:net.lat:${range}`, 60e3, async () => ((await api.history(['net.lat'], range)).series['net.lat'] || []).map(([t, v]) => ({ t, v })));
          return c.pts ? crop(c.pts) : null;
        }
        return crop(netPts());
      }
      if (d.hist === 'energy') { const p = energyPts(); return p ? crop(p) : null; }
      if (d.hist === 'gpu') { // 0.36.0: 5 min daqui; o resto dos Históricos (gpu.<placa>.<gk>)
        if (range === 'live') return S.gpuHist.map((p) => ({ t: p.t, v: p[d.gk] ?? null }));
        const g = gpu0(); if (!g) return null;
        const name = `gpu.${g.id}.${d.gk}`;
        const c = cachedSeries(`hist:${name}:${range}`, 60e3, async () => ((await api.history([name], range)).series?.[name] || []).map(([t, v]) => ({ t, v })));
        return c.pts ? crop(c.pts) : null;
      }
      if (d.hist) {
        if (range === 'live') return S.history.map((p) => ({ t: p.t, v: p[d.hist] ?? null }));
        const c = cachedSeries(`stats:${range}`, 60e3, async () => (await api.statsHistory(range)).points || []);
        return c.pts ? crop(c.pts.map((p) => ({ t: p.t, v: d.hist === 'temp' && !p.temp ? null : p[d.hist] }))) : null;
      }
      if (d.kind === 'series') return crop(seriesPts(ctx.value(id)?.s));
      if (d.history) return crop(seriesPts(integValue(`${d.iid}.${d.history}`)?.s));
      if (d.iid) { const r = range === 'live' ? '1h' : range; return cachedSeries(`bg:${id}:${r}`, 300e3, async () => seriesPts((await api.metricSeries(id, r)).series)).pts; }
      return null;
    },
    loading: (item) => item.slots.some((s) => [...seriesCache.entries()].some(([k, c]) => c.busy && k.includes(s.metric.startsWith('brunos.') ? 'stats:' : s.metric))),
  };
  return ctx;
}

/* Área de widgets (0.13.0): a grade da Medida com cada widget no seu lugar. O desenho é sempre o do
   Quadro de 240 × 148 e a Área inteira escala com zoom (k), entre o mínimo e o máximo. compactCols > 0:
   tela estreita demais, os widgets em ordem de leitura nessa quantidade de colunas (nada muda no que
   está guardado). No modo Organizar aparecem os Quadros vazios (onde dá para soltar). */
let wEditing = false;
function areaHTML(page, list, { k = 1, compactCols = 0 } = {}) {
  const ctx = widgetCtx(), [mc, mr] = pageCfg(page).wm, compactOn = compactCols > 0;
  let rects = list.map(([id, , pos]) => ({ id, ...pos }));
  if (compactOn) rects = compact(rects, compactCols);
  const cols = compactOn ? compactCols : mc, edit = wEditing && !compactOn;
  const rows = edit ? mr : Math.max(1, usedRows(rects));
  const byId = new Map(rects.map((r) => [r.id, r]));
  const slots = edit ? Array.from({ length: mc * mr }, (_, i) => `<div class="w-slot" style="grid-column:${(i % mc) + 1};grid-row:${Math.floor(i / mc) + 1}"></div>`).join('') : '';
  const free = edit ? firstFree(rects, mc, mr, 1, 1) : null;
  const add = wEditing && (free || compactOn) ? `<button class="w-add" data-wadd="${page}" style="${free ? `grid-column:${free.x + 1};grid-row:${free.y + 1}` : 'grid-column:1 / -1'}">${svg('plus')}<span>Adicionar widget</span></button>` : '';
  return `<div class="widget-area ${wEditing ? 'editing' : ''} ${compactOn ? 'compact' : ''}" data-area="${page}" data-cols="${cols}" data-rows="${edit ? mr : rows}" style="--cols:${cols};--rows:${rows};zoom:${k.toFixed(4)}">${slots}${list.map(([id, it], i) => widgetHTML(it, ctx, { id, i, editing: wEditing, pos: byId.get(id) })).join('')}${add}</div>`;
}
// As 6 Disposições (CONTEXT.md): desenho pequeno de cada uma (blocos = widgets, pontos = apps)
const DISP_NAMES = { wtop: 'Widgets em cima', atop: 'Apps em cima', wleft: 'Widgets à esquerda', wright: 'Widgets à direita', wonly: 'Só widgets', aonly: 'Só apps' };
function dispSVG(d) {
  const W = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" class="dw"/>`;
  const A = (x0, y0, cols, rows, gx = 6, gy = 6) => Array.from({ length: cols * rows }, (_, i) => `<circle cx="${x0 + (i % cols) * gx}" cy="${y0 + Math.floor(i / cols) * gy}" r="1.6" class="da"/>`).join('');
  const parts = {
    wtop: W(5, 4, 11, 8) + W(18, 4, 7, 8) + W(27, 4, 12, 8) + A(9, 19, 5, 2, 6.5),
    atop: A(9, 6, 5, 2, 6.5) + W(5, 16, 11, 8) + W(18, 16, 7, 8) + W(27, 16, 12, 8),
    wleft: W(4, 4, 9, 9) + W(15, 4, 7, 9) + W(4, 15, 18, 9) + A(27, 7, 3, 3, 5),
    wright: A(7, 7, 3, 3, 5) + W(22, 4, 9, 9) + W(33, 4, 7, 9) + W(22, 15, 18, 9),
    wonly: W(5, 4, 14, 9) + W(21, 4, 14, 9) + W(5, 15, 9, 9) + W(16, 15, 19, 9),
    aonly: A(8, 7, 5, 3, 6.5, 7),
  };
  return `<svg class="disp-ico" viewBox="0 0 44 28" aria-hidden="true"><rect x=".5" y=".5" width="43" height="27" rx="5" class="df"/>${parts[d] || parts.wtop}</svg>`;
}
/* Organização da tela inicial (0.13.2): submenu da Aparência com Tamanho do ícone, Espaço entre os
   ícones, Última fileira e "Quando não cabe tudo". Cada escolha tem um desenho e uma frase. */
function hlSVG(kind, v) {
  const W = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" class="dw"/>`;
  const I = (x, y, s = 4) => `<rect x="${x - s / 2}" y="${y - s / 2}" width="${s}" height="${s}" rx="${s / 4}" class="da"/>`;
  const row = (y, xs, s) => xs.map((x) => I(x, y, s)).join('');
  const body = {
    size: () => { const s = { p: 4.5, m: 6, g: 7.5, e: 9.5 }[v]; return row(14, [10, 22, 34], s); },
    gap: () => W(5, 5, 34, 6) + row(19, v === 'fixo' ? [13, 19, 25, 31] : v === 'elastico' ? [9, 17.7, 26.3, 35] : [6, 16.7, 27.3, 38], 4),
    last: () => row(11, [6, 14, 22, 30, 38], 4) + row(20, v === 'centro' ? [18, 26] : [6, 14], 4),
    fit: () => (v === 'encolher' ? W(8, 4, 12, 7) + W(22, 4, 14, 7) + row(16, [10, 17, 24, 31], 3.5) + row(22.5, [10, 17, 24, 31], 3.5)
      : W(4, 4, 17, 12) + W(23, 4, 17, 12) + row(21, [10, 17, 24], 3.5) + '<path d="M31 21h7m-2.5-2.5L38 21l-2.5 2.5" class="hl-arrow"/>'),
  }[kind];
  return `<svg class="disp-ico" viewBox="0 0 44 28" aria-hidden="true"><rect x=".5" y=".5" width="43" height="27" rx="5" class="df"/>${body()}</svg>`;
}
const HL_SECTIONS = [
  { key: 'iconSize', kind: 'size', title: 'Tamanho dos ícones', desc: 'O mesmo em todas as páginas. No Grande, 16 colunas vão de uma ponta à outra dos widgets.',
    opts: { p: ['Pequeno', ''], m: ['Médio', ''], g: ['Grande', ''], e: ['Enorme', 'Menos colunas cabem'] } },
  { key: 'iconGap', kind: 'gap', title: 'Espaço entre os ícones', desc: 'Como os apps usam a largura dos widgets.',
    opts: { fixo: ['Fixo', 'Sempre o mesmo espaço, no centro'], elastico: ['Elástico', 'Estica um pouco para alinhar'], preencher: ['Preencher', 'De uma ponta à outra'] } },
  { key: 'lastRow', kind: 'last', title: 'Última fileira de apps', desc: 'Quando ela não fica completa.',
    opts: { centro: ['Centralizada', 'No meio da tela'], celular: ['Como no celular', 'Começa na esquerda'] } },
  { key: 'homeFit', kind: 'fit', title: 'Quando não cabe tudo na tela', desc: 'Widgets e apps de uma página dividem a mesma tela.',
    opts: { encolher: ['Encolher os widgets', 'Para caberem as fileiras de apps'], widgets: ['Widgets grandes', 'Os apps que sobram vão para a próxima tela'] } },
];
function homeLayoutDialog(after) {
  const cur = (key) => (key === 'iconSize' ? iconSizeKey(set().iconSize) : set()[key] || DEFAULTS[key]);
  const body = () => HL_SECTIONS.map((s) => `<div class="hl-sec"><div class="hl-head"><b>${s.title}</b><small>${s.desc}</small></div>
    <div class="dpick hl-pick" style="--n:${Object.keys(s.opts).length}">${Object.entries(s.opts).map(([v, [l, d]]) => `<button type="button" class="dp-opt ${cur(s.key) === v ? 'on' : ''}" data-hl="${s.key}" data-v="${v}" aria-pressed="${cur(s.key) === v}">${hlSVG(s.kind, v)}<span>${l}</span>${d ? `<small>${d}</small>` : ''}</button>`).join('')}</div></div>`).join('');
  const d = openDialog(`<h2>Organização da tela inicial</h2><div class="hl-body">${body()}</div>`, { width: 640, onClose: () => after?.() });
  d.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-hl]'); if (!b) return;
    set()[b.dataset.hl] = b.dataset.v; save(); renderApps();
    $('.hl-body', d.el).innerHTML = body();
  });
}
/* Seletores (0.13.0). Quadradinhos: acende do canto até onde o mouse (ou o dedo) está, com "4 × 3", e o
   clique escolhe — usado na Medida da Área de widgets (8 × 5), na de apps (20 × 8, + Automático) e no
   Tamanho do widget. Disposições: os 6 desenhos. Funcionam soltos (no painel das Configurações) ou num
   balão (modo Organizar, menu do widget). */
function gridPickHTML({ maxC, maxR, cur, min = [1, 1], auto = false, isAuto = false, label = '' }) {
  const [cc, cr] = cur || [0, 0];
  const cells = Array.from({ length: maxC * maxR }, (_, i) => {
    const c = (i % maxC) + 1, r = Math.floor(i / maxC) + 1, under = c < min[0] || r < min[1];
    return `<button type="button" class="gp-cell ${!isAuto && c <= cc && r <= cr ? 'on' : ''} ${under ? 'under' : ''}" data-c="${c}" data-r="${r}" aria-label="${c} × ${r}"></button>`;
  }).join('');
  return `<div class="gpick" style="--gc:${maxC}" data-min="${min.join(',')}"><div class="gp-cells">${cells}</div>
    <div class="gp-foot"><span class="gp-label">${isAuto ? 'Automático' : cur ? `${cc} × ${cr}` : ''}</span>${label ? `<small>${esc(label)}</small>` : ''}${auto ? `<button type="button" class="pill-btn sm ${isAuto ? 'on' : ''}" data-gp-auto>Automático</button>` : ''}</div></div>`;
}
function wireGridPick(root, onPick, onAuto) {
  const pick = $('.gpick', root); if (!pick) return;
  const [mc, mr] = pick.dataset.min.split(',').map(Number), label = $('.gp-label', pick), orig = label.textContent;
  const mark = (c, r) => $$('.gp-cell', pick).forEach((b) => b.classList.toggle('hot', +b.dataset.c <= c && +b.dataset.r <= r));
  pick.addEventListener('pointerover', (e) => {
    const b = e.target.closest('.gp-cell'); if (!b) return;
    const c = Math.max(+b.dataset.c, mc), r = Math.max(+b.dataset.r, mr);
    mark(c, r); label.textContent = `${c} × ${r}`;
  });
  pick.addEventListener('pointerleave', () => { mark(0, 0); label.textContent = orig; });
  pick.addEventListener('click', (e) => {
    if (e.target.closest('[data-gp-auto]')) { onAuto?.(); return; }
    const b = e.target.closest('.gp-cell'); if (!b) return;
    onPick(Math.max(+b.dataset.c, mc), Math.max(+b.dataset.r, mr));
  });
}
const dispPickHTML = (cur) => `<div class="dpick">${DISPS.map((d) => `<button type="button" class="dp-opt ${d === cur ? 'on' : ''}" data-disp="${d}">${dispSVG(d)}<span>${DISP_NAMES[d]}</span></button>`).join('')}</div>`;
// Balão perto de um botão, que fecha ao clicar fora ou com Esc
let popClose = null;
function popover(anchor, inner, mount) {
  popClose?.();
  const pop = html(`<div class="ctx pop-pick">${inner}</div>`);
  $('#menu-host').append(pop);
  const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
  pop.style.left = clamp(r.left + r.width / 2 - pr.width / 2, 8, innerWidth - pr.width - 8) + 'px';
  pop.style.top = (r.bottom + 8 + pr.height < innerHeight - 8 ? r.bottom + 8 : Math.max(8, r.top - pr.height - 8)) + 'px';
  const close = () => { pop.remove(); popClose = null; document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', esc_, true); };
  const outside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target) && !e.target.closest('.dlg-wrap')) close(); };
  const esc_ = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  setTimeout(() => { document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', esc_, true); });
  popClose = close;
  mount(pop, close);
}
// Guarda um arranjo da Área (lugares e Tamanhos) de uma Página
function applyArea(p, rects) {
  const w = W2();
  w.areas[p] = rects.map(({ id, x, y }) => ({ id, x, y }));
  for (const o of rects) if (w.items[o.id]) Object.assign(w.items[o.id], { w: o.w, h: o.h });
  if (!w.areas[p].length) delete w.areas[p];
}
const areaSnapshot = () => JSON.stringify({ areas: W2().areas, sizes: Object.fromEntries(Object.entries(W2().items).map(([id, it]) => [id, [it.w, it.h]])), cfg: set().pageCfg, place: set().appPlace, order: set().order });
function restoreSnapshot(snap) {
  const s = JSON.parse(snap), w = W2();
  w.areas = s.areas; set().pageCfg = s.cfg; set().appPlace = s.place; set().order = s.order;
  for (const [id, [ww, hh]] of Object.entries(s.sizes)) if (w.items[id]) Object.assign(w.items[id], { w: ww, h: hh });
  save(); renderApps();
}
const undoToast = (title, snap) => toast(title, 'Mudou de ideia?', { label: 'Desfazer', run: () => restoreSnapshot(snap) });
/** Medida nova da Área de widgets. Quem fica de fora é encaixado de novo; não cabendo, vai para outra Página (pergunta antes). */
async function setWidgetMedida(p, c, r) {
  const list = rectsOn(p);
  const keep = list.filter((o) => o.x + o.w <= c && o.y + o.h <= r);
  const out = list.filter((o) => !keep.includes(o)).map((o) => ({ id: o.id, w: Math.min(o.w, c), h: Math.min(o.h, r) }));
  const { list: placed, overflow } = place(keep, c, r, out);
  if (overflow.length) {
    const to = realPageCount(), n = overflow.length;
    if (!(await confirmDialog('Mudar a Medida?', `${n} ${n === 1 ? 'widget não cabe' : 'widgets não cabem'} em ${c} × ${r} e ${n === 1 ? 'vai' : 'vão'} para a Página ${to + 1}.`, 'Mudar'))) return;
  }
  const snap = areaSnapshot();
  setPageCfg(p, { wm: [c, r] });
  applyArea(p, placed);
  for (const o of overflow) putWidget(o.id, W2().items[o.id], realPageCount());
  compactPages(); save(); renderApps();
  if (overflow.length) undoToast(`Medida ${c} × ${r}`, snap);
}
function setAppsMedida(p, am) { setPageCfg(p, { am }); save(); renderApps(); }
function setDisp(p, disp) { setPageCfg(p, { disp }); save(); renderApps(); }
/** Tamanho novo de um widget: os vizinhos abrem espaço (como no arrastar); sem espaço no lugar, procura outro. */
function setWidgetSize(id, ww, hh) {
  const p = pageOfWidget(id), [cols, rows] = pageCfg(p).wm, list = rectsOn(p), me = list.find((o) => o.id === id);
  if (!me) return;
  ww = Math.min(ww, cols); hh = Math.min(hh, rows);
  let plan = dragPlan(list, cols, rows, id, Math.min(me.x, cols - ww), Math.min(me.y, rows - hh), ww, hh);
  if (!plan) { const at = firstFree(list, cols, rows, ww, hh, [id]); if (at) plan = list.map((o) => (o.id === id ? { ...o, ...at, w: ww, h: hh } : o)); }
  if (!plan) { toast('Não cabe nesta página', `Aumente a Medida da Área (está em ${cols} × ${rows}) ou libere espaço.`, null, { error: true }); return; }
  const snap = areaSnapshot();
  applyArea(p, plan); save(); renderApps();
  undoToast(`Tamanho: ${sizeLabel(ww, hh)}`, snap);
}
function widgetSizePicker(id, anchor) {
  const it = widgetById(id); if (!it) return;
  const [cols, rows] = pageCfg(pageOfWidget(id)).wm;
  popover(anchor, `<b class="pp-title">Tamanho do widget</b>${gridPickHTML({ maxC: cols, maxR: rows, cur: [it.w, it.h], min: minSize(it), label: 'Até a Medida da Área' })}`, (pop, close) => wireGridPick(pop, (c, r) => { close(); setWidgetSize(id, c, r); }));
}
function pagePicker(kind, p, anchor, after) {
  const c = pageCfg(p);
  if (kind === 'disp') popover(anchor, `<b class="pp-title">Disposição da Página ${p + 1}</b>${dispPickHTML(c.disp)}`, (pop, close) => pop.addEventListener('click', (e) => { const b = e.target.closest('[data-disp]'); if (b) { close(); setDisp(p, b.dataset.disp); after?.(); } }));
  else if (kind === 'wm') popover(anchor, `<b class="pp-title">Área de widgets da Página ${p + 1}</b>${gridPickHTML({ maxC: MAX_W, maxR: MAX_H, cur: c.wm, label: 'colunas × linhas de Quadros' })}`, (pop, close) => wireGridPick(pop, async (cc, rr) => { close(); await setWidgetMedida(p, cc, rr); after?.(); }));
  else popover(anchor, `<b class="pp-title">Área de apps da Página ${p + 1}</b>${gridPickHTML({ maxC: 20, maxR: 8, cur: c.am === 'auto' ? null : c.am, auto: true, isAuto: c.am === 'auto', label: 'colunas × linhas de ícones' })}`, (pop, close) => wireGridPick(pop, (cc, rr) => { close(); setAppsMedida(p, [cc, rr]); after?.(); }, () => { close(); setAppsMedida(p, 'auto'); after?.(); }));
}
// Modo Organizar: em cima de cada Página, a Disposição e as Medidas (abrem os seletores num balão)
function areaBarHTML(p) {
  if (!wEditing) return '';
  const c = pageCfg(p);
  return `<div class="w-area-bar"><span>Página ${p + 1}</span>
    <button data-pbar="disp" data-wpage="${p}" title="Disposição da página">${dispSVG(c.disp)}${DISP_NAMES[c.disp]}</button>
    <button data-pbar="wm" data-wpage="${p}" title="Medida da Área de widgets">${svg('grid')}Widgets ${c.wm[0]} × ${c.wm[1]}</button>
    <button data-pbar="am" data-wpage="${p}" title="Medida da Área de apps">${svg('apps')}Apps ${c.am === 'auto' ? 'automático' : `${c.am[0]} × ${c.am[1]}`}</button></div>`;
}

/* Páginas montadas pelo Bruno (0.9.1): página "real" = índice salvo. Cada uma tem a sua Área de widgets
   (widgets2.areas) e os apps colocados nela (appPlace). Apps "soltos" (sem lugar, ex.: recém-instalados)
   vão para a última página que tem algum app colocado, ou a primeira. */
const appPlace = () => (set().appPlace ||= {});
const placed = (k) => Number.isInteger(appPlace()[k]);
function appPagesPlan(items) {
  const place = appPlace();
  let last = -1;
  for (const it of items) if (placed(it.key)) last = Math.max(last, place[it.key]);
  const loose = Math.max(0, last), by = new Map();
  const push = (p, it) => { if (!by.has(p)) by.set(p, []); by.get(p).push(it); };
  for (const it of items) if (placed(it.key)) push(place[it.key], it);
  for (const it of items) if (!placed(it.key)) push(loose, it);
  return { by, last: items.length ? Math.max(last, loose) : -1 };
}
function realPageCount() {
  const w = widgetPages();
  return Math.max(appPagesPlan(homeItems()).last, w.length ? w[w.length - 1] : -1, 0) + 1;
}
const realOf = (i) => +($$('#app-grid .app-page')[i]?.dataset.real ?? 0);
const currentReal = () => ($('#app-grid').classList.contains('paged') ? realOf(page) : 0);
function goReal(p) {
  const i = $$('#app-grid .app-page').findIndex((el) => +el.dataset.real === p);
  if (i >= 0) goPage(i);
}
// Antes de mover algo entre páginas, quem estava solto ganha o lugar onde está agora (senão, colocar um
// app na página 2 levaria todos os soltos junto)
function fixLoosePlaces() {
  const place = appPlace(), paged = $('#app-grid').classList.contains('paged');
  for (const el of $$('#app-grid .app[data-key]')) {
    const k = el.dataset.key;
    if (!placed(k)) place[k] = paged ? +(el.closest('.app-page')?.dataset.real ?? 0) : 0;
  }
}
// Fecha buracos na numeração (página sem nada some e as seguintes andam uma casa)
function compactPages() {
  const w = W2(), place = appPlace();
  const keys = new Set(homeItems().map((it) => it.key));
  for (const k of Object.keys(place)) if (!keys.has(k)) delete place[k];
  const used = [...new Set([...widgetPages(), ...Object.values(place)])].sort((a, b) => a - b);
  const map = new Map(used.map((p, i) => [p, i]));
  if (used.every((p, i) => p === i)) return;
  const areas = {}, cfg = {}, old = set().pageCfg || {};
  for (const [p, l] of Object.entries(w.areas)) if (map.has(+p)) areas[map.get(+p)] = l;
  for (const [p, c] of Object.entries(old)) if (map.has(+p)) cfg[map.get(+p)] = c; // Disposição e Medidas andam junto
  w.areas = areas; set().pageCfg = cfg;
  for (const k of Object.keys(place)) place[k] = map.get(place[k]) ?? 0;
}
function placeItem(key, real) { fixLoosePlaces(); appPlace()[key] = real; }
function pageDialog(title, cur, onPick) {
  const total = realPageCount();
  const d = openDialog(`<h2>${svg('layers')}${esc(title)}</h2><div class="w-pages">${Array.from({ length: total }, (_, i) => `<button class="pill-btn ${i === cur ? 'primary' : ''}" data-pg="${i}">Página ${i + 1}</button>`).join('')}<button class="pill-btn" data-pg="${total}">${svg('plus')}Nova página</button></div>`, { width: 420 });
  d.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pg]'); if (!b) return;
    d.close(); onPick(+b.dataset.pg);
  });
}
function moveItemToPage(key) {
  pageDialog('Mover para a página', appPlace()[key] ?? currentReal(), (p) => {
    placeItem(key, p); compactPages(); save(); renderApps(); goReal(Math.min(p, realPageCount() - 1));
  });
}
const renderWidgets = () => renderApps(); // os widgets moram nas páginas da tela inicial
// Atualiza só o miolo de cada widget, e só quando o HTML muda (aba escondida: nada)
function paintWidgets(root = document) {
  if (document.hidden) return;
  const wraps = $$('.widget-wrap[data-wid]', root);
  if (!wraps.length) return;
  const ctx = widgetCtx();
  for (const wrap of wraps) {
    const it = widgetById(wrap.dataset.wid); if (!it) continue;
    const box = wrap.firstElementChild, h = innerHTML(it, ctx, wrap.dataset.wid);
    if (box._h !== h) { box.innerHTML = h; box._h = h; }
  }
  mountNotes(root);
}
// Formato Torrents (0.35.0): filtro e linha aberta só na tela; os botões viram Ações do Transmission
async function torClick(el) {
  const id = el.closest('.widget-wrap[data-wid]')?.dataset.wid; if (!id) return;
  const ui = torUI[id] ||= { filter: 'all', open: '' };
  const kind = el.dataset.tor;
  if (kind === 'filter') { ui.filter = el.dataset.f; ui.open = ''; }
  else if (kind === 'row') ui.open = ui.open === el.dataset.tid ? '' : el.dataset.tid;
  else if (kind === 'act') {
    if (el.getAttribute('aria-disabled') === 'true' || el.classList.contains('busy')) return;
    const iid = el.closest('[data-iid]')?.dataset.iid, action = el.dataset.act, target = el.dataset.target; // target: um torrent só (0.38.0)
    el.classList.add('busy');
    try {
      await api.integrations.action(iid, target ? { action, target } : { action });
      const v = S.metrics[iid]; // a tartaruga e o torrent mudam já na tela; o resto chega na busca que a Ação dispara
      if (v?.values && action.startsWith('turtle')) v.values = { ...v.values, turtle: { n: action === 'turtle_on' ? 1 : 0 } };
      if (v?.values?.torrents?.l && target) v.values = { ...v.values, torrents: { ...v.values.torrents, l: v.values.torrents.l.map((x) => (x.id === target ? { ...x, v: action === 'pause' ? 'Pausado' : 'Na fila' } : x)) } };
    } catch (x) { toastError(x, 'O Transmission não aceitou o pedido'); }
    el.classList.remove('busy');
  }
  paintWidgets();
}
document.addEventListener('keydown', (e) => { // Enter/espaço nos botões do Formato Torrents
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('[data-tor]') && !wEditing) { e.preventDefault(); torClick(e.target.closest('[data-tor]')); }
});
// Relógios: redesenha a cada segundo só os widgets de Relógio (o HTML só muda quando a hora muda)
setInterval(() => {
  if (document.hidden || document.body.classList.contains('is-locked')) return;
  for (const wrap of $$('.widget-wrap[data-wid]')) {
    const it = widgetById(wrap.dataset.wid); if (it?.format !== 'clock') continue;
    const box = wrap.firstElementChild, h = innerHTML(it, null, wrap.dataset.wid);
    if (box._h !== h) { box.innerHTML = h; box._h = h; }
  }
}, 1000);
// consumo e atualizações (0.11.0): o servidor mede/confere; aqui só busca quando algum widget usa
const usesMetric = (re) => Object.values(W2().items).some((it) => (it.slots || []).some((s) => re.test(s.metric || '')));
async function refreshEnergy(force = false) {
  if (!force && !usesMetric(/^brunos\.(power_w|energy_|cost_)/)) return;
  try { S.energy = (await api.energy.get()).now; } catch { return; }
  paintWidgets();
}
async function refreshUpdates() {
  try { S.updates = await api.updates.get(); } catch { return; }
  paintWidgets(); refreshSettings(); paintUpdates();
}
// botão de atualizações ao lado do sino (updates.js) conversa com o resto da interface por aqui
initUpdates({
  get: () => S.updates,
  set: (s) => { S.updates = s; paintWidgets(); refreshSettings(); },
  appIcon: (urn) => { const a = appById(urn); return a ? appIconHTML(a, 'mini') : `<span class="mini sys">${svg('box')}</span>`; },
  openApp: (urn) => { const a = appById(urn); if (a) openAppDetails(a); },
  osList: () => osUpdatesDialog(),
  scriptDialog: () => import('./energy.js').then((m) => m.scriptDialog()),
  // os mesmos comandos da janela "Atualizar o script", compactados numa linha (o sudo pede a senha no Terminal)
  scriptInTerminal: async () => {
    if (S.terminal === false) { import('./energy.js').then((m) => m.scriptDialog()); return; }
    try {
      const cmds = (await api.power.setup()).updateCommands;
      const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(cmds + '\n')));
      openTerminal({ typeCmd: `printf '%s' '${b64}' | base64 -d | sudo sh` });
      toast('Comando digitado no Terminal', 'Confira e aperte Enter; o sudo vai pedir a sua senha do servidor.');
    } catch (err) { toastError(err, 'Não deu para gerar os comandos'); }
  },
  openSettings: () => { setSettingsTab('system'); settingsQuery = ''; openSheet('settings', $('[data-sys="settings"]')); },
  reloadApps: () => loadApps(),
  reboot: () => powerAction('reiniciar'),
});
// menu de energia (0.25.0) e os botões de atalho dos detalhes dos avisos do sino
initPowerMenu({ lock: () => lockNow(), logout: () => logout(), openPower: () => openPower() });
// 0.34.0: escudo do AdGuard (pausar/ligar a proteção) ao lado das Atualizações
initAdguard({ integrations: () => S.integrations || [], metrics: () => S.metrics, openUrl: (u) => openUrl(u), reload: () => loadIntegrations() });
setNotifActions({
  app: (urn) => { const a = appById(urn); if (a) openAppDetails(a); },
  disks: () => openDisks(),
  power: () => openPower(),
  internet: () => internetDialog(),
  updates: () => showUpdates(),
  password: () => passwordDialog(),
  store: () => openStore(),
  'cancel-power': () => cancelPowerManual(),
  powerPending: () => powerPending(),
  reboot: () => powerAction('reiniciar'),
  'clear-serverhost': () => { clearServerHost(); refreshSettings(); },
});
// 0.40.1: "Servidor na forma Porta" volta ao automático (o servidor fecha o aviso do sino ao gravar)
function clearServerHost() {
  set().serverHost = ''; save(); renderApps();
  toast('Pronto', 'O servidor na forma Porta voltou ao automático: o BrunOS segue o servidor sozinho.');
}
setInterval(() => { if (!document.hidden && S.desktopReady && !document.body.classList.contains('is-locked')) refreshEnergy(); }, 60000);
setInterval(() => { if (S.desktopReady && !document.body.classList.contains('is-locked')) refreshUpdates(); }, 3600e3);
// widgets com métricas de internet: o servidor mede a cada minuto; aqui só busca o resultado
const usesInternet = () => Object.values(W2().items).some((it) => (it.slots || []).some((s) => s.metric?.startsWith('brunos.net_')));
async function refreshInternet(force = false) {
  if (!force && !usesInternet()) return;
  if (force && S.internet) return;
  try { S.internet = await api.internet(); } catch { return; }
  paintWidgets(); emit('widgets:data');
}
function openWindow(t) {
  if (t === 'live') liveUsageDialog();
  else if (t === 'battery') openBattery();
  else if (t === 'internet') internetDialog();
  else if (t === 'power') openPower();
  else if (t === 'files') openSheet('files', $('[data-sys="files"]'));
  else if (t === 'disks') openDisks();
  else if (t === 'settings') openSheet('settings', $('[data-sys="settings"]'));
  else if (t === 'widgets') openWidgets();
}
function widgetClick(id) {
  const it = widgetById(id); if (!it) return;
  const c = !it.click?.kind || it.click.kind === 'auto' ? autoClick(it) : it.click;
  if (c.kind === 'window') openWindow(c.target);
  else if (c.kind === 'app') { const ig = (S.integrations || []).find((x) => x.id === c.target); if (ig?.url) openUrl(ig.url); }
  else if (c.kind === 'url' && c.target) openUrl(normalizeUrl(c.target));
}
function widgetMenu(id, x, y) {
  const it = widgetById(id); if (!it) return;
  contextMenu(x, y, [
    { icon: 'edit', label: 'Editar…', run: () => openWidgets({ edit: id }) },
    { icon: 'grid', label: `Tamanho (${sizeLabel(it.w, it.h)})…`, run: () => { const el = $(`.widget-wrap[data-wid="${CSS.escape(id)}"]`); if (el) widgetSizePicker(id, el); } },
    '-',
    { icon: 'layers', label: 'Mover para outra página…', run: () => moveWidgetDialog(id) },
    { icon: 'sort', label: 'Organizar widgets', run: () => setWidgetEditing(true) },
    { icon: 'copy', label: 'Duplicar', run: () => { const n = newId(); putWidget(n, structuredClone(W2().items[id]), pageOfWidget(id)); save(); renderApps(); } },
    { icon: 'trash', label: 'Remover', danger: true, run: () => deleteWidget(id) },
  ]);
}
function moveWidgetDialog(id) {
  pageDialog('Mover para a página', pageOfWidget(id), (p) => {
    fixLoosePlaces(); putWidget(id, W2().items[id], p); compactPages(); save(); renderApps(); goReal(Math.min(p, realPageCount() - 1));
  });
}
function setWidgetEditing(on) {
  wEditing = on;
  document.body.classList.toggle('w-editing', on);
  $('#w-done')?.remove();
  if (on) {
    const b = html(`<button id="w-done" class="pill-btn primary w-done">${svg('check')}Concluir</button>`);
    b.onclick = () => setWidgetEditing(false);
    document.body.append(b);
  }
  renderApps();
}
function openWidgets(opts = {}) {
  if (currentSheet === 'widgets') { import('./widgetsapp.js').then((m) => m.focusWidgets?.(opts)); return; }
  openSheet('widgets', $('[data-sys="widgets"]'), opts);
}
// O que a janela Widgets precisa do resto da interface
const widgetsCtx = {
  get w2() { return W2(); },
  get integrations() { return S.integrations || []; },
  set integrations(v) { S.integrations = v; resetDefs(); },
  get kinds() { return S.kinds || []; },
  get metrics() { return S.metrics; },
  roots: () => S.roots,
  defs: () => metricDefs(),
  ctx: () => widgetCtx(),
  pages: () => realPageCount(),
  currentPage: () => currentReal(),
  pageCfg: (p) => pageCfg(p),
  pagePicker: (kind, p, anchor, after) => pagePicker(kind, p, anchor, after),
  gridPickHTML, wireGridPick,
  areaOf: (p) => areaOf(p),
  pageOf: (id) => pageOfWidget(id),
  setSize: (id, w, h) => setWidgetSize(id, w, h),
  save: () => { save(); renderApps(); },
  saveNow: () => saveNow(),
  put: putWidget,
  remove: (id) => deleteWidget(id),
  newId,
  refreshInternet,
  reloadIntegrations: () => loadIntegrations(),
  organize: () => { closeSheet('widgets'); setTimeout(() => setWidgetEditing(true), 250); },
  openIntegrations: (o) => openIntegrations(o),
};
// Janela Integrações (0.39.0): opts = { edit: id } | { kind, app } | { view: 'catalog' }
function openIntegrations(opts = {}) { openSheet('integrations', $('[data-sys="integrations"]'), opts); }
const integCtx = {
  get integrations() { return S.integrations || []; },
  get kinds() { return S.kinds || []; },
  get metrics() { return S.metrics; },
  roots: () => S.roots || [],
  currentPage: () => currentReal(),
  reloadIntegrations: () => loadIntegrations(),
  openWidgets: (o) => openWidgets(o),
  openFiles: (root) => openSheet('files', $('[data-sys="files"]'), { root, path: '' }),
  serverHost: () => serverHost(), // Endereço automático (0.40.0): o mesmo nome da Forma Porta
};
async function loadIntegrations() {
  try {
    const [kinds, list] = await Promise.all([api.integrations.kinds(), api.integrations.list()]);
    S.kinds = kinds; S.integrations = list.integrations || [];
    for (const v of list.views || []) S.metrics[v.id] = v;
    resetDefs(); paintWidgets(); emit('metrics');
    // 0.39.0: apps do Runtipi que dá para conectar (o menu do app mostra "Conectar integração")
    api.integrations.suggest().then((s) => { if (Array.isArray(s)) S.integSugg = s; }).catch(() => { /* sem sugestões */ });
    // 0.37.0: o Nextcloud com senha de app vira um lugar da janela Arquivos: relê a lista de lugares
    api.files.roots().then((r) => { if (Array.isArray(r)) S.roots = r; }).catch(() => { /* fica a lista de antes */ });
  } catch { /* sem integrações: só os widgets do BrunOS */ }
}

/* Valores ao vivo: qualquer elemento com data-bind / data-bind-w é atualizado a cada amostra */
function statValues() {
  const sn = S.snapshot;
  if (!sn) return { vals: {}, widths: {} };
  const st = storageTotals();
  const vals = {
    cpu: `${fmt(sn.cpu.percent, 0)}%`, cores: `${sn.cpu.cores} ${sn.cpu.cores === 1 ? 'núcleo' : 'núcleos'}`,
    mem: fmtBytes(sn.mem.used), memShort: fmtBytes(sn.mem.used), memTotal: `/ ${fmtBytes(sn.mem.total)}`, memFree: `${fmtBytes(sn.mem.available)} livres`,
    temp: sn.temp != null ? `${fmt(sn.temp, 0)} °C` : '—', fan: sn.fanRpm ? `${sn.fanRpm} RPM` : 'sem ventoinha',
    rx: fmtRate(sn.net.rx), tx: fmtRate(sn.net.tx), net: `↓ ${fmtRate(sn.net.rx)}  ↑ ${fmtRate(sn.net.tx)}`,
    storageUsed: fmtBytes(st.used), storageTotal: ` / ${fmtBytes(st.total)}`, storageFree: `${fmtBytes(st.total - st.used)} livres`,
    uptime: fmtDuration(sn.uptime), battery: sn.battery ? `${sn.battery.percent}% · ${batteryStatus(sn.battery.status)}` : '',
    load: sn.cpu.load.map((v) => fmt(v, 2)).join(' · '),
  };
  const widths = {
    cpu: sn.cpu.percent, mem: (sn.mem.used / sn.mem.total) * 100, temp: sn.temp != null ? ((sn.temp - 25) / 75) * 100 : 0,
    storage: st.total ? (st.used / st.total) * 100 : 0,
  };
  return { vals, widths };
}
const batteryStatus = (s) => ({ Full: 'carregada', Charging: 'carregando', Discharging: 'na bateria', 'Not charging': 'na tomada' }[s] || s || '');
function bindStats(root = document) {
  const { vals, widths } = statValues();
  $$('[data-bind]', root).forEach((el) => { const v = vals[el.dataset.bind]; if (v != null && el.textContent !== v) el.textContent = v; });
  $$('[data-bind-w]', root).forEach((el) => { const v = widths[el.dataset.bindW]; if (v != null) el.style.width = clamp(v, 0, 100) + '%'; });
  if (S.snapshot) paintBattery(root, S.snapshot.battery);
}

/* ── Grade de apps ─────────────────────────────────────────────── */
// Redesenhar a tela inicial não pode tirar o cursor de uma Nota que está sendo escrita
function renderApps() {
  const f = noteFocus();
  drawHome();
  restoreNoteFocus(f);
}
/* Tela inicial (0.13.0): cada Página real vira uma ou mais telas no trilho (.pages-track). A Disposição
   diz onde ficam a Área de widgets e a Área de apps (.page-body em coluna ou linha); "só widgets"/"só
   apps" com os dois tipos, e o celular com "telas separadas", dividem a Página em telas seguidas (a
   segunda conta como continuação). Apps que não cabem seguem em telas de continuação, como antes.
   "Páginas" desligado: as Páginas ficam uma embaixo da outra e a tela rola. */
/* Área útil e Régua (0.13.2): cada tela tem um retângulo (margem dos lados, de baixo da saudação até em
   cima da pesquisa) onde tudo cabe. A Régua sai só da largura dela (6 colunas no Quadro máximo), então o
   ícone é o mesmo em todas as Páginas e muda só quando a tela muda. */
let curRegua = 0, AU = areaUtil(1280), ICON = { icon: 64, casa: 101 };
function setIconVars() {
  const mobile = innerWidth < MOBILE_W, r = document.documentElement.style;
  AU = areaUtil(innerWidth);
  // Escala da Tela inicial (0.33.0): a tela é desenhada com zoom --hs. Abaixo de 100 % as contas ficam
  // iguais e a composição inteira encolhe (sobra papel de parede em volta); acima, a Área útil diminui na
  // mesma proporção para não passar da tela.
  const hs = scaleOf('home');
  if (hs > 1) AU = { margin: AU.margin, width: AU.width / hs };
  curRegua = reguaFor(AU.width, mobile);
  ICON = iconMetrics(curRegua, set().iconSize, { mobile });
  r.setProperty('--app-icon', ICON.icon + 'px');
  r.setProperty('--app-w', ICON.casa + 'px');
}
// Altura da Área útil a partir do topo de `el` (até a pesquisa, descontando os pontinhos das telas)
function auHeight(el) {
  const desk = $('#desktop'), top = el.getBoundingClientRect().top - desk.getBoundingClientRect().top + desk.scrollTop;
  const search = $('#search-pill')?.getBoundingClientRect().top || innerHeight - 110;
  return Math.max(120, search - 36 - top) / Math.max(1, scaleOf('home')); // acima de 100 %: em px da tela com zoom
}
// zoom de verdade de uma Área de widgets na tela: o dela (Quadro) vezes a Escala da Tela inicial
const areaZoom = (area) => (parseFloat(area.style.zoom) || 1) * scaleOf('home');
function drawHome() {
  const grid = $('#app-grid');
  setIconVars();
  const items = homeItems(), paged = !!set().appPages, mobile = innerWidth < MOBILE_W;
  const fitMode = set().homeFit === 'widgets' ? 'widgets' : 'encolher';
  $$('#desktop > .w-area-bar').forEach((x) => x.remove());
  const row = $('#widgets'); row.style.display = 'none'; row.innerHTML = '';
  grid.classList.add('paged'); grid.classList.toggle('stacked', !paged);
  // 0.38.0 (decisão 74): no celular, cada tela rola sozinha e a saudação fica parada em cima; antes a
  // rolagem era a da tela inicial inteira e a tela de apps abria no meio, na altura da tela mais alta
  $('#desktop').classList.toggle('m-pages', mobile && paged);
  grid.innerHTML = '<div class="pages-track"></div><div class="page-dots"></div>';
  const track = $('.pages-track', grid);
  const plan = appPagesPlan(items);
  const wPages = widgetPages(), lastReal = Math.max(plan.last, wPages.length ? wPages[wPages.length - 1] : -1, 0);
  if (!items.length && !wPages.length && !wEditing) {
    track.innerHTML = `<div class="app-page"><div class="grid-empty">${S.tipi.found === false ? 'Não encontrei a pasta do Runtipi. Confira a montagem <code>/runtipi</code> no docker-compose.' : 'Nenhum app ainda.'}<br><button class="pill-btn" data-action="add-link">${svg('plus')}Adicionar atalho</button></div></div>`;
    return;
  }
  let n = 0;
  for (let real = 0; real <= lastReal + (wEditing ? 1 : 0); real++) {
    const list = widgetsOn(real), apps = plan.by.get(real) || [], isNew = real > lastReal;
    if (!list.length && !apps.length && !isNew) continue; // página sem nada não aparece
    const cfg = pageCfg(real);
    let disp = cfg.disp;
    if (mobile && (disp === 'wleft' || disp === 'wright')) disp = 'wtop'; // lado a lado não cabe no celular
    const hasW = list.length > 0 || (wEditing && disp !== 'aonly'), hasA = apps.length > 0;
    // telas desta Página: juntas, ou separadas (só widgets / só apps com os dois tipos, celular)
    const split = hasW && hasA && (disp === 'wonly' || disp === 'aonly' || (mobile && set().mobileSplit !== false));
    const screens = isNew ? ['new'] : !hasA ? ['w'] : !hasW ? ['a'] : split ? (disp === 'aonly' ? ['a', 'w'] : ['w', 'a']) : ['both'];
    let k = 0, first = true;
    for (let si = 0; si < screens.length; si++) {
      const kind = screens[si];
      let again = false; // telas de continuação deste tipo: só apps (os widgets nunca se repetem)
      do {
        const showW = (kind === 'w' || kind === 'both') && !again, showA = kind !== 'w' && kind !== 'new';
        let side = showW && showA && (disp === 'wleft' || disp === 'wright');
        const pg = html(`<div class="app-page disp-${showW && showA ? disp : showW ? 'wonly' : 'aonly'}" data-real="${real}" ${first ? '' : 'data-cont="1"'}>${first ? areaBarHTML(real) : ''}<div class="page-body" style="max-width:${Math.round(AU.width)}px">${showW ? '<div class="page-widgets"></div>' : ''}${showA || kind === 'new' ? '<div class="page-apps" role="list"></div>' : ''}</div></div>`);
        track.append(pg);
        let rows = Infinity, sideW = 0;
        if (showW) {
          const f = fillWidgets(pg, real, list, { nApps: showA ? apps.length - k : 0, side, mobile, am: cfg.am, mode: fitMode });
          side = f.side; sideW = f.appsW || 0;
          if (showA && hasA && f.appRows === 0) { // não sobra fileira para os apps: eles vão para a tela seguinte
            $('.page-apps', pg)?.remove(); pg.className = pg.className.replace(/\bdisp-\w+/, 'disp-wonly');
            screens.splice(si + 1, 0, 'a'); first = false; break;
          }
          rows = f.appRows;
        }
        const box = $('.page-apps', pg);
        if (kind === 'new') { box.innerHTML = '<div class="page-new-hint">Página nova: arraste widgets ou apps para cá</div>'; break; }
        if (!showA) { first = false; break; }
        const lay = layoutApps(box, { am: cfg.am, rows: paged ? rows : Infinity, side, sideW, withW: showW, cont: !first, mobile });
        const slice = apps.slice(k, k + lay.per);
        box.innerHTML = slice.map((it, i) => itemHTML(it, n + i)).join('');
        finishApps(box, lay, slice.length);
        k += slice.length; n += slice.length; first = false; again = true;
      } while (k < apps.length);
    }
  }
  const pages = $$('.app-page', track), total = pages.length;
  pages.forEach((el, i) => el.setAttribute('aria-label', `Página ${i + 1} de ${total}`));
  page = clamp(page, 0, total - 1);
  $('.page-dots', grid).innerHTML = paged && total > 1 ? Array.from({ length: total }, (_, i) => `<button class="${i === page ? 'on' : ''}" data-page="${i}" aria-label="Página ${i + 1}"></button>`).join('') : '';
  paintWidgets();
  if (!paged) return;
  track.scrollLeft = page * track.clientWidth;
  track.addEventListener('scroll', debounce(() => {
    page = Math.round(track.scrollLeft / track.clientWidth);
    $$('.page-dots button', grid).forEach((b, i) => b.classList.toggle('on', i === page));
  }, 60), { passive: true });
}
// Desenha a Área de widgets numa tela (0.13.2). O Quadro estica para a grade encher a Área útil, entre
// o mínimo e o máximo; com apps embaixo, "Encolher os widgets" diminui o Quadro até caberem as fileiras
// de apps (as que eles usam, até a Medida). Estreito demais (ou celular): Área compacta. Lado a lado que
// não cabe vira "widgets em cima". Devolve { side, appRows, appsW }.
function fillWidgets(pg, real, list, { nApps, side, mobile, am, mode }) {
  const box = $('.page-widgets', pg), [mc, mr] = pageCfg(real).wm;
  const rows = wEditing ? mr : Math.max(1, usedRows(list.map(([, , p]) => p)));
  const auW = Math.min(AU.width, pg.clientWidth || AU.width);
  const auH = auHeight($('.page-body', pg)) - clamp(innerHeight * 0.025, 10, 28); // menos a margem de cima dos widgets
  const gapH = clamp(innerHeight * 0.03, 12, 32);
  if (side && !mobile) {
    const s = fitSide({ auW, auH, cols: mc, rows, casa: ICON.casa, gap: clamp(innerWidth * 0.03, 16, 44) });
    if (s) { box.innerHTML = areaHTML(real, list, { k: s.k }); return { side: true, appRows: Infinity, appsW: s.appsW }; }
    pg.className = pg.className.replace(/\bdisp-\w+/, 'disp-wtop'); // lado a lado não cabe nesta tela
  }
  const ac = nApps ? appCols({ avail: auW, target: curRegua, icon: ICON.icon, casa: ICON.casa, medida: am, gap: set().iconGap, overhang: appOverhang(false) }).cols : 1;
  const f = mobile ? null : fitStack({ auW, auH, cols: mc, rows, nApps, appCols: ac, maxRows: Array.isArray(am) ? am[1] : Infinity, icon: ICON.icon, gapH, mode });
  if (f) { box.innerHTML = areaHTML(real, list, { k: f.k }); return { side: false, appRows: f.appRows }; }
  // estreito demais: compacta em menos colunas (2 no celular), na ordem de leitura
  const cc = mobile ? 2 : clamp(Math.floor((auW + Q.gapX) / (175 + Q.gapX)), 1, mc);
  const k = Math.min(260 / Q.w, auW / (cc * Q.w + (cc - 1) * Q.gapX));
  box.innerHTML = areaHTML(real, list, { k, compactCols: cc });
  const h = (box.firstElementChild?.getBoundingClientRect().height || 0) / scaleOf('home'); // px da tela → px com zoom
  return { side: false, appRows: nApps ? rowsFit(auH - h - gapH, ICON.icon) : 0 };
}
// Folga que a caixa de apps pode avançar sobre a margem: a meia casa do nome em cada ponta (os ícones em
// si ficam dentro da Área útil). No celular e ao lado dos widgets, nenhuma.
const appOverhang = (side) => (side || innerWidth < MOBILE_W ? 0 : Math.min(ICON.casa - ICON.icon, AU.margin));
// Colunas, casa e quantos apps cabem nesta tela (0.13.2). O ícone tem sempre o Tamanho escolhido; a
// Medida que não cabe mostra menos colunas. Fileiras: as que sobram embaixo dos widgets (rows); sem
// widgets, as da Medida (Automática = quantas couberem); telas de continuação e celular usam a Área útil
// inteira. Nunca menos de 1 fileira (senão as telas de continuação não acabam).
function layoutApps(box, { am, rows, side, sideW, withW, cont, mobile }) {
  const avail = side ? sideW : Math.min(AU.width, box.parentElement?.clientWidth || AU.width);
  const lay = appCols({ avail, target: side ? avail : curRegua, icon: ICON.icon, casa: ICON.casa, medida: am, gap: set().iconGap, overhang: appOverhang(side) });
  let r = rows;
  if (!set().appPages) r = Infinity; // Páginas desligado: tudo numa tela que rola
  else if (!withW || side) {
    const fit = rowsFit(auHeight(box), ICON.icon);
    r = cont || mobile || !Array.isArray(am) ? fit : Math.min(am[1], fit);
  }
  return { ...lay, overhang: appOverhang(side), per: lay.cols * Math.max(1, r) };
}
// Depois de pôr os apps: largura da caixa (fileira única encolhe para o centro) e alinhamento da última.
function finishApps(box, lay, n) {
  const cols = Math.max(1, Math.min(lay.cols, n));
  box.style.setProperty('--gap-x', `${lay.extra}px`);
  box.style.width = `${Math.ceil((cols - 1) * lay.casa + ICON.casa) + 1}px`; // +1: arredondamento não quebra a fileira
  box.style.maxWidth = lay.overhang ? 'none' : ''; // a folga do nome pode passar da Área útil (centralizada)
  box.classList.toggle('last-left', set().lastRow === 'celular' && n > lay.cols);
}

/* Pastas (E3) e páginas (E4) */
let page = 0;
const folders = () => set().folders || [];
const folderById = (id) => folders().find((f) => f.id === id);
// Itens da tela inicial: apps que não estão em pastas + pastas (com pelo menos um app visível), na ordem salva.
function homeItems() {
  const apps = allApps().filter((a) => !a.o.hidden);
  const byId = new Map(apps.map((a) => [a.id, a]));
  const inFolder = new Set(folders().flatMap((f) => f.apps));
  const items = [
    ...apps.filter((a) => !inFolder.has(a.id)).map((a) => ({ key: a.id, name: a.name, app: a })),
    ...folders().map((f) => ({ key: `folder:${f.id}`, name: f.name, folder: f, apps: f.apps.map((id) => byId.get(id)).filter(Boolean) })).filter((f) => f.apps.length),
  ];
  const idx = new Map(set().order.map((id, i) => [id, i]));
  const at = (it) => (idx.has(it.key) ? idx.get(it.key) : 1e6);
  return items.sort((a, b) => at(a) - at(b) || a.name.localeCompare(b.name, 'pt-BR'));
}
function statusDot(a) {
  if (!set().showStatus || a.state === 'unknown' || a.kind !== 'runtipi') return '';
  const down = a.health === 'down' && a.state !== 'stopped';
  const label = down ? 'Fora do ar' : { running: 'Rodando', stopped: 'Parado', partial: 'Parcialmente rodando' }[a.state] || '';
  return `<i class="status-dot ${a.state} ${down ? 'down' : ''}" title="${label}"></i>`;
}
function appTileHTML(a, i, extra = '') {
  const url = appUrl(a);
  return `<a class="app" role="listitem" href="${esc(url || '#')}" ${set().openIn !== 'same' ? 'target="_blank"' : ''} rel="noopener noreferrer" data-app="${esc(a.id)}" data-key="${esc(a.id)}" draggable="false" style="--i:${i}" title="${esc(a.name)}${url ? '\n' + esc(url) : ''}" ${extra}>
    ${appIconHTML(a, 'app-icon', statusDot(a) + (a.update ? `<i class="app-upd" title="Atualização disponível: ${esc(a.update.available || '')}">${svg('arrowUp')}</i>` : '')
      + (a.priv ? `<i class="app-priv" title="Requer privilégios: a receita deste app tem poderes sobre o servidor (veja na Loja)">${svg('shield')}</i>` : ''))}<span class="app-name">${esc(a.name)}</span></a>`;
}
function itemHTML(it, i) {
  if (it.app) return appTileHTML(it.app, i);
  const down = it.apps.some((a) => a.health === 'down' && a.state !== 'stopped');
  return `<button class="app folder" role="listitem" data-folder="${esc(it.folder.id)}" data-key="${esc(it.key)}" draggable="false" style="--i:${i}" title="${esc(it.name)} (${it.apps.length} apps)">
    <span class="app-icon folder-icon">${it.apps.slice(0, 9).map((a) => appIconHTML(a, 'fi-mini')).join('')}${down && set().showStatus ? '<i class="status-dot down" title="Algum app fora do ar"></i>' : ''}</span><span class="app-name">${esc(it.name)}</span></button>`;
}
function goPage(n) {
  const track = $('#app-grid .pages-track'); if (!track) return false;
  const pages = $$('.app-page', track), to = clamp(n, 0, pages.length - 1);
  if ($('#app-grid').classList.contains('stacked')) { // Páginas uma embaixo da outra: rola até ela
    if (to === page) return false;
    page = to; pages[to]?.scrollIntoView({ behavior: set().reduceMotion ? 'auto' : 'smooth', block: 'start' });
    return true;
  }
  if (to === page && Math.abs(track.scrollLeft - to * track.clientWidth) < 4) return false;
  page = to;
  track.scrollTo({ left: to * track.clientWidth, behavior: set().reduceMotion ? 'auto' : 'smooth' });
  return true;
}
// guarda a ordem atual da tela inicial, com `key` movido para a posição de `beforeKey` (ou o fim)
function reorder(key, beforeKey) {
  const keys = homeItems().map((it) => it.key).filter((k) => k !== key);
  const to = beforeKey ? keys.indexOf(beforeKey) : -1;
  keys.splice(to < 0 ? keys.length : to, 0, key);
  set().order = keys;
}
function removeFromFolders(id) {
  const st = set();
  st.folders = folders().map((f) => ({ ...f, apps: f.apps.filter((x) => x !== id) }));
}
// pasta com 0 ou 1 app deixa de existir (o app que sobrou volta para o lugar da pasta)
// os apps que saem de uma pasta ficam na página dela
function inheritPage(folderKey, appKeys) {
  const place = appPlace();
  if (!Number.isInteger(place[folderKey])) return;
  for (const k of appKeys) place[k] = place[folderKey];
}
function tidyFolders() {
  const st = set();
  for (const f of folders()) {
    if (f.apps.length > 1) continue;
    const key = `folder:${f.id}`, i = st.order.indexOf(key);
    if (i >= 0) st.order.splice(i, 1, ...f.apps);
    inheritPage(key, f.apps);
  }
  st.folders = folders().filter((f) => f.apps.length > 1);
}
function dropInto(dragKey, targetKey) {
  const st = set();
  if (dragKey.startsWith('folder:')) return false; // pasta dentro de pasta: não
  if (targetKey.startsWith('folder:')) {
    const f = folderById(targetKey.slice(7)); if (!f) return false;
    removeFromFolders(dragKey);
    folderById(f.id).apps.push(dragKey);
    tidyFolders(); save(); renderApps();
    toast(`Na pasta ${f.name}`, appById(dragKey)?.name || '');
    return true;
  }
  // app sobre app: cria uma pasta no lugar do alvo
  const id = Math.random().toString(36).slice(2, 9);
  removeFromFolders(dragKey); removeFromFolders(targetKey);
  if (placed(targetKey)) appPlace()[`folder:${id}`] = appPlace()[targetKey]; // a pasta nasce na página do alvo
  reorder(`folder:${id}`, targetKey);
  st.order = st.order.filter((k) => k !== targetKey && k !== dragKey);
  st.folders = [...folders(), { id, name: 'Pasta', apps: [targetKey, dragKey] }];
  tidyFolders(); save(); renderApps();
  toast('Pasta criada', 'Abra a pasta para dar um nome.', { label: 'Renomear', run: () => renameFolder(id) });
  return true;
}
async function renameFolder(id) {
  const f = folderById(id); if (!f) return;
  const name = await promptDialog('Nome da pasta', { label: 'Nome', value: f.name, okLabel: 'Salvar' });
  if (!name) return;
  f.name = name.slice(0, 40); save(); renderApps();
  $(`.folder-dialog[data-fid="${CSS.escape(id)}"] .fd-name`)?.replaceChildren(document.createTextNode(f.name));
}
function ungroupFolder(id) {
  const st = set(), key = `folder:${id}`, f = folderById(id); if (!f) return;
  const i = st.order.indexOf(key);
  if (i >= 0) st.order.splice(i, 1, ...f.apps);
  inheritPage(key, f.apps);
  st.folders = folders().filter((x) => x.id !== id);
  save(); renderApps();
}
function openFolder(id) {
  const f = folderById(id); if (!f) return;
  const draw = (el) => {
    const apps = folderById(id)?.apps.map(appById).filter((a) => a && !a.o.hidden) || [];
    $('.fd-grid', el).innerHTML = apps.map((a, i) => appTileHTML(a, i, 'data-in-folder="1"')).join('');
  };
  const d = openDialog(`<div class="folder-dialog" data-fid="${esc(id)}"><button class="fd-name" data-fd="rename" title="Renomear">${esc(f.name)}</button><div class="fd-grid app-grid"></div>
    <p class="fd-hint">Clique com o botão direito num app para tirá-lo da pasta.</p></div>`, { cls: 'fd-dialog', width: 560 });
  draw(d.el);
  d.el.addEventListener('click', (e) => {
    if (e.target.closest('[data-fd="rename"]')) { renameFolder(id); return; }
    const el = e.target.closest('.app'); if (!el) return;
    const a = appById(el.dataset.app);
    if (appClick(e, a, el) && !appUrl(a)) return;
    setTimeout(() => d.close(), 50);
  });
  d.el.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.app'); if (!el) return;
    e.preventDefault();
    const a = appById(el.dataset.app);
    contextMenu(e.clientX, e.clientY, [
      { icon: 'external', label: 'Abrir', run: () => openApp(a) },
      { icon: 'info', label: 'Detalhes, logs e uso…', hidden: a.kind !== 'runtipi', run: () => openAppDetails(a) },
      { icon: 'arrowUp', label: 'Tirar da pasta', run: () => {
        removeFromFolders(a.id); inheritPage(`folder:${id}`, [a.id]); reorder(a.id, `folder:${id}`); tidyFolders(); save(); renderApps();
        if (folderById(id)) draw(d.el); else d.close();
      } },
    ]);
  });
}
function folderMenu(id, x, y) {
  contextMenu(x, y, [
    { icon: 'folder', label: 'Abrir', run: () => openFolder(id) },
    { icon: 'edit', label: 'Renomear…', run: () => renameFolder(id) },
    { icon: 'layers', label: 'Mover para a página…', hidden: !set().appPages, run: () => moveItemToPage(`folder:${id}`) },
    '-',
    { icon: 'grid', label: 'Desfazer a pasta', run: () => ungroupFolder(id) },
  ]);
}
(() => {
  const grid = $('#app-grid');
  grid.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="add-link"]')) { linkDialog(); return; }
    const dot = e.target.closest('[data-page]'); if (dot) { goPage(+dot.dataset.page); return; }
    const fo = e.target.closest('[data-folder]'); if (fo) { openFolder(fo.dataset.folder); return; }
    const el = e.target.closest('.app'); if (!el) return;
    appClick(e, appById(el.dataset.app), el);
  });
  grid.addEventListener('contextmenu', (e) => {
    const fo = e.target.closest('[data-folder]');
    if (fo) { e.preventDefault(); folderMenu(fo.dataset.folder, e.clientX, e.clientY); return; }
    const el = e.target.closest('.app'); if (!el) return;
    e.preventDefault();
    appMenu(appById(el.dataset.app), e.clientX, e.clientY, el);
  });
  // roda do mouse (vertical) sobre as páginas também troca de página
  let wheelAt = 0;
  grid.addEventListener('wheel', (e) => {
    if (!grid.classList.contains('paged') || Math.abs(e.deltaY) < Math.abs(e.deltaX) || Math.abs(e.deltaY) < 20) return;
    e.preventDefault();
    if (Date.now() - wheelAt < 450) return;
    wheelAt = Date.now(); goPage(page + (e.deltaY > 0 ? 1 : -1));
  }, { passive: false });

  /* Arrastar ícones (0.13.0): feito pelo BrunOS, como os widgets. Enquanto arrasta, os outros ícones
     escorregam para abrir espaço (em fila); soltar no meio de outro app cria uma pasta (ou entra nela); na
     beira da tela muda de Página. No celular, segurar o dedo entra no modo Organizar, e aí arrasta. */
  let ad = null, aHold = 0, aSuppress = false;
  const zone = (x, el) => { const r = el.getBoundingClientRect(), fx = (x - r.left) / r.width; return fx > 0.28 && fx < 0.72 ? 'into' : fx <= 0.28 ? 'before' : 'after'; };
  grid.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const el = e.target.closest('.app[data-key]'); if (!el) return;
    ad = { el, key: el.dataset.key, x0: e.clientX, y0: e.clientY, pid: e.pointerId };
    if (e.pointerType !== 'mouse' && !wEditing) { // celular: segurar o dedo entra no modo Organizar
      clearTimeout(aHold);
      aHold = setTimeout(() => { aHold = 0; ad = null; navigator.vibrate?.(15); aSuppress = true; setWidgetEditing(true); }, 500);
      ad.hold = true;
    }
  });
  addEventListener('pointermove', (e) => {
    if (!ad || e.pointerId !== ad.pid) return;
    const d = Math.hypot(e.clientX - ad.x0, e.clientY - ad.y0);
    if (ad.hold) { if (d > 10) { clearTimeout(aHold); ad = null; } return; }
    if (!ad.on) { if (d < 6) return; aStart(e); }
    aMove(e);
  });
  const aEnd = (cancel) => {
    clearTimeout(aHold);
    setTimeout(() => { aSuppress = false; }, 60);
    if (!ad) return;
    const s = ad; ad = null;
    if (s.on) aDrop(s, cancel);
  };
  addEventListener('pointerup', () => aEnd(false));
  addEventListener('pointercancel', () => aEnd(true));
  grid.addEventListener('click', (e) => { if (aSuppress) { aSuppress = false; e.preventDefault(); e.stopPropagation(); } }, true);
  grid.addEventListener('dragstart', (e) => { if (e.target.closest?.('.app')) e.preventDefault(); }); // sem o arrastar nativo
  function aStart(e) {
    const r = ad.el.getBoundingClientRect(), g = ad.el.cloneNode(true), hs = scaleOf('home');
    g.classList.add('app-ghost');
    // o fantasma fica no body (fora do zoom da Tela inicial): mesmo zoom, para ficar do mesmo tamanho
    Object.assign(g.style, { width: `${r.width / hs}px`, height: `${r.height / hs}px`, zoom: String(hs) });
    document.body.append(g);
    Object.assign(ad, { on: true, ghost: g, gx: ad.x0 - r.left, gy: ad.y0 - r.top, snap: areaSnapshot() });
    ad.el.classList.add('app-origin'); document.body.classList.add('w-dragging');
    aSuppress = true;
  }
  // move o ícone no DOM e anima os vizinhos escorregando até o lugar novo
  function flipMove(box, fn) {
    const els = $$('.app', grid), first = new Map(els.map((el) => [el, el.getBoundingClientRect()]));
    fn();
    if (reduced()) return;
    for (const el of els) {
      if (el === ad?.el) continue;
      const hs = scaleOf('home'), a = first.get(el), b = el.getBoundingClientRect(), dx = (a.left - b.left) / hs, dy = (a.top - b.top) / hs;
      if (Math.abs(dx) + Math.abs(dy) > 1) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }
  function aMove(e) {
    const hs = scaleOf('home');
    ad.ghost.style.transform = `translate(${(e.clientX - ad.gx) / hs}px, ${(e.clientY - ad.gy) / hs}px)`;
    const edge = e.clientX < 40 ? -1 : e.clientX > innerWidth - 40 ? 1 : 0; // beira da tela: muda de Página
    if (edge && !ad.edgeT) ad.edgeT = setTimeout(() => { if (ad) ad.edgeT = 0; goPage(page + edge); }, 650);
    if (!edge) { clearTimeout(ad.edgeT); ad.edgeT = 0; }
    ad.ghost.style.display = 'none';
    const under = document.elementFromPoint(e.clientX, e.clientY);
    ad.ghost.style.display = '';
    $$('.drop-into', grid).forEach((x) => x.classList.remove('drop-into'));
    ad.into = null;
    const tgt = under?.closest('.app[data-key]'), box = under?.closest('.page-apps');
    if (tgt && tgt !== ad.el && grid.contains(tgt)) {
      const z = zone(e.clientX, tgt);
      if (z === 'into' && !ad.key.startsWith('folder:')) { tgt.classList.add('drop-into'); ad.into = tgt.dataset.key; return; }
      const parent = tgt.parentElement, ref = z === 'before' ? tgt : tgt.nextElementSibling;
      if (ad.el.parentElement !== parent || ad.el.nextElementSibling !== ref) flipMove(parent, () => parent.insertBefore(ad.el, ref));
    } else if (box && !tgt && ad.el.parentElement !== box && grid.contains(box)) { // espaço vazio de outra tela: vai para o fim dela
      $('.page-new-hint', box)?.remove();
      flipMove(box, () => box.append(ad.el));
    }
  }
  function aDrop(s, cancel) {
    clearTimeout(s.edgeT); s.ghost.remove(); s.el.classList.remove('app-origin'); document.body.classList.remove('w-dragging');
    $$('.drop-into', grid).forEach((x) => x.classList.remove('drop-into'));
    if (cancel) { renderApps(); return; }
    if (s.into && dropInto(s.key, s.into)) return;
    // a ordem nova é a da tela: a página onde ele ficou e quem vem logo depois dele
    const pg = s.el.closest('.app-page');
    if (pg) placeItem(s.key, +pg.dataset.real);
    let next = s.el.nextElementSibling;
    while (next && !next.dataset?.key) next = next.nextElementSibling;
    reorder(s.key, next ? next.dataset.key : null);
    compactPages(); save(); renderApps();
    undoToast('App no lugar novo', s.snap);
  }
  // setas do teclado trocam de página (fora de campos de texto, janelas e menus)
  document.addEventListener('keydown', (e) => {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey) return;
    if (dialogs.length || currentSheet || wins.frontId() || menuOpen() || document.body.classList.contains('is-locked') || e.target.closest?.('input,textarea,select,.xterm,.cm-editor')) return;
    if (goPage(page + (e.key === 'ArrowRight' ? 1 : -1))) e.preventDefault();
  });
})();
function appMenu(a, x, y, el) {
  const st = set();
  const pinned = st.dock.includes(a.id);
  const urls = a.kind === 'runtipi' ? appUrls(a) : {}, alt = !!(urls.domain && urls.port);
  const dot = (f) => ({ status: formStatus(a, f) === 'up' ? 'up' : 'off', tip: FORM_TIP[formStatus(a, f)] });
  el?.classList.add('menu-open');
  const url = appUrl(a), brunos = st.openIn === 'brunos', open = wins.has(a.id);
  const origin = el?.querySelector('.app-icon') || el?.closest?.('.dock-item') || null;
  const setForceTab = (v) => { st.apps[a.id] = { ...(st.apps[a.id] || {}), forceTab: v }; save(); };
  const integSug = a.kind === 'runtipi' ? (S.integSugg || []).find((s) => s.app === String(a.urn || a.id).split(':')[0]) : null;
  const integConn = integSug && (S.integrations || []).find((it) => it.kind === integSug.kind);
  contextMenu(x, y, [
    { icon: 'external', label: open ? 'Mostrar janela' : 'Abrir', run: () => (open ? wins.open({ id: a.id }) : openApp(a, { originEl: origin })) },
    { icon: 'winMax', label: a.frame === 'no' ? 'Abrir em janela (o app não permite)' : 'Abrir em janela', hidden: !url || open || (brunos && opensInWindow(a)), run: () => openApp(a, { mode: 'window', originEl: origin }) },
    { icon: 'external', label: 'Abrir em nova aba', hidden: !url || (!brunos && !open), run: () => openApp(a, { mode: 'tab' }) },
    { icon: 'x', label: 'Fechar janela', hidden: !open, run: () => wins.close(a.id) },
    { icon: 'external', label: a.o.forceTab ? 'Voltar a abrir no BrunOS' : 'Sempre abrir em nova aba', hidden: !brunos || !url || (a.frame === 'no' && !a.o.forceTab), run: () => setForceTab(!a.o.forceTab) },
    { icon: 'info', label: 'Detalhes, logs e uso…', hidden: a.kind !== 'runtipi', run: () => openAppDetails(a) },
    // 0.39.0: app que o BrunOS sabe ler → leva à janela Integrações (já conectado: abre a Integração)
    { icon: 'link', label: integConn ? 'Integração…' : 'Conectar integração…', hidden: !integSug, run: () => openIntegrations(integConn ? { edit: integConn.id } : { kind: integSug.kind, app: integSug.app }) },
    { icon: 'globe', label: 'Abrir pelo domínio', dot: dot('domain'), title: urls.domain, hidden: !alt, run: () => window.open(urls.domain, '_blank', 'noopener') },
    { icon: 'network', label: `Abrir pela porta (${a.port})`, dot: dot('port'), title: urls.port, hidden: !alt, run: () => window.open(urls.port, '_blank', 'noopener') },
    { icon: 'copy', label: 'Copiar endereço', hidden: !appUrl(a), run: async () => { try { await navigator.clipboard.writeText(appUrl(a)); toast('Endereço copiado', appUrl(a)); } catch { toast('Não deu para copiar', appUrl(a)); } } },
    '-',
    { icon: 'edit', label: 'Personalizar…', run: () => editAppDialog(a) },
    { icon: 'pin', label: pinned ? 'Remover do dock' : 'Fixar no dock', run: () => { st.dock = pinned ? st.dock.filter((i) => i !== a.id) : [...st.dock, a.id]; save(); renderDock(); } },
    { icon: 'layers', label: 'Mover para a página…', hidden: !st.appPages || !!el?.dataset.inFolder || !el, run: () => moveItemToPage(a.id) },
    { icon: 'refresh', label: 'Reiniciar app', hidden: !(S.dockerActions && a.kind === 'runtipi' && a.state !== 'stopped'), run: () => restartApp(a) },
    { icon: 'power', label: a.state === 'stopped' ? 'Ligar app' : 'Parar app', hidden: !(S.dockerActions && a.kind === 'runtipi' && a.state !== 'unknown'), run: () => startStopApp(a) },
    '-',
    { icon: 'eyeOff', label: 'Ocultar da tela inicial', run: () => { st.apps[a.id] = { ...(st.apps[a.id] || {}), hidden: true }; save(); renderApps(); toast(`${a.name} oculto`, 'Mostre de novo em Configurações → Apps.'); } },
    { icon: 'trash', label: 'Remover atalho', danger: true, hidden: a.kind !== 'link', run: () => { st.links = st.links.filter((l) => `link:${l.id}` !== a.id); st.dock = st.dock.filter((i) => i !== a.id); save(); renderApps(); renderDock(); } },
  ], () => el?.classList.remove('menu-open'));
}
async function startStopApp(a) {
  const stop = a.state !== 'stopped';
  if (!(await confirmDialog(`${stop ? 'Parar' : 'Ligar'} ${a.name}?`, stop ? 'Pelo BrunOS o Runtipi não fica sabendo: se o servidor ou o Runtipi reiniciar, o app volta a ligar. Para parar de vez, pare pelo painel do Runtipi.' : 'Os containers do app serão ligados.', stop ? 'Parar' : 'Ligar', { danger: stop }))) return;
  try { await (stop ? api.app.stop(a.urn) : api.app.start(a.urn)); toast(`${a.name} ${stop ? 'parado' : 'ligado'}`); setTimeout(loadApps, 1500); }
  catch (e) { toastError(e, `Não foi possível ${stop ? 'parar' : 'ligar'}`); }
}
// Detalhes do app (logs, uso, disponibilidade, ações): módulo carregado só quando abre
function openAppDetails(a) {
  if (!a) return;
  import('./appinfo.js').then((m) => m.appDetails(a, {
    iconHTML: (x) => appIconHTML(x, 'app-icon ai-icon'), appUrl, accessHTML: accessHint, openApp, runtipiBase, dockerActions: S.dockerActions,
    monitored: (x) => !set().apps[x.id]?.noMonitor,
    setMonitored: (x, on) => { const st = set(); st.apps[x.id] = { ...(st.apps[x.id] || {}), noMonitor: !on }; save(); },
    reload: () => setTimeout(loadApps, 1500),
  })).catch((e) => toastError(e, 'Não deu para abrir os detalhes'));
}
async function restartApp(a) {
  if (!(await confirmDialog(`Reiniciar ${a.name}?`, 'Os containers do app serão reiniciados. Leva alguns segundos.', 'Reiniciar'))) return;
  try { const r = await api.restart(a.urn); toast(`${a.name} reiniciado`, `${r.restarted} container(s)`); setTimeout(loadApps, 3000); }
  catch (e) { toastError(e, 'Não foi possível reiniciar'); }
}

/* ── Loja (0.18.0): primeira janela do sistema no gerenciador de janelas ─── */
const STORE_WIN = 'sys:store', PANEL_WIN = 'sys:runtipi';
const STORE_TILE = 'linear-gradient(160deg,#5fd0ff 0%,#3a7bff 48%,#5b3df0 100%)';
// Abre a tela do Runtipi pedida pela Loja (instalar um app): em Janela de app quando dá, senão em nova aba.
function openRuntipiPanel(url, title, frame) {
  const blocked = frame === 'no' || (location.protocol === 'https:' && /^http:/i.test(url));
  if (set().openIn !== 'brunos' || blocked) { window.open(url, '_blank', 'noopener'); return; }
  if (wins.has(PANEL_WIN)) wins.close(PANEL_WIN, false); // outra página do Runtipi estava aberta
  wins.open(appWindow({ id: PANEL_WIN, name: title }, url, { iconHTML: '<span class="win-app-ico" style="--tile:#fff"><img src="assets/icons/tipi.webp" alt=""></span>', originEl: $('[data-sys="runtipi"]') }));
}
const storeCtx = {
  iconHTML: `<span class="win-app-ico" style="--tile:${STORE_TILE}">${svg('bag')}</span>`,
  runtipiBase: () => runtipiBase(),
  installed: (urn) => S.apps.find((a) => a.urn === urn),
  openApp: (urn) => openApp(allApps().find((a) => a.urn === urn)),
  appDetails: (urn) => openAppDetails(allApps().find((a) => a.urn === urn)),
  showUpdates: () => showUpdates(),
  reloadApps: () => loadApps(),
  openPanel: openRuntipiPanel,
  get openTerminal() { return S.terminal === false ? null : (o) => openTerminal(o); }, // criar a Senha de configuração (digita, não executa)
  favs: () => set().storeFavs || [],
  setFavs: (list) => { set().storeFavs = list; save(); },
};
// Abre a Loja (ou traz de volta); urn = já na página de um app.
function openStore({ originEl, urn } = {}) {
  if (currentSheet) closeSheet();
  if (wins.has(STORE_WIN)) {
    wins.dockClick(STORE_WIN);
    if (urn) import('./store.js').then((m) => m.showStoreApp(urn));
    return;
  }
  import('./store.js').then((m) => wins.open(m.storeWindow(storeCtx, { originEl: originEl || $('[data-sys="store"]'), urn })))
    .catch((e) => toastError(e, 'Não deu para abrir a Loja'));
}

/* ── Dock (ampliação igual à do Umbrel: 50 → 80 px em ±150 px) ─── */
const SYS = {
  files: { label: 'Arquivos', glyph: 'folder', tile: 'linear-gradient(160deg,#ffb199 0%,#ff6a88 45%,#c04fd0 100%)', run: (el) => openSheet('files', el) },
  // janela Discos (0.15.0): fixa, logo depois de Arquivos
  disks: { label: 'Discos', glyph: 'disks', tile: 'linear-gradient(160deg,#9fe3d0 0%,#3fb1a8 45%,#2a6f8f 100%)', run: (el) => openSheet('disks', el) },
  // com a tela de instalar do Runtipi aberta em janela (pela Loja), o ícone traz essa janela de volta
  runtipi: { label: 'Runtipi', icon: 'tipi', tile: '#ffffff', badge: () => 0, run: () => (wins.has(PANEL_WIN) ? wins.dockClick(PANEL_WIN) : openUrl(runtipiBase())) },
  // Loja (0.18.0): janela do BrunOS com os apps das lojas do Runtipi (antes abria a página do Runtipi)
  store: { label: 'Loja', glyph: 'bag', tile: STORE_TILE, run: (el) => openStore({ originEl: el }) },
  live: { label: 'Uso ao vivo', glyph: 'activity', tile: 'linear-gradient(160deg,#2e5e46 0%,#123324 100%)', run: () => liveUsageDialog() },
  widgets: { label: 'Widgets', glyph: 'grid', tile: 'linear-gradient(160deg,#ffd36e 0%,#ff9f43 50%,#f0643c 100%)', run: (el) => openSheet('widgets', el) },
  // janela Integrações (0.39.0, decisão 74): os apps conectados e o que cada um libera
  integrations: { label: 'Integrações', glyph: 'link', tile: 'linear-gradient(160deg,#8fd3ff 0%,#5b8cff 50%,#7a5cff 100%)', run: (el) => openSheet('integrations', el) },
  settings: { label: 'Configurações', glyph: 'sliders', tile: 'linear-gradient(160deg,#a5adbd 0%,#5d6577 100%)', run: (el) => openSheet('settings', el) },
  // fica sempre (0.12.0; dá para esconder em Apps no dock); o pontinho aparece com Abas abertas
  terminal: { label: 'Terminal', glyph: 'terminal', tile: 'linear-gradient(160deg,#454c5e 0%,#191c24 100%)', run: () => openTerminal() },
};
const DOCK = { base: 50, zoom: 80, range: 150 };
let dockMouseX = null, dockRaf = 0, tipFor = null;
// Ícones do sistema que o Bruno escondeu do dock (Configurações nunca some)
const dockHidden = (k) => (set().dockHide || []).includes(k);
function renderDock() {
  const box = $('.dock-items');
  const tabs = termMod?.tabCount?.() ?? S.termTabs ?? 0;
  // Ícones do sistema: todos por padrão; dá para esconder qualquer um menos Configurações (0.39.0, dock
  // configurável, a mesma escolha em todos os aparelhos). O Terminal volta enquanto houver Abas abertas.
  const sysHTML = Object.entries(SYS).filter(([k]) => k === 'settings' || (k === 'terminal' ? S.terminal !== false && (!dockHidden('terminal') || tabs > 0) : !dockHidden(k))).map(([k, it]) => `<div class="dock-item" data-sys="${k}" data-label="${esc(k === 'terminal' ? (tabs ? `Terminal · ${tabs} ${tabs === 1 ? 'aba' : 'abas'}` : 'Terminal') : it.label)}">
    <button style="--tile:${it.tile}" aria-label="${esc(it.label)}">${it.icon ? `<img src="assets/icons/${it.icon}.webp" alt="">` : svg(it.glyph, 'glyph')}</button><span class="open-dot"></span></div>`).join('');
  const pins = set().dock.map(appById).filter(Boolean);
  const appItem = (a) => {
    const info = iconInfo(a);
    return `<div class="dock-item" data-app="${esc(a.id)}" data-label="${esc(a.name)}"><button style="--tile:${tileCss(a, info)}" aria-label="${esc(a.name)}">${info.src ? `<img src="${esc(info.src)}" alt="" class="${info.full ? 'full' : ''}">` : `<span class="initial">${esc(a.name[0])}</span>`}</button><span class="open-dot"></span></div>`;
  };
  // Janelas de app abertas de apps não fixados: depois de um segundo divisor, somem ao fechar (0.17.0)
  const opened = dockOpened();
  box.innerHTML = sysHTML + (pins.length ? '<div class="dock-divider"></div>' + pins.map(appItem).join('') : '')
    + (opened.length ? '<div class="dock-divider"></div>' + opened.map(appItem).join('') : '');
  dockSig = opened.map((a) => a.id).join('|');
  sizeDock(); markDockOpen(); wins.layout();
}
var dockSig = ''; // var: renderDock pode rodar antes desta linha
function dockOpened() { return wins.list().map((w) => w.id).filter((id) => !set().dock.includes(id)).map(appById).filter(Boolean); }
// as janelas mudaram: redesenha a dock só se mudou quem aparece nela (senão só o pontinho)
function onWindowsChange() {
  if (dockOpened().map((a) => a.id).join('|') !== dockSig) renderDock(); else markDockOpen();
}
function sizeDock() {
  const items = $$('.dock-item'), n = items.length || 1, mobile = innerWidth < 640, gap = mobile ? 6 : 10, pad = mobile ? 8 : 12;
  DOCK.base = clamp(Math.floor((innerWidth - 16 - pad * 2 - gap * (n - 1) - 12) / n), 34, 50);
  DOCK.zoom = Math.round(DOCK.base * 1.6);
  items.forEach((el) => { el._size = DOCK.base; el.style.width = el.style.height = DOCK.base + 'px'; });
  $('#dock').style.height = mobile ? DOCK.base + 16 + 'px' : '';
}
function dockFrame() {
  let moving = false;
  for (const el of $$('.dock-item')) {
    const r = el.getBoundingClientRect();
    const d = dockMouseX == null ? Infinity : Math.abs(dockMouseX - (r.left + r.width / 2));
    const f = d >= DOCK.range ? 0 : (Math.cos((d / DOCK.range) * Math.PI) + 1) / 2;
    const target = DOCK.base + (DOCK.zoom - DOCK.base) * f;
    const cur = el._size ?? DOCK.base, next = cur + (target - cur) * 0.28;
    el._size = Math.abs(next - target) < 0.15 ? target : next;
    if (el._size !== target) moving = true;
    el.style.width = el.style.height = el._size + 'px';
  }
  dockRaf = moving ? requestAnimationFrame(dockFrame) : 0;
  positionTip();
}
const kickDock = () => { if (!dockRaf) dockRaf = requestAnimationFrame(dockFrame); };
function positionTip() {
  const tip = $('#dock-tip');
  if (!tipFor || !tipFor.isConnected) { tip.classList.remove('show'); return; }
  const r = tipFor.getBoundingClientRect();
  tip.textContent = tipFor.dataset.label;
  tip.style.left = r.left + r.width / 2 + 'px';
  tip.style.top = r.top - 36 + 'px';
  tip.classList.add('show');
}
(() => {
  const dock = $('#dock'), fine = matchMedia('(pointer: fine)').matches;
  dock.addEventListener('mousemove', (e) => {
    if (fine && !set().reduceMotion) { dockMouseX = e.clientX; kickDock(); }
    const item = e.target.closest('.dock-item');
    if (item !== tipFor) { tipFor = item; positionTip(); }
  });
  dock.addEventListener('mouseleave', () => { dockMouseX = null; tipFor = null; positionTip(); kickDock(); });
  dock.addEventListener('click', (e) => {
    const item = e.target.closest('.dock-item'); if (!item) return;
    item.classList.remove('bounce'); void item.offsetWidth; item.classList.add('bounce');
    if (item.dataset.sys) { const k = item.dataset.sys; if (wins.has(`sys:${k}`) && k !== 'store') wins.dockClick(`sys:${k}`); else SYS[k].run(item); }
    else if (wins.has(item.dataset.app)) { if (currentSheet) closeSheet(); wins.dockClick(item.dataset.app); }
    else openApp(appById(item.dataset.app), { originEl: item });
  });
  dock.addEventListener('contextmenu', (e) => {
    const item = e.target.closest('.dock-item[data-app]'); if (!item) return;
    e.preventDefault();
    appMenu(appById(item.dataset.app), e.clientX, e.clientY);
  });
})();
const markDockOpen = () => {
  const tabs = termMod?.tabCount?.() ?? S.termTabs ?? 0; // o pontinho do Terminal = há Abas abertas
  $$('.dock-item').forEach((el) => el.classList.toggle('open', el.dataset.app ? wins.has(el.dataset.app) : el.dataset.sys === 'terminal' ? tabs > 0
    : !!el.dataset.sys && (el.dataset.sys === currentSheet || wins.has(`sys:${el.dataset.sys}`)))); // Loja e tela do Runtipi são janelas
};

/* ── Janelas do sistema (0.23.0; antes eram "folhas") ──────────── */
// Arquivos, Discos, Widgets e Configurações abrem no gerenciador de Janelas (id "sys:<tipo>"), com o
// "Estilo das janelas" de Aparência (Folha ou Flutuante). O Arquivos pode abrir uma segunda janela.
const currentSheet = null; // (compatibilidade: não existe mais folha por cima de tudo)
const SYS_TITLE = { files: 'Arquivos', widgets: 'Widgets', integrations: 'Integrações', disks: 'Discos', settings: 'Configurações' };
const sysIcon = (kind) => { const s = SYS[kind]; return s ? `<span class="win-app-ico" style="--tile:${s.tile}">${svg(s.glyph)}</span>` : ''; };
export function openSheet(kind, originEl, opts = {}) {
  let id = `sys:${kind}`;
  // Arquivos (0.23.1): guias como num navegador; uma guia destacada (opts.adopt) abre numa janela nova
  if (kind === 'files' && opts.adopt) { let n = 2; while (wins.has(`sys:files:${n}`)) n++; id = `sys:files:${n}`; }
  else if (wins.has(id)) { // já aberta: traz para a frente e repassa o pedido (abrir pasta, disco, widget)
    wins.restore(id); wins.focus(id);
    if (kind === 'files' && (opts.root || opts.search)) import('./filetabs.js').then((m) => m.openInMain(opts));
    if (kind === 'widgets') import('./widgetsapp.js').then((m) => m.focusWidgets(opts));
    if (kind === 'integrations') import('./integapp.js').then((m) => m.focusIntegrations(opts));
    if (kind === 'disks') import('./disksapp.js').then((m) => m.focusDisk(opts));
    return;
  }
  // 0.38.0: as janelas do Arquivos mudam de título para a pasta da Guia ativa (onTitle, abaixo)
  const title = kind === 'files' && opts.adopt?.title ? opts.adopt.title : SYS_TITLE[kind];
  wins.open({
    id, title, icon: sysIcon(kind), originEl, at: opts.at, fromRect: opts.fromRect, slide: opts.slide,
    mount(body) {
      body.classList.add('sys-body', `sys-${kind}`);
      let cleanup = null, gone = false;
      const keep = (fn) => { if (gone) fn?.(); else cleanup = fn; };
      if (kind === 'settings') { renderSettings(body); return () => { gone = true; pickClose?.(); }; }
      body.innerHTML = '<div class="sheet-loading"></div>';
      const load = { files: () => import('./filetabs.js').then((m) => keep(m.mountTabs(body, { ctx: filesCtx, opts, adopt: opts.adopt, persist: id === 'sys:files',
          closeWin: () => wins.close(id), onTitle: (t) => wins.setTitle(id, t || SYS_TITLE.files),
          detach: (tab, drop) => openSheet('files', null, { adopt: tab, ...drop }) }))),
        widgets: () => import('./widgetsapp.js').then((m) => keep(m.mountWidgets(body, { ...opts, ctx: widgetsCtx }))),
        integrations: () => import('./integapp.js').then((m) => keep(m.mountIntegrations(body, { ...opts, ctx: integCtx }))),
        disks: () => import('./disksapp.js').then((m) => keep(m.mountDisks(body, { ...opts, ctx: disksCtx }))) }[kind];
      load?.().catch((e) => toastError(e, `Não deu para abrir ${SYS_TITLE[kind]}`));
      return () => { gone = true; cleanup?.(); };
    },
  });
}
// O que a janela Discos precisa do resto da interface
const disksCtx = {
  get snapshot() { return S.snapshot; },
  onStats: (fn) => on('stats', fn),
  appIcon: (urn) => { const a = urn && appById(urn); return a ? appIconHTML(a, 'mini') : `<span class="mini sys">${svg('box')}</span>`; },
  openApp: (urn) => { const a = appById(urn); if (a) openAppDetails(a); },
  openFiles: (root, path) => openSheet('files', $('[data-sys="files"]'), { root, path }),
  scriptDialog: () => import('./energy.js').then((m) => m.scriptDialog()),
  get openTerminal() { return S.terminal === false ? null : (o) => openTerminal(o); }, // criar a Senha de configuração (digita, não executa)
  mapDisks: () => import('./files.js').then((m) => m.mapDisksDialog(filesCtx, () => { renderWidgets(); redraw(); })),
};
const openDisks = (opts = {}) => openSheet('disks', $('[data-sys="disks"]'), opts);
// Fecha uma janela do sistema (sem tipo: Configurações, que é quem mais chama isto ao levar a outra tela).
export function closeSheet(kind = 'settings') {
  pickClose?.();
  if (kind === 'all') { for (const w of wins.list()) if (wins.isSys(w.id) && w.id !== STORE_WIN) wins.close(w.id, false); return; }
  if (wins.has(`sys:${kind}`)) wins.close(`sys:${kind}`);
}
// O gerenciador de arquivos usa estes ganchos para conversar com o resto da interface.
const filesCtx = {
  get roots() { return S.roots; },
  set roots(v) { S.roots = v; },
  get favorites() { return set().favorites; },
  setFavorites(f) { set().favorites = f; save(); renderWidgets(); },
  get settings() { return set(); },
  saveSetting(k, v) { set()[k] = v; save(); },
  setWallpaperFromFile: async (blob) => uploadWallpaper(blob),
  openUrl: (href) => openUrl(href), // "Abrir no Plex" do aviso de vídeo mudo (0.34.0)
};

/* ── Configurações ─────────────────────────────────────────────── */
const SWATCH_HUES = [209, 259, 330, 6, 24, 45, 145, 174];
// Abas das Configurações (sem "Tudo"): abre na última usada neste aparelho; a pesquisa procura em todas
const SETTINGS_TABS = [['look', 'Aparência'], ['apps', 'Apps'], ['account', 'Conta'], ['system', 'Sistema']];
let settingsTab = (() => { try { const t = localStorage.getItem('brunos.settingsTab'); return SETTINGS_TABS.some(([k]) => k === t) ? t : 'look'; } catch { return 'look'; } })();
let settingsQuery = '';
const setSettingsTab = (t) => { settingsTab = t; try { localStorage.setItem('brunos.settingsTab', t); } catch { /* sem storage: só não lembra */ } };
// Apps no dock: botão com prévia dos ícones que abre uma lista suspensa com caixas de seleção.
function dockPickerBtn() {
  const pins = set().dock.map(appById).filter(Boolean);
  return `<button class="pick-btn" data-act="dock-pick" aria-haspopup="listbox">
    <span class="pick-icons">${pins.slice(0, 5).map((a) => appIconHTML(a, 'mini')).join('')}${pins.length > 5 ? `<span class="pick-more">+${pins.length - 5}</span>` : ''}</span>
    <span>${pins.length ? `${pins.length} ${pins.length === 1 ? 'app' : 'apps'}` : 'Escolher apps'}</span>${svg('chevD')}</button>`;
}
let pickClose = null;
function dockPicker(anchor, onChange) {
  closeMenu();
  if (pickClose) { pickClose(); return; }
  const apps = allApps();
  const pop = html(`<div class="ctx pick-pop" role="listbox" aria-multiselectable="true">
    ${apps.length > 8 ? `<label class="search-field pick-search">${svg('search')}<input placeholder="Procurar app" aria-label="Procurar app"></label>` : ''}
    <div class="pick-list"><div class="pick-sec">Ícones do sistema <small>(Configurações sempre fica)</small></div>${Object.entries(SYS).filter(([k]) => k !== 'settings' && (k !== 'terminal' || S.terminal !== false)).map(([k, it]) => `<label class="pick-row" data-name="${esc(it.label.toLowerCase())}">
      <input type="checkbox" value="sys:${k}" ${dockHidden(k) ? '' : 'checked'}><span class="map-check">${svg('check')}</span>
      <span class="mini" style="--tile:${it.tile}">${it.icon ? `<img src="assets/icons/${it.icon}.webp" alt="">` : svg(it.glyph, 'glyph')}</span><span class="pick-name">${esc(it.label)}</span></label>`).join('')}
      <div class="pick-sec">Apps <small>(depois do divisor)</small></div>${apps.map((a) => `<label class="pick-row" data-name="${esc(a.name.toLowerCase())}">
      <input type="checkbox" value="${esc(a.id)}" ${set().dock.includes(a.id) ? 'checked' : ''}><span class="map-check">${svg('check')}</span>
      ${appIconHTML(a, 'mini')}<span class="pick-name">${esc(a.name)}</span></label>`).join('') || '<div class="empty-note">Nenhum app</div>'}</div>
    <div class="pick-foot"><button class="pick-clear" type="button">Limpar</button><span data-count></span></div></div>`);
  $('#menu-host').append(pop);
  const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
  pop.style.left = clamp(r.right - pr.width, 8, innerWidth - pr.width - 8) + 'px';
  pop.style.top = (r.bottom + 6 + pr.height < innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - pr.height - 6)) + 'px';
  const count = () => { $('[data-count]', pop).textContent = `${set().dock.length} no dock`; };
  count();
  pop.addEventListener('change', (e) => {
    const id = e.target.value, st = set();
    if (id.startsWith('sys:')) { // ícones do sistema (0.39.0: todos menos Configurações): ficam por padrão, dá para esconder
      const k = id.slice(4);
      st.dockHide = e.target.checked ? (st.dockHide || []).filter((x) => x !== k) : [...new Set([...(st.dockHide || []), k])];
      save(); renderDock(); return;
    }
    st.dock = e.target.checked ? [...st.dock.filter((x) => x !== id), id] : st.dock.filter((x) => x !== id);
    save(); renderDock(); count(); onChange();
  });
  $('.pick-clear', pop).onclick = () => { set().dock = []; $$('input[type="checkbox"]:not([value^="sys:"])', pop).forEach((i) => { i.checked = false; }); save(); renderDock(); count(); onChange(); };
  const search = $('.pick-search input', pop);
  if (search) { search.oninput = () => { const v = search.value.trim().toLowerCase(); $$('.pick-row', pop).forEach((row) => { row.hidden = v && !row.dataset.name.includes(v); }); }; setTimeout(() => search.focus(), 30); }
  const close = () => { pop.remove(); pickClose = null; document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', esc_, true); };
  pickClose = close;
  const outside = (e) => { if (!pop.contains(e.target) && !e.target.closest('[data-act="dock-pick"]')) close(); };
  const esc_ = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  setTimeout(() => { document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', esc_, true); });
}
// Senha de configuração (0.20.0, pedido do Bruno): o que o servidor diz dela, lido ao abrir as
// Configurações. Criar e trocar continuam só no Terminal do servidor com sudo (quem entrar no BrunOS não
// consegue criar uma); a linha só leva até lá, com o comando já digitado.
const CFG_PW_CMD = 'sudo brunos-host senha-config';
let cfgPw = null; // null = conferindo; {has, at, lockedUntil, err}
async function loadCfgPw() {
  try {
    const i = await api.disks.formatInfo();
    cfgPw = { has: !!i.hasPassword, at: i.passwordAt || 0, lockedUntil: i.lockedUntil || 0, err: i.hasPassword ? '' : i.err || '' };
  } catch (err) { cfgPw = { err: err.message || 'o servidor não respondeu' }; }
  refreshSettings();
}
function cfgPwRow() {
  const base = { group: 'Sistema', cat: 'system', icon: 'key', title: 'Senha de configuração' };
  const term = S.terminal !== false;
  const go = (label, primary) => (term ? `<button class="pill-btn ${primary ? 'primary' : ''}" data-act="cfgpw-term">${svg('terminal')}${label}</button>`
    : `<button class="pill-btn" data-act="cfgpw-copy">${svg('copy')}Copiar comando</button>`);
  if (!cfgPw) return { ...base, desc: 'Conferindo no servidor…', ctrl: '' };
  if (cfgPw.err && !cfgPw.has) return { ...base, desc: `Não deu para conferir no servidor: ${esc(cfgPw.err)}`, ctrl: `<button class="pill-btn" data-act="cfgpw-check">${svg('refresh')}Conferir</button>` };
  if (!cfgPw.has) {
    return { ...base, hot: true,
      desc: `<b class="cfgpw-warn">Ainda não criada.</b> Uma segunda senha, só para as ações sensíveis do servidor (formatar discos e desinstalar apps). Ela é criada uma vez, no Terminal do servidor, para que ninguém que entre no BrunOS consiga criar uma. ${term ? 'O botão abre o Terminal com o comando já digitado: aperte Enter, digite a senha do seu usuário do servidor (pedida pelo sudo) e escolha a nova senha duas vezes.' : `Rode no terminal do servidor: <code>${CFG_PW_CMD}</code>`}`,
      ctrl: `${go('Criar agora', true)}<button class="pill-btn" data-act="cfgpw-check">Já criei</button>` };
  }
  const when = cfgPw.at ? `Criada em ${new Date(cfgPw.at * 1000).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Criada';
  const lock = cfgPw.lockedUntil > Date.now() / 1000 ? ` · <b class="cfgpw-warn">bloqueada até ${new Date(cfgPw.lockedUntil * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</b> por senhas erradas` : '';
  return { ...base, desc: `${when}${lock}. Pedida para formatar discos e desinstalar apps. Para trocar, o Terminal pede a senha atual.`, ctrl: go('Trocar', false) };
}
// − 85 % + e "Voltar a 100%" de uma Escala (part: 'home' | 'sys')
function scaleCtl(part) {
  const pct = scalePct(part), lbl = part === 'home' ? 'da tela inicial' : 'do sistema';
  return `<span class="scale-ctl"><button type="button" data-scale="${part}" data-d="-1" ${pct <= scaleMin() ? 'disabled' : ''} aria-label="Diminuir a escala ${lbl}">−</button><b aria-live="polite">${pct} %</b><button type="button" data-scale="${part}" data-d="1" ${pct >= SCALE.max ? 'disabled' : ''} aria-label="Aumentar a escala ${lbl}">+</button></span><button type="button" class="pill-btn sm scale-reset" data-scale="${part}" data-d="0" ${pct === 100 ? 'hidden' : ''}>Voltar a 100%</button>`;
}
function settingsRows() {
  const st = set();
  const pw = cfgPwRow(); // sem senha ainda: aparece em destaque no topo do Sistema; criada: junto do Terminal
  const range = (key, min, max, unit = '') => `<input type="range" min="${min}" max="${max}" value="${st[key]}" data-range="${key}" data-unit="${unit}" style="--p:${((st[key] - min) / (max - min)) * 100}%" aria-label="${key}"><span class="range-val">${st[key]}${unit}</span>`;
  const sw = (key, label) => `<button class="switch ${st[key] ? 'on' : ''}" data-toggle="${key}" role="switch" aria-checked="${!!st[key]}" aria-label="${label || key}"></button>`;
  const wps = [...BUILTIN_WALLPAPERS.map((id) => `builtin:${id}`), ...S.wallpapers.map((w) => `upload:${w.name}`), ...(S.localWallpaper ? ['local'] : [])];
  const hidden = allApps().filter((a) => a.o.hidden);
  const info = S.system?.info || {};
  return [
    { group: 'Aparência', cat: 'look', icon: 'image', title: 'Papel de parede', desc: st.wallpaperMode === 'schedule' ? 'Por horário: cada papel de parede vale a partir da hora marcada, até a próxima (troca sozinho, com a cor de destaque junto)' : 'Escolha uma imagem ou envie a sua. Também dá para soltar o arquivo em qualquer lugar da tela inicial',
      ctrl: `<div class="wp-ctrl"><div class="seg wp-mode"><button class="${st.wallpaperMode !== 'schedule' ? 'on' : ''}" data-wpmode="single">Um só</button><button class="${st.wallpaperMode === 'schedule' ? 'on' : ''}" data-wpmode="schedule">Por horário</button></div>${st.wallpaperMode === 'schedule' ? scheduleHTML(wps) : `<div class="wp-thumbs">${wps.map((id) => `<span class="wp-thumb-wrap"><button class="wp-thumb ${st.wallpaper === id ? 'on' : ''}" data-wp="${esc(id)}" style="background-image:url('${esc(wallpaperUrl(id, { thumb: true }))}')" aria-label="Papel de parede"></button>${id.startsWith('upload:') ? `<button class="wp-del" data-wp-del="${esc(id.slice(7))}" aria-label="Apagar">${svg('x')}</button>` : ''}</span>`).join('')}<button class="wp-thumb add" data-wp-add aria-label="Enviar imagem">${svg('plus')}</button></div>`}</div>` },
    { group: 'Aparência', cat: 'look', icon: 'palette', title: 'Cor de destaque', desc: 'Automática tira a cor dominante do papel de parede; Vibrante pega a mais saturada', ctrl: `<span class="brand-chip" title="Cor atual"><i></i></span><div class="seg">${[['auto', 'Automática'], ['vibrant', 'Vibrante'], ['manual', 'Manual']].map(([k, l]) => `<button class="${st.accentMode === k ? 'on' : ''}" data-accent="${k}">${l}</button>`).join('')}</div>${st.accentMode === 'manual' ? `<div class="swatches">${SWATCH_HUES.map((h) => `<button class="swatch ${st.manualHue === h ? 'on' : ''}" data-hue="${h}" style="background:hsl(${h} 80% 48%)" aria-label="Matiz ${h}"></button>`).join('')}<input type="range" min="0" max="359" value="${st.manualHue}" data-hue-range aria-label="Matiz" style="--p:${st.manualHue / 3.59}%;width:110px"></div>` : ''}` },
    { group: 'Aparência', cat: 'look', icon: 'apps', title: 'Escala da tela inicial', desc: `Deixa a saudação, os widgets, os ícones e a busca menores ou maiores, como a escala do Windows. Vale só neste aparelho${innerWidth < MOBILE_W ? ' (no celular, o mínimo é 85 %)' : ''}`, ctrl: scaleCtl('home') },
    { group: 'Aparência', cat: 'look', icon: 'winMax', title: 'Escala do sistema', desc: 'Janelas do BrunOS, dock, botões do canto, avisos e diálogos. Os apps abertos em janela não mudam. Vale só neste aparelho', ctrl: scaleCtl('sys') },
    { group: 'Aparência', cat: 'look', icon: 'layers', title: 'Efeito de vidro', desc: 'Desfoque atrás dos widgets, do dock e das janelas. Desligar alivia computadores mais fracos', ctrl: `${range('blur', 0, 40, 'px')}${sw('glass', 'Vidro')}` },
    { group: 'Aparência', cat: 'look', icon: 'apps', title: 'Organização da tela inicial', desc: `Tamanho e espaço dos ícones, última fileira de apps e o que fazer quando não cabe tudo. Agora: ${ICON_SIZES[iconSizeKey(st.iconSize)].name} · ${ICON_GAPS[st.iconGap] || 'Fixo'} · ${LAST_ROW[st.lastRow] || LAST_ROW.centro} · ${HOME_FIT[st.homeFit] || HOME_FIT.encolher}`,
      ctrl: `<button class="pill-btn" data-act="home-layout">${svg('apps')}Ajustar</button>` },
    { group: 'Aparência', cat: 'look', icon: 'grid', title: 'Widgets', desc: 'Crie, edite e organize os widgets na janela Widgets. Os apps de onde eles tiram dados ficam na janela Integrações', ctrl: `<button class="pill-btn" data-act="widgets">${svg('grid')}Abrir Widgets</button>` },
    (() => {
      const total = realPageCount(), p = Math.min(cfgPage, total - 1), c = pageCfg(p);
      return { group: 'Aparência', cat: 'look', icon: 'layers', title: 'Páginas da tela inicial', desc: 'Para cada página: a Disposição (onde ficam os widgets e os apps) e a Medida das Áreas (colunas × linhas). Também dá para mudar no modo Organizar',
        ctrl: `<div class="pgcfg">${total > 1 ? `<div class="seg">${Array.from({ length: total }, (_, i) => `<button class="${i === p ? 'on' : ''}" data-pgcfg="${i}">Página ${i + 1}</button>`).join('')}</div>` : ''}
          <div class="pgcfg-btns"><button class="pill-btn" data-pgpick="disp" data-pg="${p}">${dispSVG(c.disp)}${DISP_NAMES[c.disp]}</button>
          <button class="pill-btn" data-pgpick="wm" data-pg="${p}">${svg('grid')}Widgets ${c.wm[0]} × ${c.wm[1]}</button>
          <button class="pill-btn" data-pgpick="am" data-pg="${p}">${svg('apps')}Apps ${c.am === 'auto' ? 'automático' : `${c.am[0]} × ${c.am[1]}`}</button></div></div>` };
    })(),
    { group: 'Aparência', cat: 'look', icon: 'phone', title: 'No celular, widgets e apps em telas separadas', desc: 'Na tela pequena, os widgets de uma página ficam numa tela e os apps na seguinte (deslize para o lado). Desligado, ficam um embaixo do outro', ctrl: sw('mobileSplit', 'Widgets e apps em telas separadas no celular') },
    { group: 'Aparência', cat: 'look', icon: 'sparkles', title: 'Reduzir animações', desc: 'Desliga a ampliação do dock e as transições', ctrl: sw('reduceMotion') },
    { group: 'Aparência', cat: 'look', icon: 'winMax', title: 'Estilo das janelas', desc: 'Vale para os apps e para as janelas do BrunOS (Arquivos, Discos, Widgets, Configurações, Terminal, Loja). Flutuante: arraste pela barra, mude o tamanho pelas bordas, encaixe nas laterais e deixe várias abertas lado a lado. Folha: uma janela por vez, centralizada. No celular as duas ocupam a tela inteira',
      ctrl: `<div class="seg">${[['float', 'Flutuante'], ['sheet', 'Folha']].map(([k, l]) => `<button class="${(st.winStyle || 'float') === k ? 'on' : ''}" data-winstyle="${k}">${l}</button>`).join('')}</div>` },
    { group: 'Aparência', cat: 'look', icon: 'apps', title: 'Dock com app maximizado', desc: 'Sempre visível: a dock fica por cima do app. Esconde sozinha: some e volta quando o mouse chega na beirada de baixo (no celular, toque na beirada). App acima da dock: o app para onde a dock começa',
      ctrl: `<div class="seg">${[['visible', 'Sempre visível'], ['auto', 'Esconde sozinha'], ['above', 'App acima da dock']].map(([k, l]) => `<button class="${(st.dockWithMax || 'auto') === k ? 'on' : ''}" data-dockmax="${k}">${l}</button>`).join('')}</div>` },
    { group: 'Apps', cat: 'apps', icon: 'globe', title: 'Forma de acesso dos apps', desc: `Automático: os apps abrem do mesmo jeito que você abriu o BrunOS (agora, ${brunosForm(location) === 'domain' ? 'pelo domínio' : 'pela porta'}) e trocam para o outro se esse não estiver funcionando. Domínio = app.${esc(S.tipi.localDomain || 'server.lan')}; Porta = ${esc(serverHost())}:porta`, ctrl: `<div class="seg">${[['auto', 'Automático'], ['domain', 'Domínio'], ['port', 'Porta']].map(([k, l]) => `<button class="${st.urlMode === k ? 'on' : ''}" data-urlmode="${k}">${l}</button>`).join('')}</div>` },
    { group: 'Apps', cat: 'apps', icon: 'box', title: 'Endereço do Runtipi', desc: `Usado pelo ícone Runtipi do dock e pela Loja (tela de instalar). Vazio = ${esc(runtipiAuto())}`, ctrl: `<input class="text-input" data-input="runtipiUrl" value="${esc(st.runtipiUrl || '')}" placeholder="${esc(runtipiAuto().replace(/^https?:\/\//, ''))}" aria-label="Endereço do Runtipi">` },
    (() => { // 0.40.1: um IP escrito à mão fica velho na troca de rede; o BrunOS avisa e oferece limpar
      const old = staleServerHost(st.serverHost, S.tipi.serverIps);
      return { group: 'Apps', cat: 'apps', icon: 'network', title: 'Servidor na forma Porta', desc: `Vazio = o mesmo nome que você usou para abrir o BrunOS (agora, ${esc(portHost({ loc: location, localDomain: S.tipi.localDomain, internalIp: S.tipi.internalIp }) || '—')})${old ? ` · <b class="addr-warn">${esc(old)} não é mais o IP do servidor${S.tipi.internalIp ? ` (agora ${esc(S.tipi.internalIp)})` : ''}: deixe vazio para o BrunOS seguir sozinho</b>` : ''}`,
        ctrl: `<input class="text-input" data-input="serverHost" value="${esc(st.serverHost)}" placeholder="${esc(S.tipi.internalIp || '192.168.1.50')}" aria-label="Servidor">${old ? `<button class="pill-btn" data-act="clear-serverhost">Limpar</button>` : ''}` };
    })(),
    { group: 'Apps', cat: 'apps', icon: 'link', title: 'Integrações', desc: `Conecte seus apps ao BrunOS: widgets com os dados deles, avisos no sino, a pasta do Nextcloud no Arquivos e ações como pausar. Agora: ${(S.integrations || []).length ? `${S.integrations.length} ${S.integrations.length === 1 ? 'conectada' : 'conectadas'}` : 'nenhuma'}`, ctrl: `<button class="pill-btn" data-act="integrations">${svg('link')}Abrir Integrações</button>` },
    { group: 'Apps', cat: 'apps', icon: 'pin', title: 'Ícones e apps no dock', desc: 'Marque os ícones do sistema que ficam no dock (Configurações sempre fica) e os apps fixados, que aparecem depois do divisor na ordem em que você marca. Vale para todos os aparelhos', ctrl: dockPickerBtn() },
    { group: 'Apps', cat: 'apps', icon: 'link', title: 'Atalhos personalizados', desc: 'Sites e serviços que não estão no Runtipi (roteador, impressora, outros servidores)', ctrl: `<button class="pill-btn" data-act="add-link">${svg('plus')}Adicionar</button>` },
    { group: 'Apps', cat: 'apps', icon: 'activity', title: 'Status nos ícones', desc: 'Verde rodando, cinza parado, amarelo parcialmente rodando, vermelho fora do ar', ctrl: sw('showStatus') },
    { group: 'Apps', cat: 'apps', icon: 'bell', title: 'Avisar quando um app cair', desc: 'A cada minuto o BrunOS confere se cada app responde e avisa no sino se algum parar. Dá para desligar por app em Detalhes do app', ctrl: sw('appMonitor', 'Avisar quando um app cair') },
    { group: 'Apps', cat: 'apps', icon: 'arrowUp', title: 'Avisar atualização de apps', desc: (() => { const n = S.updates?.apps.length || 0; return `Avisa no sino quando um app tem versão nova na loja do Runtipi. ${n ? `Agora: ${n} ${n === 1 ? 'app com atualização' : 'apps com atualização'} (seta ↑ no ícone)` : 'Agora: tudo em dia'}`; })(), ctrl: sw('appUpdateNotify', 'Avisar atualização de apps') },
    { group: 'Apps', cat: 'apps', icon: 'grid', title: 'Dividir em páginas', desc: 'Com muitos apps, divide em páginas (deslize para o lado, use as setas ou os pontinhos). Desligado, a tela rola para baixo', ctrl: sw('appPages', 'Páginas na tela inicial') },
    { group: 'Apps', cat: 'apps', icon: 'external', title: 'Abrir apps em', desc: 'No BrunOS: o app abre numa janela aqui dentro, que dá para minimizar para a dock. Apps que não permitem (proteção deles) continuam abrindo em nova aba. Ctrl+clique sempre abre em nova aba',
      ctrl: `<div class="seg">${[['tab', 'Nova aba'], ['same', 'Mesma aba'], ['brunos', 'No BrunOS']].map(([k, l]) => `<button class="${st.openIn === k ? 'on' : ''}" data-openin="${k}">${l}</button>`).join('')}</div>` },
    { group: 'Apps', cat: 'apps', icon: 'eyeOff', title: 'Apps ocultos', desc: hidden.length ? esc(hidden.map((a) => a.name).join(', ')) : 'Nenhum app oculto', ctrl: hidden.length ? `<button class="pill-btn" data-act="unhide">Mostrar todos</button>` : '' },
    { group: 'Apps', cat: 'apps', icon: 'sort', title: 'Ordem dos apps', desc: 'Arraste os ícones na tela inicial para reordenar', ctrl: st.order.length ? `<button class="pill-btn" data-act="reset-order">Ordem alfabética</button>` : '' },
    { group: 'Conta', cat: 'account', icon: 'user', title: 'Nome de exibição', desc: 'Usado na saudação e na tela de login', ctrl: `<input class="text-input" data-input="displayName" value="${esc(displayName())}" aria-label="Nome de exibição">` },
    { group: 'Conta', cat: 'account', icon: 'key', title: 'Trocar senha', desc: `Usuário: ${esc(S.me?.username || '—')}. Ao trocar, as outras sessões abertas são encerradas`, ctrl: `<button class="pill-btn" data-act="password">Trocar</button>` },
    { group: 'Conta', cat: 'account', icon: 'lock', title: 'Tela de bloqueio', desc: st.lockMode === 'visual' ? 'Só visual: cobre a tela com o relógio; qualquer clique ou tecla volta (não protege nada)' : 'Com senha: até digitar a senha, nada funciona neste aparelho, nem Arquivos nem Terminal. Atalho: Ctrl+Shift+L',
      ctrl: `<div class="seg">${[['senha', 'Com senha'], ['visual', 'Só visual']].map(([k, l]) => `<button class="${(st.lockMode || 'senha') === k ? 'on' : ''}" data-lockmode="${k}">${l}</button>`).join('')}</div><button class="pill-btn" data-act="lock-now">${svg('lock')}Bloquear agora</button>` },
    { group: 'Conta', cat: 'account', icon: 'clock', title: 'Bloquear sozinho', desc: 'Depois de quanto tempo sem mexer o mouse nem digitar', ctrl: `<select class="text-input sm" data-select="lockIdleMin" aria-label="Bloquear sozinho">${[[5, '5 minutos'], [15, '15 minutos'], [30, '30 minutos'], [60, '1 hora'], [0, 'Nunca']].map(([v, l]) => `<option value="${v}" ${(st.lockIdleMin ?? 15) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` },
    { group: 'Conta', cat: 'account', icon: 'logout', title: 'Sair', desc: 'Encerra esta sessão neste navegador', ctrl: `<button class="pill-btn" data-act="logout">Sair</button>` },
    ...(pw.hot ? [pw] : []),
    { group: 'Sistema', cat: 'system', icon: 'power', title: 'Energia e desligamento seguro', desc: S.snapshot?.battery ? 'Desliga o servidor com segurança quando a bateria acabar e registra as quedas de energia' : 'Registra as quedas de energia e desliga o servidor com segurança (precisa de bateria)', ctrl: `<span class="chev">${svg('chevR')}</span>`, act: 'power' },
    { group: 'Sistema', cat: 'system', icon: 'info', title: 'Informações do dispositivo', desc: `${esc(info.os || 'Linux')} · ${esc(info.cpuModel || '')}`, ctrl: `<span class="chev">${svg('chevR')}</span>`, act: 'device' },
    { group: 'Sistema', cat: 'system', icon: 'box', title: 'Runtipi', desc: S.tipi.found ? `${S.apps.length} apps instalados · domínio local ${esc(S.tipi.localDomain || '—')}` : 'Pasta do Runtipi não encontrada (monte em /runtipi)', ctrl: `<button class="pill-btn" data-act="open-runtipi">Abrir ${svg('external')}</button>` },
    { group: 'Sistema', cat: 'system', icon: 'layers', title: 'Docker', desc: S.docker ? (S.dockerActions ? 'Conectado · reiniciar apps permitido' : 'Conectado em modo leitura (status e uso dos apps)') : 'Sem acesso ao Docker: status e uso por app ficam desligados', ctrl: `<span class="v1-note ${S.docker ? 'ok' : 'off'}">${S.docker ? 'ativo' : 'desligado'}</span>` },
    { group: 'Sistema', cat: 'system', icon: 'terminal', title: 'Terminal', desc: S.terminal === false ? 'Desligado no docker-compose (BRUNOS_TERMINAL=false)' : 'Terminal no servidor por SSH, com abas, comandos salvos e a Chave do Terminal (trancada pela sua senha do BrunOS)', ctrl: S.terminal === false ? '' : `<button class="pill-btn" data-act="terminal">${svg('terminal')}Abrir terminal</button>` },
    ...(S.terminal === false ? [] : [{ group: 'Sistema', cat: 'system', icon: 'clock', title: 'Encerrar aba do Terminal sem ninguém olhando', desc: 'Aba minimizada ou janela fechada. Se algo ainda estiver rodando nela (ex.: apt), ela espera o comando terminar', ctrl: `<select class="text-input sm" data-select="termIdleMin" aria-label="Encerrar aba sem uso">${[[3, '3 minutos'], [5, '5 minutos'], [10, '10 minutos'], [15, '15 minutos'], [20, '20 minutos'], [30, '30 minutos'], [0, 'Nunca']].map(([v, l]) => `<option value="${v}" ${(st.termIdleMin ?? 15) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` }]),
    ...(pw.hot ? [] : [pw]),
    (() => {
      const o = S.updates?.os;
      const desc = !o ? 'Conferido pelo script do servidor' : o.err ? esc(o.err)
        : `${o.total ? `${o.total} ${o.total === 1 ? 'atualização' : 'atualizações'}${o.security ? ` (${o.security} de segurança)` : ''}` : 'Tudo em dia'}${o.reboot ? ' · <b class="os-reboot">reinício necessário</b>' : ''}`;
      return { group: 'Sistema', cat: 'system', icon: 'refresh', title: 'Atualizações do Linux', desc,
        ctrl: `${o?.total ? `<button class="pill-btn" data-act="os-list">Ver lista</button>` : ''}<button class="pill-btn" data-act="updates">${svg('arrowUp')}Atualizações</button>${/script do servidor/.test(o?.err || '') ? `<button class="pill-btn" data-act="script">Mostrar comandos</button>` : ''}` };
    })(),
    { group: 'Sistema', cat: 'system', icon: 'clock', title: 'Procurar atualizações', desc: 'De quanto em quanto tempo o BrunOS confere se há versão nova dos apps e do Linux. O botão ao lado do sino confere na hora',
      ctrl: `<select class="text-input sm" data-upd-every aria-label="Procurar atualizações">${[['6h', 'A cada 6 horas'], ['12h', 'A cada 12 horas'], ['24h', 'Uma vez por dia'], ['168h', 'Uma vez por semana'], ['manual', 'Só quando eu mandar']].map(([v, l]) => `<option value="${v}" ${(S.updates?.every || '24h') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` },
    { group: 'Sistema', cat: 'system', icon: 'winMax', title: 'Limite de apps abertos', desc: 'Quantas janelas de app podem ficar abertas ao mesmo tempo (minimizadas contam). Cada app aberto usa memória do seu computador ou celular, não do servidor. Ao passar do limite, o BrunOS pergunta qual fechar',
      ctrl: `<label class="win-lim">Computador <select class="text-input sm" data-select="winLimitPc" aria-label="Limite no computador">${[2, 3, 4, 5, 6, 8, 10, 12, 16].map((v) => `<option value="${v}" ${(st.winLimitPc ?? 8) === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="win-lim">Celular <select class="text-input sm" data-select="winLimitMobile" aria-label="Limite no celular">${[1, 2, 3, 4, 5, 6, 8].map((v) => `<option value="${v}" ${(st.winLimitMobile ?? 5) === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>` },
    { group: 'Sistema', cat: 'system', icon: 'folder', title: 'Pastas do gerenciador', desc: S.roots.length ? esc(S.roots.map((r) => r.name + (r.readOnly ? ' (só leitura)' : '')).join(' · ')) : 'Nenhuma pasta montada em /files', ctrl: `<button class="pill-btn" data-act="map-disks">${svg('disks')}Mapear discos</button>` },
    { group: 'Sistema', cat: 'system', icon: 'shield', title: 'Endereços aceitos', desc: `O BrunOS só abre pelo IP, por nomes da rede de casa (.local, .lan, domínio do Runtipi) e pelo domínio do app no Runtipi. ${typeof st.allowedHosts === 'string' && st.allowedHosts.trim() ? `Também: ${esc(st.allowedHosts.trim())}` : 'Outro endereço (ex.: um domínio seu) precisa entrar aqui'}`, ctrl: `<button class="pill-btn" data-act="hosts">Editar</button>` },
    ...((S.tipi.ifaces?.length || st.serverIface) ? [(() => { // 0.40.1 (decisão 76): de onde sai o IP atual
      const ifs = S.tipi.ifaces || [], pin = st.serverIface || '', auto = ifs.find((f) => f.default) || ifs[0];
      const opts = [['', `Automática${auto ? ` (${auto.name} · ${auto.ip})` : ''}`], ...[...new Map(ifs.map((f) => [f.name, f])).values()].map((f) => [f.name, `${f.name} · ${f.ip}`])];
      if (pin && !ifs.some((f) => f.name === pin)) opts.push([pin, `${pin} (sem IP agora)`]);
      return { group: 'Sistema', cat: 'system', icon: 'network', title: 'Placa de rede do servidor', desc: `De onde o BrunOS tira o IP do servidor${S.tipi.internalIp ? ` (agora, ${esc(S.tipi.internalIp)})` : ''}. Automática: a placa que leva ao roteador, e o BrunOS segue sozinho quando o IP muda. Escolha outra só se o servidor tiver mais de uma${S.tipi.ifaceMissing ? ` · <b class="addr-warn">${esc(S.tipi.ifaceMissing)} está sem IP: usando a automática até ela voltar</b>` : ''}`,
        ctrl: `<select class="text-input sm" data-iface aria-label="Placa de rede do servidor">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === pin ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` };
    })()] : []),
    { group: 'Sistema', cat: 'system', icon: 'globe', title: 'Monitor de internet', desc: 'A cada minuto mede a latência até a Cloudflare, Google e Quad9 e avisa no sino quando a internet cai e volta. Mostre no widget Internet', ctrl: sw('netMonitor', 'Monitor de internet') },
    { group: 'Sistema', cat: 'system', icon: 'disks', title: 'Previsão de disco cheio', desc: 'Mostra em Uso ao vivo quando cada disco deve encher, pelo ritmo das últimas semanas, e avisa no sino se faltar menos de 30 dias', ctrl: sw('diskForecast', 'Previsão de disco cheio') },
    { group: 'Sistema', cat: 'system', icon: 'clock', title: 'Cópias das preferências', desc: 'O servidor guarda uma cópia por dia (últimos 14 dias) de widgets, páginas, dock e aparência. Volte para uma delas se algo se perder', ctrl: `<button class="pill-btn" data-act="backups">Ver cópias</button>` },
    { group: 'Sistema', cat: 'system', icon: 'copy', title: 'Exportar preferências', desc: 'Copia o JSON com apps, dock e aparência', ctrl: `<button class="pill-btn" data-act="copy-config">Copiar</button>` },
    { group: 'Sistema', cat: 'system', icon: 'refresh', title: 'Restaurar aparência padrão', desc: 'Volta papel de parede, cores, widgets e ordem dos apps ao padrão (não mexe na conta)', ctrl: `<button class="pill-btn danger" data-act="reset">Restaurar</button>` },
  ];
}
let settingsBody = null, cfgPage = 0; // cfgPage: a página escolhida em "Páginas da tela inicial"
function refreshSettings() { if (settingsBody?.isConnected) drawSettingsRows(settingsBody); }
function renderSettings(body) {
  settingsBody = body;
  const info = S.system?.info || {};
  body.innerHTML = `<div class="settings">
    <h2 class="sheet-title">Configurações</h2>
    <div class="settings-grid">
      <div class="s-left">
        <div class="wp-preview" style="background-image:url('${esc(wallpaperUrl(set().wallpaper, { thumb: true }))}')"><span class="avatar">${esc((displayName() || 'B')[0].toUpperCase())}</span></div>
        <div class="device-name">BrunOS <span>· ${esc(info.hostname || location.hostname)}</span></div>
        <div class="card">
          <div class="kv"><span>Sistema</span><span>${esc(info.os || '—')}</span></div>
          <div class="kv"><span>Processador</span><span title="${esc(info.cpuModel || '')}">${esc((info.cpuModel || '—').replace(/\(R\)|\(TM\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim())}</span></div>
          <div class="kv"><span>IP do servidor</span><span>${esc(S.tipi.internalIp || location.hostname)}</span></div>
          <div class="kv"><span>Tempo ativo</span><span data-bind="uptime">—</span></div>
          <div class="kv kv-news" data-act="news" role="button" tabindex="0" title="Ver as novidades"><span>BrunOS</span><span>${esc(S.system?.version || S.pub.version || '')} · Novidades</span></div>
        </div>
        <div class="btn-row wrap">
          <button class="pill-btn" data-act="logout">${svg('logout')}Sair</button>
          <button class="pill-btn" data-act="lock-now">${svg('lock')}Bloquear</button>
          <button class="pill-btn" data-act="reboot">${svg('refresh')}Reiniciar</button>
          <button class="pill-btn danger-text" data-act="shutdown">${svg('power')}Desligar</button>
          <button class="pill-btn" data-act="live">${svg('activity')}Uso ao vivo</button>
        </div>
        <div class="card meter-card"><div class="row"><span>Armazenamento</span><span><b data-bind="storageUsed"></b> <small data-bind="storageTotal"></small></span></div><div class="track"><i data-bind-w="storage"></i></div></div>
        <div class="card meter-card"><div class="row"><span>Memória</span><span><b data-bind="mem"></b> <small data-bind="memTotal"></small></span></div><div class="track"><i data-bind-w="mem"></i></div></div>
        <div class="card meter-card"><div class="row"><span>CPU</span><span><b data-bind="cpu"></b> <small data-bind="cores"></small></span></div><div class="track"><i data-bind-w="cpu"></i></div></div>
        <div class="card meter-card"><div class="row"><span>Temperatura</span><span><b data-bind="temp"></b> <small data-bind="fan"></small></span></div><div class="track"><i data-bind-w="temp"></i></div></div>
      </div>
      <div class="s-right">
        <div class="s-toolbar">
          <div class="tabs">${SETTINGS_TABS.map(([k, l]) => `<button data-tab="${k}" class="${settingsTab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
          <label class="search-field">${svg('search')}<input data-s-search placeholder="Pesquisar" value="${esc(settingsQuery)}" aria-label="Pesquisar configurações"></label>
        </div>
        <div class="s-groups"></div>
      </div>
    </div>
  </div>`;
  drawSettingsRows(body);
  bindStats(body);
  wireSettings(body);
  loadCfgPw(); // a cada vez que as Configurações abrem (depois de criar no Terminal, já aparece criada)
}
function drawSettingsRows(body) {
  const q = settingsQuery.trim().toLowerCase();
  // com texto na pesquisa, procura em todas as abas (agrupado por categoria); sem texto, só a aba escolhida
  const rows = settingsRows().filter((r) => (q ? (r.title + ' ' + r.desc + ' ' + r.group).toLowerCase().includes(q) : r.cat === settingsTab));
  $('.s-toolbar .tabs', body)?.classList.toggle('searching', !!q);
  const groups = {};
  rows.forEach((r) => (groups[r.group] ||= []).push(r));
  $('.s-groups', body).innerHTML = rows.length ? Object.entries(groups).map(([g, rs]) => `<div class="s-group-title">${g}</div><div class="s-group">${rs.map((r) => `
    <div class="s-row ${r.act ? 'clickable' : ''} ${r.hot ? 'hot' : ''}" ${r.act ? `data-act="${r.act}"` : ''}>
      <span class="s-ico">${svg(r.icon)}</span>
      <span class="s-text"><b>${r.title}</b><small>${r.desc}</small></span>
      <span class="s-ctrl">${r.ctrl}</span>
    </div>`).join('')}</div>`).join('') : '<div class="empty-note">Nenhuma configuração encontrada.</div>';
  const pv = $('.wp-preview', body); if (pv) pv.style.backgroundImage = `url('${wallpaperUrl(set().wallpaper, { thumb: true })}')`;
}
function wireSettings(body) {
  const redraw = () => drawSettingsRows(body);
  const st = set();
  body.onclick = async (e) => {
    const q = (sel) => e.target.closest(sel);
    let el;
    if ((el = q('[data-tab]'))) {
      setSettingsTab(el.dataset.tab); $$('[data-tab]', body).forEach((b) => b.classList.toggle('on', b === el));
      const s = $('[data-s-search]', body); if (s && s.value) { s.value = ''; settingsQuery = ''; } // escolher uma aba sai da pesquisa
      redraw();
    }
    else if ((el = q('[data-wpmode]'))) {
      st.wallpaperMode = el.dataset.wpmode;
      if (st.wallpaperMode === 'schedule' && !(st.wallpaperSchedule || []).length) {
        const other = `builtin:${BUILTIN_WALLPAPERS.find((x) => `builtin:${x}` !== st.wallpaper) || '2'}`;
        st.wallpaperSchedule = [{ at: '06:00', wp: st.wallpaper }, { at: '18:00', wp: other }];
      }
      wpsPick = null; save(); applySchedule(); redraw();
    }
    else if ((el = q('[data-wps-pick]'))) { const i = +el.dataset.wpsPick; wpsPick = wpsPick === i ? null : i; redraw(); }
    else if ((el = q('[data-wps-set]'))) { if (st.wallpaperSchedule[wpsPick]) st.wallpaperSchedule[wpsPick].wp = el.dataset.wpsSet; wpsPick = null; save(); applySchedule(); redraw(); }
    else if ((el = q('[data-wps-del]'))) { st.wallpaperSchedule.splice(+el.dataset.wpsDel, 1); wpsPick = null; save(); applySchedule(); redraw(); }
    else if (q('[data-wps-add]')) { (st.wallpaperSchedule ||= []).push({ at: '12:00', wp: st.wallpaper }); wpsPick = st.wallpaperSchedule.length - 1; save(); redraw(); }
    else if ((el = q('[data-wp-del]'))) {
      const name = el.dataset.wpDel;
      if (!(await confirmDialog('Apagar este papel de parede?', 'A imagem enviada será removida do servidor.', 'Apagar', { danger: true }))) return;
      try { await api.deleteWallpaper(name); S.wallpapers = S.wallpapers.filter((w) => w.name !== name); if (st.wallpaper === `upload:${name}`) { st.wallpaper = DEFAULTS.wallpaper; setWallpaper(st.wallpaper); save(); } redraw(); }
      catch (err) { toastError(err); }
    }
    else if ((el = q('[data-wp]'))) { st.wallpaper = el.dataset.wp; save(); setWallpaper(st.wallpaper); redraw(); }
    else if (q('[data-wp-add]')) $('#wp-file').click();
    else if ((el = q('[data-accent]'))) { st.accentMode = el.dataset.accent; save(); applyBrand(); redraw(); }
    else if ((el = q('[data-hue]'))) { st.manualHue = +el.dataset.hue; save(); applyBrand(); redraw(); }
    else if ((el = q('[data-toggle]'))) { const k = el.dataset.toggle; st[k] = !st[k]; save(); applyPrefs(); redraw(); }
    else if ((el = q('[data-pgcfg]'))) { cfgPage = +el.dataset.pgcfg; redraw(); }
    else if ((el = q('[data-pgpick]'))) pagePicker(el.dataset.pgpick, +el.dataset.pg, el, redraw);
    else if ((el = q('[data-act="dock-pick"]'))) dockPicker(el, () => { const b = $('[data-act="dock-pick"]', body); if (b) b.outerHTML = dockPickerBtn(); });
    else if ((el = q('[data-openin]'))) { st.openIn = el.dataset.openin; save(); renderApps(); redraw(); }
    else if ((el = q('[data-winstyle]'))) { st.winStyle = el.dataset.winstyle; save(); wins.layout(); redraw(); }
    else if (q('[data-act="news"]')) import('./novidades.js').then((m) => m.showNovidades());
    else if ((el = q('[data-scale]')) && !el.disabled) { // Escala (0.33.0): por aparelho, no navegador
      const part = el.dataset.scale, d = +el.dataset.d;
      setScale(part, d ? scalePct(part) + d * SCALE.step : 100);
      if (part === 'home') renderApps(); else { sizeDock(); wins.layout(); }
      redraw();
    }
    else if ((el = q('[data-dockmax]'))) { st.dockWithMax = el.dataset.dockmax; save(); wins.layout(); redraw(); }
    else if ((el = q('[data-urlmode]'))) { st.urlMode = el.dataset.urlmode; save(); renderApps(); redraw(); }
    else if ((el = q('[data-lockmode]'))) { st.lockMode = el.dataset.lockmode; save(); redraw(); }
    else if ((el = q('[data-act]'))) {
      const a = el.dataset.act;
      if (a === 'live') liveUsageDialog();
      else if (a === 'home-layout') homeLayoutDialog(redraw);
      else if (a === 'widgets') openWidgets();
      else if (a === 'integrations') openIntegrations();
      else if (a === 'logout') logout();
      else if (a === 'device') deviceDialog();
      else if (a === 'power') openPower();
      else if (a === 'password') passwordDialog();
      else if (a === 'add-link') linkDialog();
      else if (a === 'open-runtipi') SYS.runtipi.run();
      else if (a === 'terminal') openTerminal();
      else if (a === 'cfgpw-term') { closeSheet(); setTimeout(() => openTerminal({ typeCmd: CFG_PW_CMD }), 230); toast('Comando digitado no Terminal', 'Confira e aperte Enter. Depois, abra as Configurações de novo para ver a senha criada.'); }
      else if (a === 'cfgpw-copy') {
        try { await navigator.clipboard.writeText(CFG_PW_CMD); toast('Comando copiado', 'Cole no terminal do servidor.'); }
        catch { toast('Não deu para copiar', CFG_PW_CMD); }
      } else if (a === 'cfgpw-check') { cfgPw = null; redraw(); loadCfgPw(); }
      else if (a === 'lock-now') { closeSheet(); setTimeout(lockNow, 200); }
      else if (a === 'reboot') powerAction('reiniciar');
      else if (a === 'shutdown') powerAction('desligar');
      else if (a === 'updates') { closeSheet(); setTimeout(showUpdates, 230); }
      else if (a === 'os-list') osUpdatesDialog();
      else if (a === 'backups') backupsDialog();
      else if (a === 'clear-serverhost') { clearServerHost(); redraw(); }
      else if (a === 'hosts') {
        promptDialog('Endereços aceitos', { label: 'Outros endereços (separe com vírgula)', value: typeof st.allowedHosts === 'string' ? st.allowedHosts : '', placeholder: 'painel.meudominio.com.br', okLabel: 'Salvar', select: false,
          text: 'Proteção contra sites maliciosos que se passam pelo BrunOS (DNS rebinding). O IP do servidor e os nomes da rede de casa sempre funcionam, então um erro aqui não tranca você para fora.' })
          .then((v) => { if (v == null) return; st.allowedHosts = v.split(/[\s,]+/).filter(Boolean).join(', '); save(); redraw(); });
      }
      else if (a === 'script') import('./energy.js').then((m) => m.scriptDialog());
      else if (a === 'map-disks') import('./files.js').then((m) => m.mapDisksDialog(filesCtx, () => { renderWidgets(); redraw(); }));
      else if (a === 'unhide') { for (const k of Object.keys(st.apps)) if (st.apps[k].hidden) st.apps[k].hidden = false; save(); renderApps(); redraw(); }
      else if (a === 'reset-order') { st.order = []; save(); renderApps(); redraw(); }
      else if (a === 'copy-config') {
        try { await navigator.clipboard.writeText(JSON.stringify(st, null, 2)); toast('Preferências copiadas', 'JSON na área de transferência.'); }
        catch { toast('Não deu para copiar', 'O navegador bloqueou a área de transferência.'); }
      } else if (a === 'reset') {
        if (!(await confirmDialog('Restaurar a aparência padrão?', 'Papel de parede, cores, widgets, dock e ordem dos apps voltam ao padrão. Atalhos e personalizações de apps são mantidos.', 'Restaurar', { danger: true }))) return;
        const keep = { apps: st.apps, links: st.links, favorites: st.favorites, welcomed: true };
        S.settings = { ...structuredClone(DEFAULTS), ...keep };
        save(); applyPrefs(); renderDock(); setWallpaper(set().wallpaper); renderSettings(body);
      }
    }
  };
  body.oninput = debounce(async (e) => {
    const t = e.target;
    if (t.matches('[data-wps-at]')) {
      const e = set().wallpaperSchedule?.[+t.dataset.wpsAt];
      if (e && /^\d{2}:\d{2}$/.test(t.value)) { e.at = t.value; save(); applySchedule(); }
    } else if (t.matches('[data-range]')) {
      const k = t.dataset.range; set()[k] = +t.value; save();
      t.style.setProperty('--p', ((t.value - t.min) / (t.max - t.min)) * 100 + '%');
      t.nextElementSibling.textContent = t.value + (t.dataset.unit || '');
      applyPrefs();
    } else if (t.matches('[data-upd-every]')) { // guardado pelo servidor das atualizações (updates.json)
      try { S.updates = await api.updates.setEvery(t.value); toast('Frequência salva', t.selectedOptions[0]?.textContent || ''); } catch (err) { toastError(err); }
    } else if (t.matches('[data-iface]')) { // lido pelo servidor (Endereço automático): o IP novo aparece em instantes
      set().serverIface = t.value; save();
      toast('Placa de rede salva', t.value ? `O BrunOS passa a usar o IP da placa ${t.value}.` : 'O BrunOS volta a usar a placa que leva ao roteador.');
      setTimeout(() => loadApps().then(refreshSettings), 2500);
    } else if (t.matches('[data-select]')) {
      set()[t.dataset.select] = +t.value; save(); // termIdleMin é lido pelo servidor (settings.json)
    } else if (t.matches('[data-hue-range]')) {
      set().manualHue = +t.value; t.style.setProperty('--p', t.value / 3.59 + '%'); save(); applyBrand();
    } else if (t.matches('[data-input="runtipiUrl"]')) { set().runtipiUrl = t.value.trim(); save(); }
    else if (t.matches('[data-input="serverHost"]')) { set().serverHost = t.value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''); save(); renderApps(); }
    else if (t.matches('[data-input="displayName"]')) {
      const v = t.value.trim(); if (!v) return;
      try { await api.updateMe({ displayName: v }); S.me.displayName = v; renderGreeting(); } catch (err) { toastError(err); }
    } else if (t.matches('[data-s-search]')) { settingsQuery = t.value; redraw(); }
  }, 60);
}

/* ── Diálogos ──────────────────────────────────────────────────── */
// Cópias das preferências (0.11.1): uma por dia no servidor; restaurar recarrega a página
async function backupsDialog() {
  let list;
  try { list = await api.settingsBackups(); } catch (e) { toastError(e); return; }
  const day = (s) => new Date(s + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' });
  const d = openDialog(`<h2>${svg('clock')}Cópias das preferências</h2>
    <p class="dlg-text">Cada cópia é como as preferências estavam no começo daquele dia (antes da primeira mudança). Restaurar troca as atuais pela cópia; as atuais viram a cópia de hoje, se ainda não houver uma.</p>
    ${list.length ? `<div class="s-group">${list.map((b) => `<div class="s-row"><span class="s-ico">${svg('clock')}</span><span class="s-text"><b>${esc(day(b.date))}</b><small>${b.widgets} ${b.widgets === 1 ? 'widget' : 'widgets'}${b.pages ? ` em ${b.pages} ${b.pages === 1 ? 'página' : 'páginas'}` : ''}</small></span><span class="s-ctrl"><button class="pill-btn" data-restore="${esc(b.date)}">Restaurar</button></span></div>`).join('')}</div>`
    : '<p class="dlg-text">Ainda não há cópias: a primeira é feita na próxima vez que você mudar alguma preferência.</p>'}
    <div class="dlg-actions"><button class="pill-btn primary" data-c="ok">Fechar</button></div>`, { width: 480 });
  d.el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-c]')) { d.close(); return; }
    const b = e.target.closest('[data-restore]'); if (!b) return;
    if (!(await confirmDialog('Restaurar esta cópia?', `As preferências voltam a ser como estavam em ${day(b.dataset.restore)}. A página vai recarregar${wins.count() ? ' e os apps abertos vão ser recarregados' : ''}.`, 'Restaurar'))) return;
    try { await api.settingsRestore(b.dataset.restore); S.settingsLoaded = false; wins.allowUnload(); location.reload(); } catch (err) { toastError(err); }
  });
}
// Atualizações do Linux (0.11.0): lista de pacotes e o botão que digita o comando no Terminal
function osUpdatesDialog() {
  const o = S.updates?.os; if (!o) return;
  const d = openDialog(`<h2>${svg('refresh')}Atualizações do Linux</h2>
    <p class="dlg-text">${o.total} ${o.total === 1 ? 'pacote' : 'pacotes'} para atualizar${o.security ? `, ${o.security} de segurança` : ''}.${o.phased ? ` Mais ${o.phased} ${o.phased === 1 ? 'aparece' : 'aparecem'} na lista, mas ${o.phased === 1 ? 'está segurado' : 'estão segurados'} pela liberação gradual do Ubuntu (ele libera aos poucos; entram sozinhos numa próxima atualização).` : ''}${o.reboot ? ' <b>O servidor precisa reiniciar</b> para valer uma atualização já instalada.' : ''}</p>
    <pre class="pw-cmds os-pkgs">${esc((o.packages || []).join('\n') || '—')}</pre>
    <p class="dlg-text"><small>Para instalar, use "Atualizar" no botão de atualizações (ao lado do sino): o servidor atualiza sozinho e mostra o andamento. Se preferir acompanhar tudo, o Terminal abre com o comando já digitado.</small></p>
    <div class="dlg-actions"><button class="pill-btn" data-c="no">Fechar</button>${S.terminal !== false ? `<button class="pill-btn primary" data-c="term">${svg('terminal')}Atualizar no Terminal</button>` : ''}</div>`, { width: 520 });
  d.el.addEventListener('click', (e) => {
    const c = e.target.closest('[data-c]')?.dataset.c; if (!c) return;
    d.close();
    if (c === 'term') { closeSheet(); openTerminal({ typeCmd: 'sudo apt update && sudo apt upgrade' }); }
  });
}
function deviceDialog() {
  const i = S.system?.info || {}, sn = S.snapshot;
  const rows = [['Hostname', i.hostname], ['Sistema', i.os], ['Kernel', i.kernel], ['Processador', i.cpuModel], ['Núcleos', i.cores], ['Arquitetura', i.arch],
    ['Memória', sn ? fmtBytes(sn.mem.total) : ''], ['Swap', sn?.mem.swapTotal ? `${fmtBytes(sn.mem.swapUsed)} de ${fmtBytes(sn.mem.swapTotal)}` : ''],
    ['Tempo ativo', sn ? fmtDuration(sn.uptime) : ''], ['Bateria', sn?.battery ? `${sn.battery.percent}% · ${batteryStatus(sn.battery.status)}` : ''],
    ['Ventoinha', sn?.fanRpm ? `${sn.fanRpm} RPM` : ''], ['Rede', sn?.net.ifaces?.join(', ')], ['IP do servidor', S.tipi.internalIp], ['IP do Runtipi', S.tipi.ipStale ? `${S.tipi.runtipiIp} (antigo: troque em Runtipi → Configurações)` : ''], ['Domínio local', S.tipi.localDomain]].filter(([, v]) => v);
  const sensors = (sn?.sensors || []).map((s) => `<div class="kv"><span>${esc(s.chip)} · ${esc(s.label)}</span><span>${fmt(s.value, 1)} °C</span></div>`).join('');
  openDialog(`<h2>${svg('info')}Informações do dispositivo</h2><div class="card">${rows.map(([k, v]) => `<div class="kv"><span>${k}</span><span>${esc(v)}</span></div>`).join('')}</div>
    ${sensors ? `<div class="s-group-title" style="margin-top:14px">Sensores</div><div class="card">${sensors}</div>` : ''}`, { width: 500 });
}
function passwordDialog() {
  const d = openDialog(`<h2>${svg('key')}Trocar senha</h2><form class="form-grid">
    <label>Senha atual<input class="text-input" type="password" name="current" autocomplete="current-password" required autofocus></label>
    <label>Nova senha<input class="text-input" type="password" name="next" autocomplete="new-password" minlength="8" required></label>
    <label>Repita a nova senha<input class="text-input" type="password" name="again" autocomplete="new-password" minlength="8" required></label>
    <p class="form-error"></p>
    <div class="dlg-actions"><button type="button" class="pill-btn" data-c="no">Cancelar</button><button type="submit" class="pill-btn primary">Trocar senha</button></div></form>`, { closeBtn: false, width: 420 });
  const f = $('form', d.el), err = $('.form-error', d.el);
  $('[data-c="no"]', d.el).onclick = () => d.close();
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (f.next.value !== f.again.value) { err.textContent = 'As senhas novas não são iguais.'; return; }
    try { await api.password({ current: f.current.value, next: f.next.value }); d.close(); toast('Senha trocada', 'As outras sessões foram encerradas.'); }
    catch (x) { err.textContent = x.message; }
  };
}
// Seletor de ícone (0.24.0): prévia ao vivo, Catálogo (nome ou link do dashboardicons.com), Enviar arquivo
// e Letra. Fica numa <div> (e não num <label>) para um clique no espaço vazio não marcar "Automático".
function iconPicker(current = 'auto') {
  const mode = current === 'auto' ? 'auto' : current === 'letter' ? 'letter' : current.startsWith('up:') ? 'up' : 'di';
  const slug = current.startsWith('di:') ? current.slice(3) : current.startsWith('builtin:') ? current.slice(8) : '';
  return `<div class="field"><span>Ícone</span><div class="icon-pick" data-cur="${esc(current)}">
    <span class="app-icon ip-prev"></span>
    <span class="ip-modes" role="radiogroup" aria-label="Ícone">${[['auto', 'Automático'], ['di', 'Catálogo'], ['up', 'Enviar'], ['letter', 'Letra']]
      .map(([v, l]) => `<label class="radio"><input type="radio" name="iconMode" value="${v}" ${mode === v ? 'checked' : ''}> ${l}</label>`).join('')}</span>
    <div class="ip-pane ip-di"><input class="text-input" name="slug" placeholder="nome ou link, ex.: router" value="${esc(slug)}" list="di-list" autocomplete="off" spellcheck="false" aria-label="Nome ou link do ícone">
      <datalist id="di-list">${BUILTIN_ICONS.map((i) => `<option value="${i}">`).join('')}</datalist>
      <small class="hint">Procure em <a href="https://dashboardicons.com" target="_blank" rel="noopener">dashboardicons.com</a> e cole o nome ou o link. O ícone fica guardado no servidor e aparece mesmo sem internet.</small></div>
    <div class="ip-pane ip-up"><button type="button" class="pill-btn" data-ip="file">${svg('upload')}Escolher arquivo</button><input type="file" name="iconFile" accept="${ICON_ACCEPT}" hidden>
      <small class="hint">SVG, PNG, ICO ou JPG, até 1 MB. Fica guardado no servidor.</small></div>
    <small class="ip-status" aria-live="polite"></small>
  </div></div>`;
}
// Liga o seletor. app() = o app como está no diálogo (nome atual), tile() = o fundo escolhido.
// read() devolve a escolha ('auto', 'letter', 'di:x', 'builtin:x', 'up:x') ou null, com o erro na tela.
function bindIconPicker(form, { app, tile }) {
  const root = $('.icon-pick', form), status = $('.ip-status', root);
  let prev = $('.ip-prev', root), uploaded = root.dataset.cur.startsWith('up:') ? root.dataset.cur : '', uploading = false, seq = 0;
  const say = (msg, kind = '') => { status.textContent = msg; status.className = `ip-status${kind ? ` ${kind}` : ''}`; };
  const choice = () => {
    const m = form.iconMode.value;
    if (m === 'auto' || m === 'letter') return { pref: m };
    if (m === 'up') return uploaded ? { pref: uploaded } : { error: uploading ? 'Espere o envio terminar.' : 'Escolha um arquivo de ícone.' };
    const r = parseIconInput(form.slug.value);
    return r.error ? r : { pref: BUILTIN_ICONS.includes(r.slug) ? `builtin:${r.slug}` : `di:${r.slug}`, slug: r.slug };
  };
  const paint = () => {
    const c = choice(), m = form.iconMode.value, pref = c.pref || 'letter';
    const el = html(appIconHTML({ ...app(), icon: pref, tile: undefined, o: { icon: pref, tile: tile() || undefined } }, 'app-icon ip-prev'));
    prev.replaceWith(el); prev = el;
    const my = ++seq;
    if (m !== 'di') { if (m !== 'up' || !uploading) say(''); return; }
    if (c.error) { if (form.slug.value.trim()) say(c.error, 'err'); else say(''); return; }
    const img = $('img', el);
    if (!img || c.pref.startsWith('builtin:')) { say('Ícone encontrado.', 'ok'); return; }
    say('Procurando o ícone…');
    img.loading = 'eager';
    img.addEventListener('load', () => { if (my === seq) say('Ícone encontrado.', 'ok'); });
    // o tratador geral tenta o CDN primeiro; só quando a imagem some de vez (vira a inicial) é que falhou
    img.addEventListener('error', () => { if (my === seq && !img.isConnected) say('Não achei esse ícone no dashboardicons.com. Confira o nome.', 'err'); });
  };
  let timer;
  form.slug.addEventListener('input', () => { form.iconMode.value = 'di'; clearTimeout(timer); timer = setTimeout(paint, 350); });
  root.addEventListener('change', (e) => { if (e.target.name === 'iconMode') paint(); });
  form.name?.addEventListener('input', debounce(paint, 250));
  $('[data-ip="file"]', root).onclick = () => form.iconFile.click();
  form.iconFile.onchange = async () => {
    const file = form.iconFile.files[0]; if (!file) return;
    form.iconFile.value = '';
    if (file.size > ICON_MAX) { say('Arquivo grande demais (máximo 1 MB).', 'err'); return; }
    uploading = true; say(`Enviando ${file.name}…`);
    try { uploaded = `up:${(await api.uploadIcon(file)).name}`; uploading = false; paint(); say(`${file.name} enviado.`, 'ok'); }
    catch (err) { uploading = false; say(err.message, 'err'); }
  };
  paint();
  return {
    paint,
    read() { const c = choice(); if (c.error) { say(c.error, 'err'); return null; } return c.pref; },
  };
}
const TILES = ['', '#ffffff', '#f2f2f7', '#1d1d22', '#0f172a', 'brand'];
const tileOpts = (cur) => `<span class="tile-opts">${TILES.map((t) => `<button type="button" class="tile-opt ${(cur || '') === t ? 'on' : ''}" data-tile="${t}" style="background:${t === 'brand' ? 'var(--brand)' : t || 'conic-gradient(#fff 0 25%,#2a2a30 0 50%,#fff 0 75%,#2a2a30 0)'}" title="${t ? t : 'Automático'}"></button>`).join('')}</span>`;
function editAppDialog(a) {
  const o = set().apps[a.id] || {};
  const isLink = a.kind === 'link';
  const d = openDialog(`<h2>${appIconHTML(a, 'mini')} Personalizar ${esc(a.name)}</h2><form class="form-grid">
    <label>Nome<input class="text-input" name="name" value="${esc(a.name)}" autofocus></label>
    ${isLink ? `<label>Endereço<input class="text-input" name="url" value="${esc(a.url || '')}" placeholder="https://…" required></label>` : `
    <label>Forma de acesso<span class="seg" data-seg="urlMode">${[['', 'Padrão'], ['domain', 'Domínio'], ['port', 'Porta']].map(([k, l]) => `<button type="button" class="${(o.urlMode || '') === k ? 'on' : ''}" data-v="${k}">${k ? formDot(a, k) : ''}${l}</button>`).join('')}</span></label>
    <label>Endereço personalizado (opcional)<input class="text-input" name="url" value="${esc(o.url || '')}" placeholder="${esc(appUrl({ ...a, o: { ...o, url: '' } }) || 'https://app.server.lan')}"></label>
    <small class="hint">${accessHint(a)}</small>`}
    ${iconPicker(o.icon || a.icon || 'auto')}
    <label>Fundo do ícone${tileOpts(o.tile || a.tile)}</label>
    <div class="dlg-actions">${!isLink && Object.keys(o).length ? '<button type="button" class="pill-btn" data-c="reset" style="margin-right:auto">Restaurar</button>' : ''}<button type="button" class="pill-btn" data-c="no">Cancelar</button><button type="submit" class="pill-btn primary">Salvar</button></div></form>`, { closeBtn: false, width: 480 });
  const f = $('form', d.el);
  let tile = o.tile || a.tile || '', urlMode = o.urlMode || '';
  d.el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tile]');
    if (t) { tile = t.dataset.tile; $$('[data-tile]', d.el).forEach((x) => x.classList.toggle('on', x === t)); ip.paint(); }
    const sg = e.target.closest('[data-seg="urlMode"] [data-v]');
    if (sg) { urlMode = sg.dataset.v; $$('[data-seg="urlMode"] [data-v]', d.el).forEach((x) => x.classList.toggle('on', x === sg)); }
    const c = e.target.closest('[data-c]');
    if (c?.dataset.c === 'no') d.close();
    if (c?.dataset.c === 'reset') { delete set().apps[a.id]; save(); renderApps(); renderDock(); d.close(); }
  });
  const ip = bindIconPicker(f, { app: () => ({ ...a, name: f.name.value.trim() || a.name }), tile: () => tile });
  f.onsubmit = (e) => {
    e.preventDefault();
    const icon = ip.read(); if (icon == null) return;
    const st = set(), name = f.name.value.trim() || a.name;
    if (isLink) {
      const l = st.links.find((x) => `link:${x.id}` === a.id);
      if (l) Object.assign(l, { name, url: normalizeUrl(f.url.value), icon, tile });
    } else {
      const next = { ...(st.apps[a.id] || {}) };
      next.name = name !== (S.apps.find((x) => x.urn === a.id)?.name) ? name : undefined;
      next.url = f.url.value.trim() ? normalizeUrl(f.url.value) : undefined;
      next.urlMode = urlMode || undefined;
      next.icon = icon !== 'auto' ? icon : undefined;
      next.tile = tile || undefined;
      Object.keys(next).forEach((k) => next[k] === undefined && delete next[k]);
      st.apps[a.id] = next;
    }
    save(); renderApps(); renderDock(); d.close();
  };
}
// endereço de atalho: sem esquema vira http://; javascript:, data:... viram "" (ver safeUrl)
const normalizeUrl = (u) => { u = u.trim(); return safeUrl(/^[a-z]+:\/\//i.test(u) ? u : `http://${u}`); };
function linkDialog() {
  const d = openDialog(`<h2>${svg('link')}Novo atalho</h2><form class="form-grid">
    <label>Nome<input class="text-input" name="name" placeholder="Roteador" required autofocus></label>
    <label>Endereço<input class="text-input" name="url" placeholder="http://192.168.1.1" required></label>
    ${iconPicker('auto')}
    <label>Fundo do ícone${tileOpts('')}</label>
    <div class="dlg-actions"><button type="button" class="pill-btn" data-c="no">Cancelar</button><button type="submit" class="pill-btn primary">Adicionar</button></div></form>`, { closeBtn: false, width: 460 });
  const f = $('form', d.el);
  let tile = '';
  d.el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tile]');
    if (t) { tile = t.dataset.tile; $$('[data-tile]', d.el).forEach((x) => x.classList.toggle('on', x === t)); ip.paint(); }
    if (e.target.closest('[data-c="no"]')) d.close();
  });
  const ip = bindIconPicker(f, { app: () => ({ kind: 'link', name: f.name.value.trim() || '?' }), tile: () => tile });
  f.onsubmit = (e) => {
    e.preventDefault();
    let icon = ip.read(); if (icon == null) return;
    const id = Math.random().toString(36).slice(2, 10);
    if (icon === 'auto') icon = 'letter';
    set().links.push({ id, name: f.name.value.trim(), url: normalizeUrl(f.url.value), icon, tile });
    save(); renderApps(); refreshSettings(); d.close();
    toast('Atalho adicionado', f.name.value.trim());
  };
}

/* Uso ao vivo — cartões, gráfico, discos e consumo por app */
// GPU (0.36.0): a primeira placa do servidor; a linha de detalhes do gráfico
const gpu0 = () => S.snapshot?.gpus?.[0] || null;
function gpuLine(g) {
  return [g.name, g.freq != null ? `${fmt(g.freq, 0)}${g.freqMax ? ` de ${fmt(g.freqMax, 0)}` : ''} MHz` : '', g.temp != null ? `${fmt(g.temp, 0)} °C` : '',
    g.power != null ? `${fmt(g.power, 1)} W` : '', g.vramTotal ? `memória ${fmtBytes(g.vramUsed || 0)} de ${fmtBytes(g.vramTotal)}` : '',
    g.busyEst ? 'uso estimado pelo tempo em repouso' : ''].filter(Boolean).join(' · ');
}
let liveOpen = false;
function liveUsageDialog() {
  if (liveOpen) return;
  liveOpen = true;
  let metric = 'cpu', usageTimer, period = 'live', longPts = [], longStep = 60, longTimer, listMode = 'apps', procFilter = '';
  const d = openDialog(`<h2>Uso ao vivo</h2>
    <div class="stat-cards">
      <button class="stat-card on" data-m="cpu"><div class="k">CPU</div><div class="v" data-bind="cpu"></div><div class="s" data-bind="cores"></div><div class="track"><i data-bind-w="cpu"></i></div></button>
      <button class="stat-card" data-m="mem"><div class="k">Memória</div><div class="v" data-bind="mem"></div><div class="s" data-bind="memFree"></div><div class="track"><i data-bind-w="mem"></i></div></button>
      <button class="stat-card" data-m="temp"><div class="k">Temperatura</div><div class="v" data-bind="temp"></div><div class="s" data-bind="fan"></div><div class="track"><i data-bind-w="temp"></i></div></button>
      <button class="stat-card" data-m="net"><div class="k">Rede</div><div class="v v-sm" data-bind="rx"></div><div class="s">↑ <span data-bind="tx"></span></div><div class="track"><i data-bind-w="net"></i></div></button>
      <button class="stat-card" data-m="gpu" hidden><div class="k">GPU</div><div class="v" data-gpu="v"></div><div class="s" data-gpu="s"></div><div class="track"><i data-gpu="w"></i></div></button>
    </div>
    <div class="spark-box"><div class="lbl"><span data-spark-title></span><span data-spark-extra></span><span class="f-spacer"></span>
      ${periodSeg('live', true)}</div><div class="live-chart"></div></div>
    <div class="live-sec-row"><span class="live-sec">Discos <small>clique num disco para ver os detalhes</small></span><span class="f-spacer"></span>
      <button class="pill-btn" data-disk="open">${svg('disks')}Abrir Discos</button></div><div class="disk-list"></div>
    <div class="live-sec-row"><span class="live-sec">${'<span data-list-title>Apps</span>'} <small data-list-sub>${S.docker ? 'CPU e memória por app (Docker)' : 'conecte o Docker para ver o consumo por app'}</small></span><span class="f-spacer"></span>
      <input class="text-input sm proc-filter" placeholder="Filtrar" hidden aria-label="Filtrar processos">
      <div class="seg seg-sm"><button class="on" data-list="apps">Apps</button><button data-list="procs">Processos</button></div></div>
    <div class="proc-list"><div class="empty-note">Carregando…</div></div>`, { width: 680, onClose: () => { liveOpen = false; off(); clearTimeout(usageTimer); clearTimeout(longTimer); } });
  const titles = { cpu: 'CPU', mem: 'Memória', temp: 'Temperatura', net: 'Rede (download e upload)', gpu: 'GPU (uso)' };
  let gpuLong = [];
  const loadLong = async () => {
    clearTimeout(longTimer);
    if (period === 'live' || !liveOpen) return;
    try {
      if (metric === 'gpu') { // 0.36.0: a GPU vem dos Históricos por nome (gpu.<placa>.busy)
        const g = gpu0(), name = `gpu.${g?.id}.busy`, r = await api.history([name], period);
        gpuLong = (r.series?.[name] || []).map(([t, v, mx]) => ({ t, busy: v, busyMax: mx })); longStep = r.step || 60;
      } else { const r = await api.statsHistory(period); longPts = r.points || []; longStep = r.step || 60; }
    } catch { longPts = []; gpuLong = []; }
    drawChart();
    longTimer = setTimeout(loadLong, 60000);
  };
  // gráfico (0.14.0): peça única com eixo, valor ao passar o mouse e Ponta viva no "5 min"
  const chart = mountChart($('.live-chart', d.el), [], { h: 120 });
  const fmts = { cpu: (v) => `${fmt(v, v > 0 && v < 10 ? 1 : 0)}%`, mem: (v) => `${fmt(v, 0)}%`, temp: (v) => `${fmt(v, 0)} °C`, net: (v) => fmtRate(v), gpu: (v) => `${fmt(v, v > 0 && v < 10 ? 1 : 0)}%` };
  const drawChart = () => {
    const live = period === 'live';
    if (metric === 'gpu') { // 0.36.0
      const h = live ? S.gpuHist : gpuLong, g = gpu0();
      chart.update([{ pts: h.map((p) => ({ t: p.t, v: p.busy ?? null, max: live ? undefined : p.busyMax })), cls: 'c0' }],
        { fmt: fmts.gpu, live, step: live ? 0 : (longStep || 60), min: 0, max: 100, empty: live ? 'aguardando dados' : 'ainda sem histórico da GPU' });
      $('[data-spark-title]', d.el).textContent = `Uso da GPU${g?.busyEst ? ' (estimado)' : ''} · ${PERIOD_LONG[period]}`;
      $('[data-spark-extra]', d.el).textContent = g ? gpuLine(g) : '';
      return;
    }
    let h = live ? S.history : longPts;
    if (metric === 'temp') h = h.filter((p) => p.temp);
    const pt = (k) => h.map((p) => ({ t: p.t, v: p[k] ?? null, max: live ? undefined : p[`${k}Max`] }));
    const series = metric === 'net' ? [{ name: 'Download', pts: pt('rx'), cls: 'c0' }, { name: 'Upload', pts: pt('tx'), cls: 'c1', area: false }] : [{ pts: pt(metric), cls: 'c0' }];
    chart.update(series, { fmt: fmts[metric], live, step: live ? 0 : (longStep || 60), min: metric === 'cpu' || metric === 'mem' ? 0 : undefined, max: metric === 'cpu' || metric === 'mem' ? 100 : undefined,
      empty: live ? 'aguardando dados' : 'ainda sem histórico (o BrunOS guarda a média de cada minuto)' });
    const vals = h.map((p) => (metric === 'net' ? p.rx : p[metric])).filter((v) => v != null);
    $('[data-spark-title]', d.el).textContent = `${titles[metric]} · ${PERIOD_LONG[period]}`;
    if (!live && vals.length) {
      const peak = Math.max(...h.map((p) => (metric === 'net' ? p.rxMax ?? p.rx : p[`${metric}Max`] ?? p[metric]) ?? 0));
      const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
      $('[data-spark-extra]', d.el).textContent = `pico ${fmts[metric](peak)} · média ${fmts[metric](avg)}${metric === 'net' ? ' (download)' : ''}`;
    } else $('[data-spark-extra]', d.el).textContent = live ? (metric === 'cpu' ? `carga ${statValues().vals.load}` : metric === 'temp' && S.snapshot?.battery ? `bateria ${statValues().vals.battery}` : '') : '';
  };
  let forecast = [], lastDisks = '', smart = null;
  const drawDisks = () => {
    const rows = diskRowsHTML(S.snapshot?.disks || [], forecast, smart);
    if (rows !== lastDisks) { $('.disk-list', d.el).innerHTML = rows; lastDisks = rows; } // não refaz à toa (o botão perderia o clique)
  };
  if (set().diskForecast) api.disks.forecast().then((r) => { forecast = r.disks || []; if (liveOpen) drawDisks(); }).catch(() => { /* sem previsão: só não mostra */ });
  // resumo (0.15.0): o selo do SMART aparece aqui; os detalhes, testes e "Ler agora" ficam na janela Discos
  api.smart.get().then((r) => { smart = r; lastDisks = ''; if (liveOpen) drawDisks(); }).catch(() => { /* sem SMART: só não mostra */ });
  const drawProcs = async () => {
    const r = await api.processes();
    if (!liveOpen || listMode !== 'procs') return;
    const s = r.summary;
    $('[data-list-sub]', d.el).textContent = `${s.total} processos · ${s.threads} threads · ${s.running} rodando agora`;
    const q = procFilter.trim().toLowerCase();
    const list = (q ? r.procs.filter((p) => `${p.name} ${p.cmd} ${p.user} ${p.app || ''}`.toLowerCase().includes(q)) : r.procs).slice(0, 80);
    const max = Math.max(5, ...list.map((p) => p.cpu));
    $('.proc-list', d.el).innerHTML = list.length ? list.map((p) => `<div class="proc pr-row" title="${esc(p.cmd || p.name)}\nPID ${p.pid} · ${esc(p.user)} · ${p.threads} thread(s)">
        <span class="pr-name"><b>${esc(p.name)}</b><small>${esc(p.cmd || '')}</small></span>
        ${p.masked ? `<button class="icon-btn pr-full" data-pr-full="${p.pid}" title="Ver o comando completo (pede a senha do BrunOS)" aria-label="Ver o comando completo">${svg('eye')}</button>` : ''}
        ${p.app ? `<span class="pr-app">${esc(p.app)}</span>` : ''}<span class="pr-user">${esc(p.user)}</span>
        <span class="track"><i style="width:${clamp((p.cpu / max) * 100, 0, 100)}%"></i></span><span class="pct">${fmt(p.cpu, 1)}%</span><span class="mem">${fmtBytes(p.mem)}</span></div>`).join('')
      : `<div class="empty-note">${q ? 'Nenhum processo com esse nome' : 'Nenhum processo'}</div>`;
  };
  const drawUsage = async () => {
    try {
      if (listMode === 'procs') { await drawProcs(); if (liveOpen) usageTimer = setTimeout(drawUsage, 3000); return; }
      const list = await api.usage();
      if (listMode !== 'apps') return;
      if (!liveOpen) return;
      const max = Math.max(5, ...list.map((u) => u.cpu));
      $('.proc-list', d.el).innerHTML = list.length ? list.map((u) => {
        const a = u.urn ? appById(u.urn) : null;
        const icon = a ? appIconHTML(a, 'mini') : `<span class="mini" style="--tile:#fff"><img src="assets/icons/tipi.webp" alt=""></span>`;
        return `<div class="proc ${a ? 'clickable' : ''}" ${a ? `data-proc-app="${esc(a.id)}" title="Detalhes, logs e uso de ${esc(a.name)}"` : ''}>${icon}<span class="nm">${esc(a?.name || u.name)}${a?.kind === 'runtipi' ? accessDots(a) : ''}</span><span class="track"><i style="width:${clamp((u.cpu / max) * 100, 0, 100)}%"></i></span><span class="pct">${fmt(u.cpu, 2)}%</span><span class="mem">${fmtBytes(u.memory)}</span></div>`;
      }).join('') : `<div class="empty-note">${S.docker ? 'Nenhum container rodando' : 'Docker não conectado'}</div>`;
    } catch { /* tenta de novo no próximo ciclo */ }
    if (liveOpen) usageTimer = setTimeout(drawUsage, 3000);
  };
  const draw = () => {
    bindStats(d.el);
    const sn = S.snapshot;
    // 0.36.0: cartão da GPU (só quando o servidor tem placa de vídeo)
    const g = gpu0(), gc = $('[data-m="gpu"]', d.el);
    gc.hidden = !g; $('.stat-cards', d.el).classList.toggle('has-gpu', !!g);
    if (g) {
      $('[data-gpu="v"]', gc).textContent = g.busy != null ? `${fmt(g.busy, g.busy < 10 ? 1 : 0)}%` : '—';
      $('[data-gpu="s"]', gc).textContent = [g.freq != null ? `${fmt(g.freq, 0)} MHz` : '', g.temp != null ? `${fmt(g.temp, 0)} °C` : '', g.power != null ? `${fmt(g.power, 1)} W` : ''].filter(Boolean).join(' · ') || g.name;
      $('[data-gpu="w"]', gc).style.width = `${clamp(g.busy ?? 0, 0, 100)}%`;
    }
    if (sn) { const peak = Math.max(1e6, ...S.history.map((p) => p.rx)); const el = $('[data-bind-w="net"]', d.el); if (el) el.style.width = clamp((sn.net.rx / peak) * 100, 0, 100) + '%'; }
    drawChart(); drawDisks();
  };
  d.el.addEventListener('click', (e) => {
    if (e.target.closest('[data-disk="open"]')) { d.close(); openDisks(); return; }
    const row = e.target.closest('[data-open-dev]');
    if (row) { d.close(); openDisks({ dev: row.dataset.openDev, tab: e.target.closest('.smart-badge') ? 'health' : undefined }); return; }
    const pa = e.target.closest('[data-proc-app]'); if (pa) { openAppDetails(appById(pa.dataset.procApp)); return; }
    const pf = e.target.closest('[data-pr-full]');
    if (pf) { // V13 (0.29.0): a lista esconde os segredos; o comando inteiro pede a senha do BrunOS
      api.processCmd(pf.dataset.prFull).then((r) => openDialog(`<h2>Comando completo</h2>
        <p class="dlg-text">Processo ${esc(String(r.pid))}. Pode conter senhas ou chaves: não compartilhe prints desta tela.</p>
        <pre class="pw-cmds" tabindex="0">${esc(r.cmd)}</pre><div class="dlg-actions"><button class="pill-btn primary" data-c="ok" autofocus>Fechar</button></div>`, { width: 560 }))
        .then((dl) => dl && $('[data-c="ok"]', dl.el).addEventListener('click', () => dl.close()))
        .catch((err) => toastError(err, 'Não deu para ler o comando'));
      return;
    }
    const pe = e.target.closest('[data-period]');
    if (pe) { period = pe.dataset.period; $$('[data-period]', d.el).forEach((x) => x.classList.toggle('on', x === pe)); if (period === 'live') { clearTimeout(longTimer); drawChart(); } else loadLong(); return; }
    const lm = e.target.closest('[data-list]');
    if (lm) {
      listMode = lm.dataset.list; $$('[data-list]', d.el).forEach((x) => x.classList.toggle('on', x === lm));
      $('[data-list-title]', d.el).textContent = listMode === 'apps' ? 'Apps' : 'Processos';
      $('[data-list-sub]', d.el).textContent = listMode === 'apps' ? (S.docker ? 'CPU e memória por app (Docker)' : 'conecte o Docker para ver o consumo por app') : 'lendo…';
      $('.proc-filter', d.el).hidden = listMode !== 'procs';
      $('.proc-list', d.el).innerHTML = '<div class="empty-note">Carregando…</div>';
      clearTimeout(usageTimer); drawUsage(); return;
    }
    const c = e.target.closest('[data-m]'); if (!c) return;
    const was = metric;
    metric = c.dataset.m; $$('[data-m]', d.el).forEach((x) => x.classList.toggle('on', x === c));
    if (period !== 'live' && (metric === 'gpu') !== (was === 'gpu')) loadLong(); else drawChart(); // a GPU tem histórico próprio
  });
  $('.proc-filter', d.el).addEventListener('input', debounce((e) => { procFilter = e.target.value; clearTimeout(usageTimer); drawUsage(); }, 250));
  const off = on('stats', draw);
  draw(); drawUsage();
}

/* Paleta de comandos (Ctrl+K) */
function commandPalette() {
  if ($('.cmdk')) return;
  const actions = [
    { icon: 'folder', label: 'Abrir Arquivos', run: () => openSheet('files', $('[data-sys="files"]')) },
    { icon: 'disks', label: 'Abrir Discos (saúde, partições, desempenho)', run: () => openDisks() },
    { icon: 'bag', label: 'Abrir Loja (instalar e gerenciar apps)', run: () => openStore() },
    { icon: 'sliders', label: 'Abrir Configurações', run: () => openSheet('settings', $('[data-sys="settings"]')) },
    { icon: 'grid', label: 'Abrir Widgets (criar e editar)', run: () => openWidgets() },
    { icon: 'plus', label: 'Adicionar widget…', run: () => openWidgets({ add: page }) },
    { icon: 'link', label: 'Abrir Integrações (conectar apps)', run: () => openIntegrations() },
    { icon: 'sort', label: 'Organizar widgets', run: () => setWidgetEditing(true) },
    { icon: 'activity', label: 'Uso ao vivo', run: () => liveUsageDialog() },
    { icon: 'info', label: 'Informações do dispositivo', run: () => deviceDialog() },
    { icon: 'bell', label: 'Notificações', run: () => toggleNotifications() },
    { icon: 'power', label: 'Energia e desligamento seguro', run: () => openPower() },
    { icon: 'battery', label: 'Bateria e quedas de energia', run: () => openBattery() },
    { icon: 'globe', label: 'Internet: latência e quedas', run: () => internetDialog() },
    { icon: 'cpu', label: 'Processos do servidor', run: () => { liveUsageDialog(); setTimeout(() => $('[data-list="procs"]')?.click(), 50); } },
    { icon: 'link', label: 'Novo atalho…', run: () => linkDialog() },
    { icon: 'image', label: 'Próximo papel de parede', run: () => { const ids = BUILTIN_WALLPAPERS.map((i) => `builtin:${i}`); set().wallpaper = ids[(ids.indexOf(set().wallpaper) + 1) % ids.length]; save(); setWallpaper(set().wallpaper); } },
    { icon: 'upload', label: 'Enviar papel de parede…', run: () => $('#wp-file').click() },
    { icon: 'palette', label: 'Cor de destaque: automática', run: () => { set().accentMode = 'auto'; save(); applyBrand(); } },
    { icon: 'sparkles', label: 'Cor de destaque: vibrante', run: () => { set().accentMode = 'vibrant'; save(); applyBrand(); } },
    { icon: 'box', label: 'Abrir o Runtipi', run: () => SYS.runtipi.run() },
    { icon: 'terminal', label: 'Abrir o terminal (SSH)', hidden: S.terminal === false, run: () => openTerminal() },
    // Comandos salvos: digitam na Aba atual do Terminal (só com a janela aberta)
    ...(termMod?.paletteActions?.() || []),
    { icon: 'arrowUp', label: `Atualizações${S.updates?.apps.length ? ` (${S.updates.apps.length} ${S.updates.apps.length === 1 ? 'app' : 'apps'})` : ''}`, run: () => showUpdates() },
    { icon: 'refresh', label: 'Atualizar o Linux no Terminal', hidden: S.terminal === false, run: () => openTerminal({ typeCmd: 'sudo apt update && sudo apt upgrade' }) },
    { icon: 'bolt', label: 'Consumo e custo do servidor', run: () => openPower() },
    { icon: 'lock', label: 'Bloquear a tela', run: () => lockNow() },
    { icon: 'logout', label: 'Sair', run: () => logout() },
  ].filter((a) => !a.hidden);
  const d = openDialog(`<div class="cmdk-input">${svg('search')}<input placeholder="Pesquisar apps, ações e arquivos…" aria-label="Pesquisar"></div><div class="cmdk-list"></div>`, { cls: 'cmdk', wrapCls: 'cmdk-wrap', closeBtn: false });
  const input = $('input', d.el), list = $('.cmdk-list', d.el);
  let idx = 0, flat = [];
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const apps = allApps().filter((a) => !q || a.name.toLowerCase().includes(q));
    const acts = actions.filter((a) => !q || a.label.toLowerCase().includes(q));
    const fileAct = q && S.roots.length ? [{ icon: 'search', label: `Procurar “${input.value.trim()}” nos arquivos`, run: () => openSheet('files', $('[data-sys="files"]'), { search: input.value.trim() }) }] : [];
    flat = [...(q ? apps.map((a) => ({ app: a })) : []), ...acts.map((a) => ({ act: a })), ...fileAct.map((a) => ({ act: a }))];
    idx = clamp(idx, 0, Math.max(0, flat.length - 1));
    let i = -1;
    const item = (inner) => { i++; return `<button class="cmdk-item ${i === idx ? 'on' : ''}" data-i="${i}">${inner}</button>`; };
    list.innerHTML = `
      ${!q ? `<div class="cmdk-sec">Apps</div><div class="cmdk-top">${allApps().filter((a) => !a.o.hidden).slice(0, 8).map((a) => `<a href="${esc(appUrl(a) || '#')}" target="_blank" rel="noopener noreferrer" data-app="${esc(a.id)}">${appIconHTML(a)}<span>${esc(a.name)}</span></a>`).join('')}</div>` : ''}
      ${q && apps.length ? `<div class="cmdk-sec">Apps</div>${apps.map((a) => item(`${appIconHTML(a, 'mini')}${esc(a.name)}<kbd>Abrir ↵</kbd>`)).join('')}` : ''}
      ${acts.length ? `<div class="cmdk-sec">Ações</div>${acts.map((a) => item(`<span class="mini sys">${svg(a.icon)}</span>${esc(a.label)}`)).join('')}` : ''}
      ${fileAct.length ? `<div class="cmdk-sec">Arquivos</div>${fileAct.map((a) => item(`<span class="mini sys">${svg(a.icon)}</span>${esc(a.label)}`)).join('')}` : ''}
      ${!flat.length && q ? '<div class="empty-note">Nada encontrado.</div>' : ''}`;
    $('.cmdk-item.on', list)?.scrollIntoView({ block: 'nearest' });
  };
  const run = (k) => { const it = flat[k]; if (!it) return; d.close(); setTimeout(() => it.app ? openApp(it.app) : it.act.run(), 60); };
  input.addEventListener('input', () => { idx = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { idx = Math.min(idx + 1, flat.length - 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { idx = Math.max(idx - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { run(idx); e.preventDefault(); }
  });
  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]'); if (b) { run(+b.dataset.i); return; }
    const a = e.target.closest('[data-app]');
    if (a) { appClick(e, appById(a.dataset.app), a); d.close(); }
  });
  draw();
  setTimeout(() => input.focus(), 30);
}

/* ── Login, primeira execução e sessão ─────────────────────────── */
function renderLogin(mode) {
  const f = $('#login-form'), fields = $('.login-fields', f);
  $('#login-error').textContent = '';
  if (mode === 'setup') {
    $('#login-title').textContent = 'Vamos configurar o BrunOS';
    $('#login-sub').textContent = 'Crie o usuário que vai entrar neste painel';
    fields.innerHTML = `
      <input class="login-input" name="displayName" placeholder="Seu nome (ex.: Bruno)" autocomplete="name" maxlength="40">
      <input class="login-input" name="username" placeholder="Usuário" autocomplete="username" required pattern="[a-zA-Z0-9._\\-]{3,32}" title="3 a 32 letras, números, ponto, hífen ou sublinhado">
      <div class="pw-field"><input name="password" type="password" placeholder="Senha (mín. 8 caracteres)" autocomplete="new-password" required minlength="8"><button type="button" class="pw-eye" aria-label="Mostrar senha">${svg('eye')}</button></div>
      <div class="strength"><i></i></div>
      <div class="pw-field"><input name="confirm" type="password" placeholder="Repita a senha" autocomplete="new-password" required minlength="8"></div>`;
    $('#login-btn').textContent = 'Criar e entrar';
    $('#login-hint').textContent = 'A senha fica guardada só neste servidor, protegida por hash (PBKDF2).';
    const pw = f.password, bar = $('.strength i', f);
    pw.addEventListener('input', () => {
      const v = pw.value; let sc = 0;
      if (v.length >= 8) sc++; if (v.length >= 12) sc++; if (/[A-Z]/.test(v) && /[a-z]/.test(v)) sc++; if (/\d/.test(v)) sc++; if (/[^A-Za-z0-9]/.test(v)) sc++;
      bar.style.width = (sc / 5) * 100 + '%'; bar.dataset.level = sc < 2 ? 'low' : sc < 4 ? 'mid' : 'high';
    });
    setTimeout(() => f.displayName.focus(), 300);
  } else {
    const name = displayName();
    $('#login-title').textContent = name ? `Boas-vindas de volta, ${name.split(' ')[0]}` : 'Boas-vindas de volta';
    $('#login-sub').textContent = 'Digite seu usuário e senha do BrunOS';
    let lastUser = ''; try { lastUser = localStorage.getItem('brunos.user') || ''; } catch { /* sem storage */ }
    fields.innerHTML = `
      <input class="login-input" name="username" placeholder="Usuário" autocomplete="username" required value="${esc(lastUser)}">
      <div class="pw-field"><input name="password" type="password" placeholder="Senha" autocomplete="current-password" required><button type="button" class="pw-eye" aria-label="Mostrar senha">${svg('eye')}</button></div>`;
    $('#login-btn').textContent = 'Entrar';
    $('#login-hint').textContent = api.demo ? 'Demonstração: qualquer usuário e senha funcionam.' : '';
    setTimeout(() => (lastUser ? f.password : f.username).focus(), 300);
  }
  f.dataset.mode = mode;
}
$('#login-form').addEventListener('click', (e) => {
  const eye = e.target.closest('.pw-eye'); if (!eye) return;
  const input = eye.previousElementSibling, show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  eye.innerHTML = svg(show ? 'eyeOff' : 'eye');
});
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget, err = $('#login-error'), btn = $('#login-btn');
  err.textContent = '';
  const fail = (msg) => { err.textContent = msg; const l = $('#login'); l.classList.remove('shake'); void l.offsetWidth; l.classList.add('shake'); };
  btn.disabled = true; btn.classList.add('busy');
  try {
    if (f.dataset.mode === 'setup') {
      if (f.password.value !== f.confirm.value) { fail('As senhas não são iguais.'); return; }
      await api.setup({ displayName: f.displayName.value.trim(), username: f.username.value.trim(), password: f.password.value });
      S.pub.setupRequired = false;
    } else {
      await api.login({ username: f.username.value.trim(), password: f.password.value });
    }
    try { localStorage.setItem('brunos.user', f.username.value.trim()); } catch { /* ok */ }
    await enterDesktop(true);
  } catch (x) { fail(x.message); }
  finally { btn.disabled = false; btn.classList.remove('busy'); }
});
async function logout() {
  const n = wins.count();
  if (n && !(await confirmDialog('Sair do BrunOS?', `${n === 1 ? 'O app aberto vai ser fechado' : `Os ${n} apps abertos vão ser fechados`}.`, 'Sair'))) return;
  try { await api.logout(); } catch { /* sessão já expirada */ }
  lock();
}
// Fim da Sessão (Sair ou expirou): tela de login. As Janelas de app são fechadas (quem entrar depois não
// encontra os apps abertos); o Bloqueio (lockscreen.js) só esconde.
function lock() {
  hideLock(true);
  dialogs.slice().forEach((c) => c());
  wins.closeAll();
  closeSheet(); closeMenu(); closePanel(); paintBanner(null);
  if (wEditing) { wEditing = false; document.body.classList.remove('w-editing'); $('#w-done')?.remove(); }
  S.stopStream?.(); S.stopStream = null;
  S.desktopReady = false; S.settingsLoaded = false;
  document.body.classList.add('is-locked');
  renderLogin('login');
}
on('unauthorized', () => { if (!document.body.classList.contains('is-locked') || isScreenLocked()) { lock(); toast('Sua sessão expirou', 'Entre de novo para continuar.'); } });

// Tela de bloqueio (J1): o que ela precisa saber do resto da interface
function weatherNow() {
  const it = (S.integrations || []).find((x) => x.kind === 'weather'), v = it && S.metrics[it.id]?.values;
  if (!v?.temp) return null;
  return { temp: `${fmt(v.temp.n, 0)}°`, icon: v.cond?.i, text: v.cond?.t || '' };
}
// Janelas (0.17.0): o gerenciador pergunta pelo diálogo do BrunOS e avisa a dock quando algo muda
wins.initWindows({ settings: () => set(), confirm: (t, x, ok) => confirmDialog(t, x, ok), onChange: () => onWindowsChange() });
initLock({
  settings: () => set(),
  greeting: () => greeting(),
  extra: () => ({ weather: weatherNow(), unread: +($('#bell .bell-badge:not([hidden])')?.textContent || 0) }),
  active: () => !!S.desktopReady && !document.body.classList.contains('is-locked'),
  onLocked: (mode) => {
    closeMenu();
    // com senha o servidor para de mandar dados: fecha a conexão ao vivo até desbloquear
    if (mode === 'senha') { S.stopStream?.(); S.stopStream = null; }
  },
  onUnlocked: async (mode) => {
    if (mode !== 'senha') return;
    if (!S.desktopReady) { try { await enterDesktop(true); } catch (e) { toastError(e); } return; }
    startStream(); loadApps(); emit('unlocked');
  },
  onEnded: (msg) => { lock(); toast('Sessão encerrada', msg || 'Entre de novo com usuário e senha.'); },
});

async function loadApps() {
  try {
    const r = await api.apps();
    S.apps = r.apps; S.tipi = r.runtipi || {}; S.docker = r.docker; S.dockerActions = r.dockerActions;
    renderApps(); renderDock();
  } catch (e) { if (!/login|sessão/.test(e.message)) toastError(e, 'Não foi possível carregar os apps'); }
}
// Conexão ao vivo: estatísticas, avisos, valores das integrações e notas mudadas, tudo numa só
function startStream() {
  S.stopStream?.();
  S.stopStream = api.streamStats(
    // init chega ao conectar e a cada reconexão: relê avisos e a contagem para não perder nada
    (d) => {
      S.snapshot = d.snapshot; S.history = d.history || [];
      for (const v of d.metrics || []) S.metrics[v.id] = v;
      bindStats(); paintWidgets(); emit('stats'); refreshNotifications(); refreshPowerBanner(); refreshNotes(); refreshPowerMenu();
    },
    (d) => {
      S.snapshot = d.snapshot; S.history.push(d.point); if (S.history.length > 150) S.history.shift();
      const g = d.snapshot?.gpus?.[0]; // 0.36.0: GPU "ao vivo" (5 min) guardada aqui; os Períodos longos vêm dos Históricos
      if (g) { S.gpuHist.push({ t: d.snapshot.t, busy: g.busy, temp: g.temp, power: g.power, freq: g.freq, vram: g.vramUsed }); if (S.gpuHist.length > 150) S.gpuHist.shift(); }
      bindStats(); paintWidgets(); emit('stats');
    },
    (e) => { onNotify(e); if (e.kind.startsWith('power-shutdown')) refreshPowerBanner(); if (e.kind.startsWith('app-')) loadApps(); },
    // valores novos de uma integração (o servidor só manda quando busca)
    (m) => { if (m.removed) delete S.metrics[m.id]; else S.metrics[m.id] = m; paintWidgets(); emit('metrics'); },
    { onNote: noteChanged, onLocked: () => showLock('senha') },
  );
}
// Preferências do servidor. Uma falha passageira (rede acordando, proxy reiniciando) ganha mais
// tentativas; se continuar falhando, a entrada para com erro (NUNCA entra com o padrão).
async function fetchSettings() {
  for (let i = 0; ; i++) {
    try {
      const s = await api.settings();
      if (s && typeof s === 'object' && !Array.isArray(s)) return s;
      throw Object.assign(new Error('O servidor mandou as preferências num formato estranho.'), { status: 502 });
    } catch (e) {
      if (e.status === 401 || e.status === 423 || i >= 3) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
}
async function enterDesktop(animate) {
  S.settingsLoaded = false;
  const [me, settings, system, roots, wallpapers] = await Promise.all([
    api.me(), fetchSettings(), api.system().catch(() => null), api.files.roots().catch(() => []), api.wallpapers().catch(() => []),
  ]);
  S.me = me; S.system = system; S.roots = roots; S.wallpapers = wallpapers;
  S.settings = { ...structuredClone(DEFAULTS), ...settings };
  S.settingsLoaded = true;
  if (system) { S.tipi = system.runtipi || {}; S.docker = system.docker; S.dockerActions = system.dockerActions; S.terminal = system.terminal !== false; }
  W2(); // converte os widgets da 0.8.x, se for a primeira vez
  await loadIntegrations();
  const sched = scheduledWallpaper(); // papel de parede por horário: já entra com o da hora certa
  if (sched) set().wallpaper = sched;
  applyPrefs();
  setWallpaper(set().wallpaper, { instant: !animate });
  renderDock();
  await loadApps();
  refreshInternet(); refreshEnergy(); refreshUpdates();
  startStream();
  S.desktopReady = true;
  if (S.terminal) api.term.list().then((l) => { S.termTabs = l.length; renderDock(); }).catch(() => {}); // Abas que ficaram abertas
  // estado dos apps (bolinhas) atualizado a cada minuto, junto com o monitor do servidor
  clearInterval(S.appsTimer);
  S.appsTimer = setInterval(() => { if (!document.body.classList.contains('is-locked') && !document.hidden) { loadApps(); refreshInternet(); } }, 60000);
  document.body.classList.remove('is-locked');
  if (animate) { document.body.classList.add('just-unlocked'); setTimeout(() => document.body.classList.remove('just-unlocked'), 1600); }
  // Novidades (0.33.0): uma vez por navegador em cada versão nova (instalação nova só marca como vista)
  const ver = S.system?.version || S.pub.version;
  if (!api.demo) import('./novidades.js').then((m) => (set().welcomed ? setTimeout(() => m.checkNovidades(ver), 1500) : m.markSeen(ver))).catch(() => {});
  if (!set().welcomed) {
    set().welcomed = true; save();
    setTimeout(() => toast('Tudo pronto!', 'Clique com o botão direito nos ícones para personalizar, ou solte uma foto na tela para trocar o papel de parede.', { label: 'Configurar', run: () => openSheet('settings', $('[data-sys="settings"]')) }), 1300);
  } else if (api.demo) {
    setTimeout(() => toast('Modo demonstração', 'Sem servidor, os dados são simulados. No Runtipi tudo fica real.'), 1300);
  }
}

/* ── Preferências visuais ──────────────────────────────────────── */
function applyPrefs() {
  const st = set(), b = document.body, r = document.documentElement.style;
  b.classList.toggle('no-glass', !st.glass);
  b.classList.toggle('reduce-motion', st.reduceMotion);
  r.setProperty('--glass-blur', st.blur + 'px');
  applyBrand(); renderGreeting(); renderWidgets(); renderApps();
  wins.layout(); // Estilo das janelas e "Dock com app maximizado" mudam na hora
}

/* ── Eventos globais ───────────────────────────────────────────── */
document.addEventListener('keydown', (e) => {
  if (document.body.classList.contains('is-locked') || isScreenLocked()) return;
  // Ctrl+Shift+L bloqueia a tela (vale até dentro do terminal)
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'l') { e.preventDefault(); lockNow(); return; }
  if (e.target.closest?.('.xterm')) return; // dentro do terminal, Esc e Ctrl+K são do shell
  if (e.key === 'Escape' && e.target.closest?.('.cm-editor')) return; // no editor, Esc fecha a busca dele
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); commandPalette(); }
  else if (e.key === 'Escape') {
    if (menuOpen()) closeMenu();
    else if (notificationsOpen()) closePanel();
    else if (dialogs.length) dialogs[dialogs.length - 1]();
    else if (updatesOpen()) closeUpdates();
    else if (powerMenuOpen()) closePowerMenu();
    else if (currentSheet) closeSheet();
    else if (wEditing) setWidgetEditing(false);
  }
});
$('#search-pill').addEventListener('click', commandPalette);
$('#desktop').addEventListener('click', (e) => {
  const rm = e.target.closest('[data-wremove]'); if (rm) { deleteWidget(rm.dataset.wremove); return; }
  const add = e.target.closest('[data-wadd]'); if (add) { openWidgets({ add: +add.dataset.wadd }); return; }
  const pb = e.target.closest('[data-pbar]'); if (pb) { pagePicker(pb.dataset.pbar, +pb.dataset.wpage, pb); return; }
  const more = e.target.closest('[data-wmore]'); if (more) { const r = more.getBoundingClientRect(); widgetMenu(more.dataset.wmore, r.left, r.bottom + 4); return; }
  if (e.target.closest('[data-wresize]')) return;
  const fav = e.target.closest('[data-fav-root]');
  if (fav) { if (!wEditing) openSheet('files', $('[data-sys="files"]'), { root: fav.dataset.favRoot, path: fav.dataset.favPath }); return; }
  const tor = e.target.closest('[data-tor]'); // Formato Torrents (0.35.0): filtro, linha e Ações
  if (tor && !wEditing) { torClick(tor); return; }
  const w = e.target.closest('.widget-wrap[data-wid] > .widget');
  if (w) { if (wEditing) openWidgets({ edit: w.parentElement.dataset.wid }); else widgetClick(w.parentElement.dataset.wid); }
});
/* Arrastar widgets (0.13.0): feito pelo próprio BrunOS (pointer events, mouse e dedo iguais). O widget
   levanta e segue o ponteiro; uma sombra mostra os Quadros onde ele vai cair (vermelha quando não dá); os
   vizinhos abrem espaço com uma animação curta (dragPlan: troca de lugar ou o livre mais perto). Na beira
   da tela muda de Página. No celular, segurar o dedo entra no modo Organizar, e aí arrasta. "Desfazer". */
const reduced = () => set().reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches;
// a grade de uma Área na tela: tamanho de um Quadro + vão, já com o zoom
function areaGeom(area) {
  const r = area.getBoundingClientRect(), cols = +area.dataset.cols, rows = +area.dataset.rows;
  const s = r.width / (cols * Q.w + (cols - 1) * Q.gapX); // px da tela por px do desenho
  return { r, cols, rows, cw: (Q.w + Q.gapX) * s, ch: (Q.h + Q.label + Q.gapY) * s, compact: area.classList.contains('compact') };
}
// põe os widgets nos lugares do plano, com FLIP (escorregam de onde estavam até o lugar novo)
function previewArea(area, rects, skip) {
  const els = $$('.widget-wrap[data-wid]', area), k = areaZoom(area);
  const first = new Map(els.map((el) => [el, el.getBoundingClientRect()]));
  const by = new Map(rects.map((o) => [o.id, o]));
  for (const el of els) {
    const o = by.get(el.dataset.wid); if (!o || el.dataset.wid === skip) continue;
    el.style.gridColumn = `${o.x + 1} / span ${o.w}`; el.style.gridRow = `${o.y + 1} / span ${o.h}`;
  }
  if (reduced()) return;
  for (const el of els) {
    if (el.dataset.wid === skip) continue;
    const a = first.get(el), b = el.getBoundingClientRect(), dx = (a.left - b.left) / k, dy = (a.top - b.top) / k;
    if (Math.abs(dx) + Math.abs(dy) > 1) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}
(() => {
  const desk = $('#desktop');
  let st = null, holdTimer = 0, suppressClick = false;
  const isTouch = (e) => e.pointerType === 'touch' || e.pointerType === 'pen';
  desk.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    if (e.target.closest('[data-wresize],[data-wremove],[data-wmore],.w-add,input,textarea,select,[contenteditable="true"]')) return;
    const wrap = e.target.closest('.widget-wrap[data-wid]'); if (!wrap) return;
    const p = { id: wrap.dataset.wid, wrap, x0: e.clientX, y0: e.clientY, pid: e.pointerId };
    if (isTouch(e) && !wEditing) { // celular: segurar o dedo entra no modo Organizar
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => { holdTimer = 0; navigator.vibrate?.(15); suppressClick = true; st = null; setWidgetEditing(true); }, 500);
      st = { ...p, hold: true };
      return;
    }
    if (wrap.dataset.drag) st = p;
  });
  addEventListener('pointermove', (e) => {
    if (!st || e.pointerId !== st.pid) return;
    const dist = Math.hypot(e.clientX - st.x0, e.clientY - st.y0);
    if (st.hold) { if (dist > 10) { clearTimeout(holdTimer); st = null; } return; }
    if (!st.on) { if (dist < 6) return; start(e); if (!st) return; }
    move(e);
  });
  const finish = (e, cancel = false) => {
    clearTimeout(holdTimer);
    setTimeout(() => { suppressClick = false; }, 60);
    if (!st) return;
    const s = st; st = null;
    if (s.on) drop(s, cancel);
  };
  addEventListener('pointerup', (e) => finish(e));
  addEventListener('pointercancel', (e) => finish(e, true));
  desk.addEventListener('click', (e) => { if (suppressClick) { suppressClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && st?.on) { const s = st; st = null; drop(s, true); } });

  function start(e) {
    const { wrap } = st, area = wrap.closest('[data-area]'); if (!area) { st = null; return; }
    const r = wrap.getBoundingClientRect(), z = areaZoom(area);
    Object.assign(st, { on: true, area, page: +area.dataset.area, it: widgetById(st.id), gx: st.x0 - r.left, gy: st.y0 - r.top, orig: rectsOn(+area.dataset.area), snap: areaSnapshot() });
    // o "fantasma" que segue o ponteiro, por cima de tudo (fora da página, que pode deslizar)
    const g = wrap.cloneNode(true);
    g.classList.add('w-ghost'); g.removeAttribute('data-wid');
    Object.assign(g.style, { width: `${r.width / z}px`, height: `${r.height / z}px`, zoom: String(z), gridColumn: '', gridRow: '' });
    document.body.append(g); st.ghost = g;
    wrap.classList.add('w-origin');
    document.body.classList.add('w-dragging');
    suppressClick = true;
  }
  function move(e) {
    const z = areaZoom(st.area);
    st.ghost.style.transform = `translate(${(e.clientX - st.gx) / z}px, ${(e.clientY - st.gy) / z}px)`;
    const edge = e.clientX < 40 ? -1 : e.clientX > innerWidth - 40 ? 1 : 0; // beira da tela: muda de Página
    if (edge && !st.edgeT) st.edgeT = setTimeout(() => { if (st) st.edgeT = 0; goPage(page + edge); }, 650);
    if (!edge) { clearTimeout(st.edgeT); st.edgeT = 0; }
    st.ghost.style.display = 'none';
    const under = document.elementFromPoint(e.clientX, e.clientY);
    st.ghost.style.display = '';
    const area = under?.closest('[data-area]'), pg = under?.closest('.app-page');
    clearMarks();
    if (area) aim(area, e, under);
    else {
      $$('.w-shadow').forEach((x) => x.remove());
      st.tgt = pg ? { page: +pg.dataset.real, free: true } : null;
      pg?.classList.add('w-drop-page');
      if (st.area.isConnected) previewArea(st.area, st.orig, st.id);
    }
  }
  function aim(area, e, under) {
    const g = areaGeom(area), page = +area.dataset.area, it = st.it;
    if (g.compact) { // tela estreita: soltar em cima de outro widget troca os dois de lugar (no que está guardado)
      const over = under?.closest('.widget-wrap[data-wid]');
      const [mc, mr] = pageCfg(page).wm, list = rectsOn(page);
      const t = over && over.dataset.wid !== st.id && page === st.page ? list.find((o) => o.id === over.dataset.wid) : null;
      const plan = t ? dragPlan(list, mc, mr, st.id, t.x, t.y, Math.min(it.w, mc), Math.min(it.h, mr)) : null;
      st.tgt = { page, plan };
      if (over && plan) over.classList.add('w-swap');
      return;
    }
    const w = Math.min(it.w, g.cols), h = Math.min(it.h, g.rows);
    // o canto de cima à esquerda do fantasma decide o Quadro (o mais perto)
    const x = clamp(Math.round((e.clientX - st.gx - g.r.left) / g.cw), 0, Math.max(0, g.cols - w));
    const y = clamp(Math.round((e.clientY - st.gy - g.r.top) / g.ch), 0, Math.max(0, g.rows - h));
    let plan;
    if (page === st.page) plan = dragPlan(st.orig, g.cols, g.rows, st.id, x, y, w, h);
    else { const list = rectsOn(page); plan = fits(list, g.cols, g.rows, x, y, w, h) ? [...list, { id: st.id, x, y, w, h }] : null; }
    st.tgt = { page, plan };
    let s = $('.w-shadow', area);
    if (!s) { s = html('<div class="w-shadow"></div>'); area.append(s); }
    s.classList.toggle('bad', !plan);
    s.style.gridColumn = `${x + 1} / span ${w}`; s.style.gridRow = `${y + 1} / span ${h}`;
    if (page === st.page) previewArea(area, plan || st.orig, st.id);
    else if (st.area.isConnected) previewArea(st.area, st.orig, st.id);
  }
  function clearMarks() { $$('.w-drop-page,.w-swap').forEach((x) => x.classList.remove('w-drop-page', 'w-swap')); }
  function drop(s, cancel) {
    clearTimeout(s.edgeT);
    $$('.w-shadow').forEach((x) => x.remove()); $$('.w-drop-page,.w-swap').forEach((x) => x.classList.remove('w-drop-page', 'w-swap'));
    s.ghost?.remove(); s.wrap.classList.remove('w-origin'); document.body.classList.remove('w-dragging');
    const t = s.tgt;
    if (cancel || !t || (!t.plan && !t.free)) { renderApps(); return; } // sombra vermelha: nada muda
    if (t.plan) {
      if (t.page !== s.page) { fixLoosePlaces(); removeFromAreas(s.id); }
      applyArea(t.page, t.plan);
    } else { fixLoosePlaces(); putWidget(s.id, W2().items[s.id], t.page); }
    compactPages(); save(); renderApps();
    undoToast('Widget no lugar novo', s.snap);
  }
})();
// Alça do canto (modo Organizar): muda o Tamanho de Quadro em Quadro; os vizinhos abrem espaço como no
// arrastar; vermelho quando não cabe. Limitada ao mínimo do Formato e à Medida.
(() => {
  const desk = $('#desktop');
  let rs = null;
  desk.addEventListener('pointerdown', (e) => {
    const hdl = e.target.closest('[data-wresize]'); if (!hdl) return;
    e.preventDefault(); e.stopPropagation();
    const wrap = hdl.closest('.widget-wrap'), area = wrap.closest('[data-area]');
    if (!area || area.classList.contains('compact')) return;
    const page = +area.dataset.area, id = hdl.dataset.wresize, list = rectsOn(page), me = list.find((o) => o.id === id);
    if (!me) return;
    rs = { id, page, area, wrap, me, list, g: areaGeom(area), x0: e.clientX, y0: e.clientY, min: minSize(widgetById(id)), snap: areaSnapshot(), plan: null };
    wrap.classList.add('resizing');
    try { hdl.setPointerCapture(e.pointerId); } catch { /* ok */ }
  });
  addEventListener('pointermove', (e) => {
    if (!rs) return;
    const { g, me } = rs;
    const w = clamp(me.w + Math.round((e.clientX - rs.x0) / g.cw), rs.min[0], g.cols - me.x);
    const h = clamp(me.h + Math.round((e.clientY - rs.y0) / g.ch), rs.min[1], g.rows - me.y);
    if (rs.last === `${w}x${h}`) return;
    rs.last = `${w}x${h}`;
    rs.plan = dragPlan(rs.list, g.cols, g.rows, rs.id, me.x, me.y, w, h);
    rs.wrap.classList.toggle('bad', !rs.plan);
    rs.wrap.dataset.sizeLabel = sizeLabel(w, h);
    rs.wrap.style.gridColumn = `${me.x + 1} / span ${w}`; rs.wrap.style.gridRow = `${me.y + 1} / span ${h}`;
    previewArea(rs.area, rs.plan || rs.list, rs.id);
  });
  const end = (cancel) => {
    if (!rs) return;
    const s = rs; rs = null;
    s.wrap.classList.remove('resizing', 'bad');
    const changed = s.plan && s.last !== `${s.me.w}x${s.me.h}`;
    if (!cancel && changed) { applyArea(s.page, s.plan); save(); }
    renderApps();
    if (!cancel && changed) undoToast(`Tamanho: ${s.wrap.dataset.sizeLabel}`, s.snap);
  };
  addEventListener('pointerup', () => end(false));
  addEventListener('pointercancel', () => end(true));
})();
$('#desktop').addEventListener('contextmenu', (e) => {
  const w = e.target.closest('.widget-wrap[data-wid]');
  if (w) { e.preventDefault(); widgetMenu(w.dataset.wid, e.clientX, e.clientY); return; }
  if (e.target.closest('.app, input, a')) return;
  e.preventDefault();
  contextMenu(e.clientX, e.clientY, [
    { icon: 'image', label: 'Trocar papel de parede…', run: () => { setSettingsTab('look'); settingsQuery = ''; openSheet('settings', $('[data-sys="settings"]')); } },
    { icon: 'upload', label: 'Enviar papel de parede…', run: () => $('#wp-file').click() },
    { icon: 'plus', label: 'Adicionar widget…', run: () => openWidgets({ add: page }) },
    { icon: 'sort', label: wEditing ? 'Concluir organização dos widgets' : 'Organizar widgets', run: () => setWidgetEditing(!wEditing) },
    { icon: 'link', label: 'Novo atalho…', run: () => linkDialog() },
    { icon: 'refresh', label: 'Atualizar apps', run: () => loadApps() },
    '-',
    { icon: 'lock', label: 'Bloquear a tela', kbd: 'Ctrl+Shift+L', run: () => lockNow() },
    { icon: 'logout', label: 'Sair', run: () => logout() },
    { icon: 'refresh', label: 'Reiniciar o servidor…', run: () => powerAction('reiniciar') },
    { icon: 'power', label: 'Desligar o servidor…', run: () => powerAction('desligar') },
  ]);
});
$('#wp-file').addEventListener('change', (e) => { uploadWallpaper(e.target.files[0]); e.target.value = ''; });
let dragDepth = 0;
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
const wallpaperDropAllowed = () => !document.body.classList.contains('is-locked') && !currentSheet && !dialogs.length;
addEventListener('dragenter', (e) => { if (isFileDrag(e) && wallpaperDropAllowed()) { dragDepth++; document.body.classList.add('dragover'); } });
addEventListener('dragleave', (e) => { if (isFileDrag(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragover'); } });
addEventListener('dragover', (e) => { if (isFileDrag(e) && wallpaperDropAllowed()) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!isFileDrag(e) || !wallpaperDropAllowed()) return;
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragover');
  uploadWallpaper(e.dataTransfer.files[0]);
});
let rsz;
addEventListener('resize', () => { clearTimeout(rsz); rsz = setTimeout(() => { applyScale(); renderApps(); sizeDock(); }, 120); });
applyScale(); // Escala da Tela inicial e do Sistema (por aparelho), antes de desenhar
setInterval(() => { renderGreeting(); if (!document.body.classList.contains('is-locked')) applySchedule(); }, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !document.body.classList.contains('is-locked')) loadApps(); });

/* ── Início ────────────────────────────────────────────────────── */
(async function boot() {
  S.pub = await initApi();
  S.settings = { ...structuredClone(DEFAULTS), ...(S.pub.wallpaper ? { wallpaper: S.pub.wallpaper } : {}), ...(S.pub.accentMode ? { accentMode: S.pub.accentMode } : {}), ...(S.pub.manualHue != null ? { manualHue: S.pub.manualHue } : {}) };
  setWallpaper(set().wallpaper, { instant: true, pub: true });
  if (S.pub.setupRequired) { renderLogin('setup'); return; }
  try { await enterDesktop(false); }
  catch (e) {
    // Sessão bloqueada no servidor (recarregou a página com a tela bloqueada): pede só a senha
    // (sem montar o login por trás: ele puxaria o foco do campo da senha)
    if (e.status === 423) { showLock('senha'); return; }
    renderLogin('login');
    // logado, mas sem conseguir ler as preferências: avisa (sem isso pareceria só "sessão expirada")
    if (e.status && e.status !== 401) toastError(e, 'Não consegui carregar suas preferências');
  }
})();
