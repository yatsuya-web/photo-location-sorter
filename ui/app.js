// 現場写真仕分け — 画面
const $ = (s) => document.querySelector(s);
const mapAccent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
const COLORS = [mapAccent, '#34657c', '#397253', '#785981', '#856526', '#945365', '#356d6b', '#785940', '#515d86', '#60723c'];
const AUTO = new URLSearchParams(location.search).get('auto') === '1';

let cfg = null;
let running = false;
let editing = null; // 編集中の現場（新規は {}）
let tempPos = null; // 編集中に選んだ場所
let movingPin = false;
let geoRead = 0;
const siteLayers = {}; // id -> {marker, circle, count}
let tempLayer = null;
const runLayer = L.layerGroup();
const placeLayer = L.layerGroup();
let places = []; // ここは何ですか？の候補

// ---------- 地図 ----------
const map = L.map('map', { zoomControl: true }).setView([35.1709, 136.8815], 15); // 初期表示は名古屋駅付近
const gsiStd = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', {
  maxZoom: 18, attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">国土地理院</a>',
}).addTo(map);
const gsiPhoto = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg', {
  maxZoom: 18, attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">国土地理院</a>',
});
L.control.layers({ '地図': gsiStd, '航空写真': gsiPhoto }, null, { position: 'topleft' }).addTo(map);
runLayer.addTo(map);
placeLayer.addTo(map);

function colorOf(site) {
  const i = cfg.sites.findIndex((s) => s.id === site.id);
  return COLORS[(i < 0 ? 0 : i) % COLORS.length];
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function pinIcon(site, count, temp) {
  return L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `<div class="pinWrap${temp ? ' temp' : ''}" style="--c:${temp ? '' : colorOf(site)}">
      <div class="pin">${count ?? ''}</div>
      <div class="pinLbl pinLbl-actions">${esc(site.name || '新しい現場')}<button type="button" class="pin-options"
        data-pin-actions="${temp ? '' : esc(site.id)}" aria-label="${esc(site.name || '新しい現場')}の操作" aria-haspopup="dialog">⋯</button></div>
    </div>`,
  });
}

function drawSites() {
  Object.values(siteLayers).forEach((l) => { l.marker.remove(); l.circle.remove(); });
  for (const k in siteLayers) delete siteLayers[k];
  for (const s of cfg.sites) {
    const c = colorOf(s);
    const circle = L.circle([s.lat, s.lng], { radius: s.radius, color: c, weight: 2, fillColor: c, fillOpacity: 0.12, dashArray: '4 4' }).addTo(map);
    const marker = L.marker([s.lat, s.lng], { icon: pinIcon(s, '') }).addTo(map);
    marker.on('click', () => openForm(s));
    siteLayers[s.id] = { marker, circle, count: 0 };
  }
}
function fitSites(extra = []) {
  const pts = cfg.sites.map((s) => [s.lat, s.lng]).concat(extra);
  if (!pts.length) return;
  const feedOpen = !$('#feed').classList.contains('hidden');
  const width = map.getSize().x;
  const margin = feedOpen ? Math.min(360, width * .43) + 105 : 145;
  const opt = { paddingTopLeft: [76, 75], paddingBottomRight: [margin, 75], maxZoom: 17 };
  if (pts.length === 1) map.fitBounds(L.latLngBounds([pts[0], pts[0]]).pad(0.002), { ...opt, maxZoom: 16 });
  else map.fitBounds(L.latLngBounds(pts), opt);
}

// ---------- 現場一覧 ----------
function updateSource() {
  const source = $('#sourceLabel');
  source.textContent = cfg.sourceDir || '設定でフォルダを選択';
  source.title = source.textContent;
}
$('#sourceLink').onclick = () => {
  switchTab('settings');
  $('#tab-settings').scrollTop = 0;
  $('[data-pick="sourceDir"]').focus();
};
$('#fitMap').onclick = () => fitSites();

function renderSites() {
  updateSource();
  $('#siteCount').textContent = cfg.sites.length + '件';
  $('#fitMap').classList.toggle('hidden', !cfg.sites.length);
  const box = $('#siteList');
  if (!cfg.sites.length) {
    box.innerHTML = '<div class="empty"><img src="locations.svg" alt="" width="194" height="110"><strong>仕分け先を登録しましょう</strong>「現場を追加」を押して、地図上で<br>撮影場所と半径を指定できます。</div>';
  } else {
    box.innerHTML = cfg.sites.map((s) => `
      <button type="button" class="site" data-id="${esc(s.id)}" style="--c:${colorOf(s)}">
        <span class="dot"></span>
        <span class="details"><span class="nm">${esc(s.name)}</span>
          <span class="meta">半径 ${s.radius} m</span>
          <span class="destination">${esc(s.folder || '親フォルダ内の「' + s.name + '」')}</span>
        </span>
        <span class="cnt" id="cnt-${esc(s.id)}"></span>
      </button>`).join('');
    box.querySelectorAll('.site').forEach((el) => el.addEventListener('click', () => {
      const s = cfg.sites.find((x) => x.id === el.dataset.id);
      map.setView([s.lat, s.lng], 17);
      openForm(s);
    }));
  }
  drawSites();
}

map.getContainer().addEventListener('click', (event) => {
  const button = event.target.closest('[data-pin-actions]');
  if (!button) return;
  event.stopPropagation();
  if (running) return;
  const isDraft = !button.dataset.pinActions;
  const site = cfg.sites.find((s) => s.id === (isDraft ? editing?.id : button.dataset.pinActions));
  const point = isDraft ? tempPos : site;
  if (!point) return;
  const actions = document.createElement('div');
  actions.className = 'map-pin-actions';
  actions.setAttribute('aria-label', '現場ピンの操作');
  actions.innerHTML = '<button type="button" class="small" data-move>ピンを移動</button><button type="button" class="danger small" data-remove></button>';
  const move = actions.querySelector('[data-move]');
  const remove = actions.querySelector('[data-remove]');
  remove.textContent = site ? '現場を削除' : '仮ピンを外す';
  move.onclick = () => {
    map.closePopup();
    if (running) return;
    if (!isDraft && editing?.id !== site.id) openForm(site);
    movingPin = true;
    setTemp(tempPos);
    $('#pinMoveHint').classList.remove('hidden');
  };
  remove.onclick = () => {
    map.closePopup();
    if (site) return removeSite(site);
    if (running) return;
    geoRead++;
    movingPin = false;
    $('#fGeo').value = '';
    $('#pinMoveHint').classList.add('hidden');
    setTemp(null);
  };
  L.popup({ offset: [24, -14], closeButton: false })
    .setLatLng([point.lat, point.lng]).setContent(actions).openOn(map);
  move.focus();
}, true);

function showTempCoordinates(pos) {
  const out = $('#fGeoOut');
  out.classList.remove('err');
  out.textContent = pos ? `${pos.lat.toFixed(6)}, ${pos.lng.toFixed(6)}` : '未設定';
}

function setTemp(pos) {
  tempPos = pos;
  if (tempLayer) tempLayer.forEach((l) => l.remove());
  tempLayer = null;
  showTempCoordinates(pos);
  if (!pos) return;
  const r = Number($('#fRadius').value) || cfg.defaultRadius;
  const circle = L.circle([pos.lat, pos.lng], { radius: r, color: mapAccent, weight: 2, fillOpacity: 0.15 }).addTo(map);
  const marker = L.marker([pos.lat, pos.lng], {
    icon: pinIcon({ name: $('#fName').value }, '', true), draggable: movingPin, zIndexOffset: 1000,
  }).addTo(map);
  marker.on('drag', () => circle.setLatLng(marker.getLatLng()));
  marker.on('dragend', () => {
    geoRead++;
    $('#fGeo').value = '';
    const { lat, lng } = marker.getLatLng();
    tempPos = { lat, lng: L.Util.wrapNum(lng, [-180, 180], true) };
    showTempCoordinates(tempPos);
  });
  tempLayer = [circle, marker];
}

function openForm(site, preset) {
  if (running) return;
  map.closePopup();
  geoRead++;
  movingPin = false;
  $('#pinMoveHint').classList.add('hidden');
  switchTab('sites');
  editing = site || { fromPlace: preset?.id };
  $('#formTitle').textContent = site ? '現場を編集' : '現場を追加';
  $('#fName').value = site?.name || '';
  $('#fGeo').value = '';
  $('#fRadius').value = $('#fRadiusR').value = site?.radius || preset?.radius || cfg.defaultRadius;
  $('#fFolder').value = site?.folder || '';
  $('#btnDel').classList.toggle('hidden', !site);
  $('#siteForm').classList.remove('hidden');
  $('#overview').classList.add('hidden');
  $('#fitMap').disabled = true;
  $('#tab-sites').scrollTop = 0;
  const pos = site || preset;
  setTemp(pos ? { lat: pos.lat, lng: pos.lng } : null);
  $('#fName').focus();
}
function closeForm() {
  map.closePopup();
  geoRead++;
  editing = null;
  movingPin = false;
  $('#pinMoveHint').classList.add('hidden');
  setTemp(null);
  $('#siteForm').classList.add('hidden');
  $('#overview').classList.remove('hidden');
  $('#fitMap').disabled = false;
}

$('#btnAdd').onclick = () => openForm(null);
$('#btnCancel').onclick = closeForm;
$('#fRadiusR').oninput = () => { $('#fRadius').value = $('#fRadiusR').value; if (tempPos) setTemp(tempPos); };
$('#fRadius').oninput = () => { $('#fRadiusR').value = $('#fRadius').value; if (tempPos) setTemp(tempPos); };
$('#fName').oninput = () => { if (tempPos) setTemp(tempPos); };
$('#btnGeo').onclick = readGeo;
$('#fGeo').addEventListener('input', () => {
  geoRead++;
  setTemp(null);
});
$('#fGeo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); readGeo(); } });
$('#fGeo').addEventListener('paste', () => setTimeout(readGeo, 50));
async function readGeo() {
  const t = $('#fGeo').value.trim();
  if (!editing || !t) return false;
  const read = ++geoRead;
  $('#fGeoOut').classList.remove('err');
  $('#fGeoOut').textContent = '読み取り中…';
  const r = await api.parseGeo(t);
  if (read !== geoRead) return false;
  if (r && !r.error) {
    setTemp(r);
    map.setView([r.lat, r.lng], 17);
    return true;
  }
  setTemp(null);
  $('#fGeoOut').textContent = r?.error || '読み取れませんでした';
  $('#fGeoOut').classList.add('err');
  return false;
}
$('#btnGoogleMaps').onclick = async () => {
  if (!tempPos && $('#fGeo').value.trim()) await readGeo();
  if (!editing) return;
  try {
    await api.openGoogleMaps(tempPos);
  } catch {
    $('#fGeoOut').textContent = 'Googleマップを開けませんでした。';
    $('#fGeoOut').classList.add('err');
  }
};
map.on('click', (e) => {
  if (!editing) return;
  geoRead++;
  $('#fGeo').value = '';
  setTemp({ lat: e.latlng.lat, lng: e.latlng.lng });
});
$('#btnFolder').onclick = async () => {
  const p = await api.pickFolder($('#fFolder').value || cfg.destRoot);
  if (p) $('#fFolder').value = p;
};
$('#siteForm').onsubmit = async (e) => {
  e.preventDefault();
  if (!editing) return;
  if (!tempPos && $('#fGeo').value.trim() && !(await readGeo())) return;
  if (!tempPos) { $('#fGeoOut').textContent = '場所を決めてください（リンクを貼るか地図をクリック）'; $('#fGeoOut').classList.add('err'); return; }
  const s = {
    id: editing.id || 's' + Date.now().toString(36),
    name: $('#fName').value.trim(),
    lat: tempPos.lat, lng: tempPos.lng,
    radius: Math.max(5, Number($('#fRadius').value) || cfg.defaultRadius),
    folder: $('#fFolder').value.trim(),
  };
  const i = cfg.sites.findIndex((x) => x.id === s.id);
  if (i >= 0) cfg.sites[i] = s; else cfg.sites.push(s);
  await api.setConfig(cfg);
  const fromPlace = editing.fromPlace;
  closeForm();
  renderSites();
  await loadPlaces();
  if (fromPlace && confirm(`「${s.name}」を登録しました。\nこの場所の写真を今すぐ仕分けますか？`)) run(false);
};
async function removeSite(site) {
  if (!site?.id || running) return;
  if (!confirm(`「${site.name}」を一覧から削除しますか？\n（移動済みの写真やフォルダはそのまま残ります）`)) return;
  const updated = { ...cfg, sites: cfg.sites.filter((x) => x.id !== site.id) };
  await api.setConfig(updated);
  cfg = updated;
  if (editing?.id === site.id) closeForm();
  renderSites();
  await loadPlaces();
}
$('#btnDel').onclick = () => removeSite(editing);

// ---------- タブ ----------
function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => {
    const selected = b.dataset.tab === name;
    b.classList.toggle('on', selected);
    b.setAttribute('aria-pressed', String(selected));
  });
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + name));
  if (name === 'history') renderRuns();
  if (name === 'settings') renderSettings();
}
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));

// ---------- 設定 ----------
function renderSettings() {
  updateSource();
  $('#sSource').textContent = cfg.sourceDir || '未設定';
  $('#sDest').textContent = cfg.destRoot || '未設定（仕分け元の隣に「現場別」を作ります）';
  $('#sLog').textContent = cfg.logDir || '未設定（アプリの設定フォルダ）';
  $('#sRadius').value = cfg.defaultRadius;
  $('#sAskMin').value = cfg.askMin || 5;
  renderIgnores();
  $('#sTime').value = cfg.autoTime;
  refreshAuto();
}
document.querySelectorAll('[data-pick]').forEach((b) => (b.onclick = async () => {
  const key = b.dataset.pick;
  const p = await api.pickFolder(cfg[key]);
  if (!p) return;
  cfg[key] = p;
  await api.setConfig(cfg);
  renderSettings();
}));
document.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => cfg[b.dataset.open] && api.openPath(cfg[b.dataset.open])));
$('#sAskMin').onchange = async () => { cfg.askMin = clamp(Number($('#sAskMin').value) || 5, 2, 200); $('#sAskMin').value = cfg.askMin; await api.setConfig(cfg); };
function renderIgnores() {
  const box = $('#ignoreList');
  const list = cfg.ignores || [];
  if (!list.length) { box.innerHTML = '<span class="hint">まだありません</span>'; return; }
  box.innerHTML = list.map((z) => `<div class="ign" data-id="${z.id}">
    <span>${z.lat.toFixed(5)}, ${z.lng.toFixed(5)}（半径${z.radius}m・${z.at}に設定）</span>
    <button class="ghost small" data-act="view">地図</button>
    <button class="ghost small" data-act="del">取り消す</button></div>`).join('');
  box.querySelectorAll('.ign').forEach((el) => {
    const z = list.find((x) => x.id === el.dataset.id);
    el.querySelector('[data-act=view]').onclick = () => {
      map.setView([z.lat, z.lng], 17);
      const c = L.circle([z.lat, z.lng], { radius: z.radius, color: '#62756d', weight: 2, dashArray: '4 4', fillOpacity: 0.1 }).addTo(map);
      setTimeout(() => c.remove(), 4000);
    };
    el.querySelector('[data-act=del]').onclick = async () => {
      if (!confirm('この場所を「現場ではない」から外しますか？\n次の仕分けから、また「ここは何ですか？」と聞くようになります。')) return;
      cfg.ignores = list.filter((x) => x.id !== z.id);
      await api.setConfig(cfg);
      renderIgnores();
      loadPlaces();
    };
  });
}
$('#sRadius').onchange = async () => { cfg.defaultRadius = Math.max(5, Number($('#sRadius').value) || 100); await api.setConfig(cfg); };
async function refreshAuto() {
  const st = await api.autoStatus();
  let t;
  if (st.unsupported) t = 'この機能はWindowsでのみ使えます';
  else if (!st.registered) t = '登録されていません';
  else {
    t = `登録済み：毎日 ${st.time || cfg.autoTime} に実行します`;
    if (st.catchUp) t += '（その時刻にPCが切れていたら、次に起動したときに実行）';
    if (st.time && st.time !== $('#sTime').value) t += `\n※上の時刻（${$('#sTime').value}）にするには「登録」を押し直してください`;
    if (st.otherExe) t += `\n※別の場所のアプリが登録されています：${st.otherExe}\n　このアプリで動かすには「登録」を押し直してください`;
  }
  $('#autoState').textContent = t;
}
$('#sTime').onchange = refreshAuto;
$('#btnAutoOn').onclick = async () => {
  cfg.autoTime = $('#sTime').value || '07:00';
  await api.setConfig(cfg);
  const r = await api.autoRegister(cfg.autoTime);
  if (!r.ok) alert('登録できませんでした。\n' + r.out);
  refreshAuto();
};
$('#btnAutoOff').onclick = async () => { await api.autoUnregister(); refreshAuto(); };

// ---------- 履歴 ----------
async function renderRuns() {
  const runs = await api.listRuns();
  const box = $('#runList');
  if (!runs.length) { box.innerHTML = '<div class="empty">まだ仕分けの履歴はありません</div>'; return; }
  box.innerHTML = runs.map((r) => {
    const d = new Date(r.startedAt);
    const when = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const per = Object.entries(r.counts || {}).map(([k, v]) => `${esc(k)} ${v}枚`).join('、') || '移動なし';
    const rest = [r.far ? `遠い ${r.far}枚` : '', r.nogps ? `位置情報なし ${r.nogps}枚` : '', r.errors ? `失敗 ${r.errors}枚` : ''].filter(Boolean).join('、');
    return `<div class="run${r.undone ? ' undone' : ''}">
      <div class="when">${when}　${r.moves.length}枚を仕分け${r.undone ? '（元に戻し済み）' : ''}</div>
      <div class="sum">${per}${rest ? '<br>そのまま：' + rest : ''}</div>
      ${!r.undone && r.moves.length ? `<button class="ghost small" data-undo="${r.id}">この仕分けを元に戻す</button>` : ''}
    </div>`;
  }).join('');
  box.querySelectorAll('[data-undo]').forEach((b) => (b.onclick = async () => {
    if (!confirm('この回に移動した写真を、元のフォルダへ戻しますか？')) return;
    const res = await api.undo(Number(b.dataset.undo));
    alert(`${res.back}枚を元に戻しました。` + (res.skipped?.length ? `\n戻せなかったもの：\n${res.skipped.slice(0, 15).join('\n')}` : ''));
    renderRuns();
  }));
}
$('#btnLog').onclick = () => api.openLog();

// ---------- 仕分けとアニメーション ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function setStatus(t) { $('#status').textContent = t; $('#status').title = t; }
function setBar(p) {
  const percent = Number.isFinite(p) ? Math.round(clamp(p, 0, 1) * 100) : 0;
  $('#barFill').style.width = percent + '%';
  $('.bar').setAttribute('aria-valuenow', String(percent));
}
api.onProgress(({ done, total }) => { setStatus(`写真を読み取り中… ${done} / ${total}`); setBar(done / total * 0.3); });

function bump(siteId) {
  const l = siteLayers[siteId];
  if (!l) return;
  l.count++;
  const s = cfg.sites.find((x) => x.id === siteId);
  l.marker.setIcon(pinIcon(s, l.count));
  const el = l.marker.getElement()?.querySelector('.pin');
  if (el) { el.classList.add('bump'); setTimeout(() => el.classList.remove('bump'), 160); }
  const c = document.getElementById('cnt-' + siteId);
  if (c) c.innerHTML = `<b>${l.count}</b>枚`;
}

// 撮影地点に小さな点を残す
function markShot(item, color) {
  L.circleMarker([item.lat, item.lng], {
    radius: 4, color: '#fff', weight: 1, fillColor: color || '#a3b7ad', fillOpacity: color ? 0.9 : 0.7,
  }).bindTooltip(`${esc(item.name)}<br>${esc(item.taken || '')}`).addTo(runLayer);
}

// 仕分け元フォルダから現場のピンへ、写真が弧を描いて飛んでいく
function fly(item, dur, dry) {
  const wrap = $('#mapWrap');
  const tray = $('#tray .folder').getBoundingClientRect();
  const base = wrap.getBoundingClientRect();
  const from = { x: tray.left - base.left + tray.width / 2, y: tray.top - base.top + 20 };
  const el = document.createElement('div');
  el.className = 'flyer' + (dry ? ' dry' : '');
  wrap.appendChild(el);

  if (item.status !== 'match') {
    // 行き先なし：ぴょんと出て、フォルダに戻る
    el.classList.add('stay');
    if (item.lat != null) markShot(item, null);
    el.animate([
      { transform: `translate(${from.x}px, ${from.y}px)`, opacity: 1 },
      { transform: `translate(${from.x}px, ${from.y - 46}px) rotate(-12deg)`, opacity: 1, offset: 0.45 },
      { transform: `translate(${from.x}px, ${from.y}px)`, opacity: 0.2 },
    ], { duration: Math.min(dur, 700), easing: 'ease-in-out' }).onfinish = () => el.remove();
    return;
  }

  const site = cfg.sites.find((s) => s.id === item.siteId);
  const c = colorOf(site);
  el.style.setProperty('--c', c);
  markShot(item, c);
  const p = map.latLngToContainerPoint([site.lat, site.lng]);
  const to = { x: p.x, y: p.y };
  const ctrl = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - 120 - Math.abs(to.x - from.x) * 0.15 };
  const frames = [];
  for (let k = 0; k <= 16; k++) {
    const t = k / 16;
    const x = (1 - t) ** 2 * from.x + 2 * (1 - t) * t * ctrl.x + t * t * to.x;
    const y = (1 - t) ** 2 * from.y + 2 * (1 - t) * t * ctrl.y + t * t * to.y;
    const sc = 1 + Math.sin(t * Math.PI) * 0.5;
    frames.push({ transform: `translate(${x}px, ${y}px) rotate(${(t * 360) | 0}deg) scale(${sc})`, opacity: t > 0.92 ? 0.3 : 1 });
  }
  const tc = $('#trayCount');
  if (!dry) tc.textContent = Math.max(0, Number(tc.textContent) - 1);
  const tr = $('#tray');
  tr.classList.remove('shake'); void tr.offsetWidth; tr.classList.add('shake');
  el.animate(frames, { duration: dur, easing: 'cubic-bezier(.4,.1,.3,1)' }).onfinish = () => {
    el.remove();
    bump(item.siteId);
  };
}

function feed(item, res, dry) {
  const li = document.createElement('li');
  let cls = item.status;
  let to;
  if (item.status === 'match') {
    if (res?.error) { cls = 'err'; to = `移動できませんでした：${esc(res.error)}`; }
    else to = `→ ${esc(item.siteName)}（${item.dist}m）${dry ? '　※確認のみ' : ''}`;
  } else if (item.status === 'far') {
    to = `そのまま：どの現場からも遠い` + (item.nearestName ? `（最寄り ${esc(item.nearestName)} ${fmtDist(item.nearestDist)}）` : '');
  } else {
    to = 'そのまま：位置情報なし';
  }
  const site = item.siteId && cfg.sites.find((s) => s.id === item.siteId);
  li.className = cls;
  li.innerHTML = `<i style="--c:${site ? colorOf(site) : ''}"></i><span class="fn">${esc(item.name)}</span>${item.taken ? `　<small>${esc(item.taken)}</small>` : ''}<span class="to">${to}</span>`;
  const list = $('#feedList');
  list.prepend(li);
  while (list.children.length > 300) list.lastChild.remove();
}
function fmtDist(m) { return m == null ? '' : m >= 1000 ? (m / 1000).toFixed(1) + 'km' : m + 'm'; }

function lock(on) {
  running = on;
  document.body.classList.toggle('busy', on);
  $('#btnAdd').disabled = on;
  if (!on) $('#modeHint').textContent = '「試しに確認」では写真を移動しません';
  $('#btnRun').disabled = on;
  $('#btnDry').disabled = on;
  if (on) closeForm();
}

async function run(dry) {
  if (running) return;
  lock(true);
  $('#modeHint').textContent = dry ? '確認のみ・写真は移動しません' : '写真を移動しています';
  $('#feedCount').textContent = '';
  $('#summary').classList.add('hidden');
  runLayer.clearLayers();
  Object.keys(siteLayers).forEach((id) => { siteLayers[id].count = 0; const s = cfg.sites.find((x) => x.id === id); siteLayers[id].marker.setIcon(pinIcon(s, 0)); });
  document.querySelectorAll('.site .cnt').forEach((c) => (c.innerHTML = ''));
  $('#feedList').innerHTML = '';
  $('#feedTitle').textContent = dry ? '確認中（写真は動かしません）' : '仕分け中';
  $('#feed').classList.remove('hidden');
  setStatus('写真を読み取り中…');
  setBar(0);

  const r = await api.scan({ dryRun: dry });
  if (r.error) {
    setStatus(r.error); lock(false); $('#feed').classList.add('hidden');
    if (!AUTO) alert(r.error);
    else await api.finish({ total: 0, far: 0, nogps: 0, errors: 0, message: r.error });
    return;
  }
  const items = r.items;
  const n = items.length;
  $('#trayCount').textContent = n;
  $('#tray').classList.remove('hidden');
  const counts = { match: 0, far: 0, nogps: 0, errors: 0 };
  fitSites(items.filter((i) => i.status === 'match').map((i) => [i.lat, i.lng]));
  await sleep(500);

  const gap = clamp(25000 / Math.max(n, 1), 30, 550); // 枚数が多いほど速く
  const dur = clamp(gap * 3, 500, 1300);
  for (let k = 0; k < n; k++) {
    const it = items[k];
    let res = null;
    if (it.status === 'match') {
      res = await api.move(it);
      if (res.error) counts.errors++; else counts.match++;
    } else counts[it.status]++;
    if (!res?.error) fly(it, dur, dry);
    feed(it, res, dry);
    $('#feedCount').textContent = `${k + 1} / ${n}`;
    setStatus(`${dry ? '確認中' : '仕分け中'}… ${k + 1} / ${n}`);
    setBar(0.3 + 0.7 * (k + 1) / n);
    await sleep(gap);
  }
  await sleep(dur + 200);

  const done = await api.finish({ total: n, far: counts.far, nogps: counts.nogps, errors: counts.errors });
  await loadPlaces();
  setBar(1);
  $('#feedTitle').textContent = dry ? '確認が終わりました' : '仕分けが終わりました';
  showSummary(dry, counts, done);
  setStatus(dry ? '確認が終わりました（写真は動かしていません）' : '仕分けが終わりました');
  lock(false);
}

function showSummary(dry, counts, run) {
  const per = Object.entries(siteLayers).filter(([, l]) => l.count).map(([id, l]) => `${esc(cfg.sites.find((s) => s.id === id).name)} ${l.count}枚`).join('、');
  const box = $('#summary');
  box.innerHTML = `<button class="close">閉じる</button>
    ${dry ? '確認のみ：移動するのは' : ''} <b>${counts.match}枚</b>${dry ? 'です' : 'を仕分けました'}${per ? '（' + per + '）' : ''}<br>
    そのまま：どの現場からも遠い ${counts.far}枚 ・ 位置情報なし ${counts.nogps}枚${counts.errors ? ` ・ 失敗 ${counts.errors}枚` : ''}
    ${places.length ? `<br>未登録の場所が <b>${places.length}か所</b> あります<button class="go">ここは何ですか？</button>` : ''}
    ${AUTO ? '<br><small>15秒後に自動で閉じます</small>' : ''}`;
  box.classList.remove('hidden');
  function dismissResult() {
    box.classList.add('hidden');
    $('#feed').classList.add('hidden');
    $('#tray').classList.add('hidden');
  }
  box.querySelector('.close').onclick = dismissResult;
  const go = box.querySelector('.go');
  if (go) go.onclick = () => { dismissResult(); focusPlace(places[0]); };
}

// ---------- ここは何ですか？ ----------
// どの現場にも入らない写真が同じ場所に溜まったら、現場として登録するか「現場ではない」かを聞く
async function loadPlaces() {
  places = await api.getPlaces();
  renderPlaces();
}
function fmtDay(s) { return s ? `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}` : ''; }
function renderPlaces() {
  placeLayer.clearLayers();
  const box = $('#placeList');
  if (!places.length) { box.innerHTML = ''; return; }
  box.innerHTML = places.map((p, i) => {
    const span = p.first ? (fmtDay(p.first) === fmtDay(p.last) ? fmtDay(p.first) : `${fmtDay(p.first)}〜${fmtDay(p.last)}`) : '';
    return `<div class="place" data-i="${i}">
      <h4>ここは何ですか？</h4>
      <div class="meta">どの現場にも入らない写真が <b>${p.count}枚</b> 溜まっています${span ? `（${span}${p.days > 1 ? `・${p.days}日分` : ''}）` : ''}
        ${p.nearestName ? `<br>最寄りの現場：${esc(p.nearestName)}から${fmtDist(p.nearestDist)}` : ''}</div>
      <div class="thumbs"></div>
      <div class="row">
        <button class="primary small" data-act="add">現場として登録</button>
        <button class="small" data-act="ignore">現場ではない</button>
        <button class="ghost small" data-act="view">地図で見る</button>
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('.place').forEach((el) => {
    const p = places[Number(el.dataset.i)];
    el.querySelector('[data-act=add]').onclick = () => { map.setView([p.lat, p.lng], 17); openForm(null, p); };
    el.querySelector('[data-act=view]').onclick = () => focusPlace(p);
    el.querySelector('[data-act=ignore]').onclick = async () => {
      if (!confirm(`この場所（${p.count}枚）は現場ではない、として今後は聞かないようにしますか？\n自宅・事務所・資材置き場など。写真はそのまま残します。\n（設定タブから取り消せます）`)) return;
      cfg = await api.ignorePlace(p);
      await loadPlaces();
    };
    api.placeThumbs(p.samples).then((urls) => {
      el.querySelector('.thumbs').innerHTML = urls.map((u) => `<img src="${u}" alt="">`).join('');
    });
    L.circle([p.lat, p.lng], { radius: p.radius, color: mapAccent, weight: 2, dashArray: '2 6', fillOpacity: 0.06 }).addTo(placeLayer);
    L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="pinWrap"><div class="qpin">？</div><div class="pinLbl">ここは何？</div></div>' }) })
      .on('click', () => focusPlace(p)).addTo(placeLayer);
  });
}
function focusPlace(p) {
  if (!p) return;
  switchTab('sites');
  map.setView([p.lat, p.lng], 17);
  const el = document.querySelector(`.place[data-i="${places.indexOf(p)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  el.classList.add('focus');
  setTimeout(() => el.classList.remove('focus'), 1500);
}

// 開いている画面へ自動実行が来たとき（終わってもウィンドウは閉じない）
api.onAutoStart(() => {
  if (running) return;
  if (editing) { setStatus('自動実行の時刻ですが、現場を編集中なので始めませんでした'); return; }
  run(false);
});

$('#btnRun').onclick = () => run(false);
$('#btnDry').onclick = () => run(true);

// ---------- 起動 ----------
(async () => {
  cfg = await api.getConfig();
  renderSites();
  fitSites();
  await loadPlaces();
  if (AUTO) setTimeout(() => run(false), 1500);
})();
