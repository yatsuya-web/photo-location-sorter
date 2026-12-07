// 仕分けの中身（画面に依存しない部分）
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const exifr = require('exifr');

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.heic', '.heif', '.png', '.dng', '.tif', '.tiff', '.webp']);

// Googleマップのリンクや「緯度, 経度」から座標を取り出す
function parseLatLng(text) {
  if (!text) return null;
  const s = decodeSafe(String(text)).normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  const dms = parseDms(s);
  if (dms) return dms;
  const tries = [
    /!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/, // ピンの位置（最優先）
    /[?&](?:q|query|ll|center|destination|daddr)=(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/,
    /\/search\/(-?\d{1,3}\.\d+)\s*,\s*\+?(-?\d{1,3}\.\d+)/,
    /@(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/, // 表示中の地図の中心
    /^\s*\(?\s*(-?\d{1,3}\.\d+)\s*[,，、\s]\s*(-?\d{1,3}\.\d+)\s*\)?\s*$/, // 34.96, 136.62
  ];
  for (const re of tries) {
    const m = s.match(re);
    if (m) {
      const lat = parseFloat(m[1]);
      const lng = parseFloat(m[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
    }
  }
  return null;
}
// 度分秒： 34°55'02.9"N 136°34'56.3"E ／ 北緯34度55分2.9秒 東経136度34分56.3秒
function parseDms(s) {
  const t = s.replace(/[′’‘]/g, "'").replace(/[″”“]/g, '"').replace(/\+/g, ' ');
  const part = String.raw`([NS北南]緯?)?\s*(\d{1,3}(?:\.\d+)?)\s*[°度]\s*(?:(\d{1,2}(?:\.\d+)?)\s*['分]\s*)?(?:(\d{1,2}(?:\.\d+)?)\s*(?:"|''|秒)\s*)?([NSEW北南東西])?`;
  const re = new RegExp(part + String.raw`\s*[,，、\s]\s*` + part.replace('[NS北南]緯?', '[EW東西]経?'), 'i');
  const m = t.match(re);
  if (!m) return null;
  const conv = (pre, d, mi, se, post) => {
    let v = parseFloat(d) + (parseFloat(mi) || 0) / 60 + (parseFloat(se) || 0) / 3600;
    if (/[SW南西]/i.test((pre || '') + (post || ''))) v = -v;
    return v;
  };
  const lat = conv(m[1], m[2], m[3], m[4], m[5]);
  const lng = conv(m[6], m[7], m[8], m[9], m[10]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}
function decodeSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

// 2点間の距離（メートル）
function distance(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// 一番近い現場で、その現場の半径内に入っているもの
function matchSite(pt, sites) {
  let best = null;
  let nearest = null;
  for (const s of sites) {
    const d = distance(pt, s);
    if (!nearest || d < nearest.dist) nearest = { site: s, dist: d };
    if (d <= (s.radius || 100) && (!best || d < best.dist)) best = { site: s, dist: d };
  }
  return { best, nearest };
}

// どの現場にも入らなかった写真（far）を、近いもの同士でまとめる。
// min枚以上集まった場所を「ここは何ですか？」の候補として返す。ignores（現場ではないと答えた場所）は除く
function clusterPlaces(items, { radius = 100, min = 5, ignores = [] } = {}) {
  let pts = items.filter((i) => i.status === 'far' && i.lat != null && !ignores.some((z) => distance(i, z) <= (z.radius || radius)));
  const out = [];
  while (pts.length >= min) {
    // 半径内の仲間が一番多い写真を中心にする
    let best = null;
    for (const p of pts) {
      const near = pts.filter((q) => distance(p, q) <= radius);
      if (!best || near.length > best.length) best = near;
    }
    if (best.length < min) break;
    const lat = best.reduce((a, q) => a + q.lat, 0) / best.length;
    const lng = best.reduce((a, q) => a + q.lng, 0) / best.length;
    const c = { lat, lng };
    const spread = Math.max(...best.map((q) => distance(c, q)));
    const dates = best.map((q) => q.taken).filter(Boolean).sort();
    out.push({
      id: `p${lat.toFixed(4)}_${lng.toFixed(4)}`,
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
      radius: Math.max(radius, Math.ceil((spread + 20) / 10) * 10),
      count: best.length,
      first: dates[0] || '',
      last: dates[dates.length - 1] || '',
      days: new Set(dates.map((d) => d.slice(0, 10))).size,
      nearestName: best[0].nearestName || '',
      nearestDist: best[0].nearestDist ?? null,
      samples: best.slice(0, 4).map((q) => q.path),
    });
    const used = new Set(best);
    pts = pts.filter((q) => !used.has(q));
  }
  return out.sort((a, b) => b.count - a.count);
}

function siteFolder(cfg, site) {
  if (site.folder) return site.folder;
  const safe = site.name.replace(/[\\/:*?"<>|]/g, '_').trim() || '現場';
  return path.join(cfg.destRoot || path.join(cfg.sourceDir, '..', '現場別'), safe);
}

function fmtDate(d) {
  if (!(d instanceof Date) || isNaN(d)) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 仕分け元フォルダを読み、写真ごとに「どこへ行くか」を決める（まだ動かさない）
async function scan(cfg, onProgress) {
  const names = (await fsp.readdir(cfg.sourceDir, { withFileTypes: true }))
    .filter((d) => d.isFile() && IMAGE_EXT.has(path.extname(d.name).toLowerCase()))
    .map((d) => d.name)
    .sort();
  const items = [];
  let i = 0;
  for (const name of names) {
    const p = path.join(cfg.sourceDir, name);
    const item = { name, path: p };
    try {
      const ex = await exifr.parse(p, { gps: true, exif: true, tiff: true, xmp: false, icc: false, iptc: false, ifd1: false });
      if (ex && typeof ex.latitude === 'number' && typeof ex.longitude === 'number' && !(ex.latitude === 0 && ex.longitude === 0)) {
        item.lat = ex.latitude;
        item.lng = ex.longitude;
      }
      if (ex) item.taken = fmtDate(ex.DateTimeOriginal || ex.CreateDate);
    } catch {
      /* 読めない写真は位置情報なし扱い */
    }
    if (item.lat == null) {
      item.status = 'nogps';
    } else {
      const { best, nearest } = matchSite(item, cfg.sites);
      if (best) {
        item.status = 'match';
        item.siteId = best.site.id;
        item.siteName = best.site.name;
        item.dist = Math.round(best.dist);
      } else {
        item.status = 'far';
        item.nearestName = nearest ? nearest.site.name : '';
        item.nearestDist = nearest ? Math.round(nearest.dist) : null;
      }
    }
    items.push(item);
    i++;
    if (onProgress && (i % 10 === 0 || i === names.length)) onProgress(i, names.length);
  }
  return items;
}

// 同じ名前があれば「名前 (2).jpg」のようにずらす
async function freeName(dir, base) {
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let cand = path.join(dir, base);
  let n = 2;
  while (fs.existsSync(cand)) cand = path.join(dir, `${stem} (${n++})${ext}`);
  return cand;
}

// rename。別ドライブ（EXDEV）ならコピーしてから元を消す
async function renameOrCopy(from, to) {
  try {
    await fsp.rename(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL);
    try {
      await fsp.unlink(from);
    } catch (e) {
      // 元が消せない（Dropboxが掴んでいる等）ときは、コピーを消して失敗扱いにする（二重にしない）
      await fsp.unlink(to).catch(() => {});
      throw e;
    }
  }
}

async function moveFile(from, destDir) {
  await fsp.mkdir(destDir, { recursive: true });
  const to = await freeName(destDir, path.basename(from));
  await renameOrCopy(from, to);
  return to;
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// 月ごとのCSVに1行ずつ追記（Excelで文字化けしないようBOM付き）
function appendCsv(dir, rec) {
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `仕分けログ_${ym}.csv`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, '﻿仕分け日時,ファイル名,撮影日時,現場,現場からの距離(m),移動前,移動後\n', 'utf8');
  const row = [fmtDate(now), path.basename(rec.to), rec.taken, rec.site, rec.dist, rec.from, rec.to].map(csvCell).join(',');
  fs.appendFileSync(file, row + '\n', 'utf8');
}

// その日の日報（テキスト）
function writeReport(dir, run) {
  const d = new Date(run.startedAt);
  const day = fmtDate(d).slice(0, 10);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `日報_${day}.txt`);
  const lines = [];
  lines.push(`■ ${fmtDate(d)} の仕分け`);
  const sites = Object.entries(run.counts || {});
  if (run.message) lines.push(`  仕分けできませんでした：${run.message}`);
  else if (sites.length) sites.forEach(([k, v]) => lines.push(`  ${k}：${v}枚`));
  else lines.push('  仕分けた写真はありませんでした');
  if (run.far) lines.push(`  どの現場からも遠い：${run.far}枚（そのまま）`);
  if (run.nogps) lines.push(`  位置情報なし：${run.nogps}枚（そのまま）`);
  if (run.errors) lines.push(`  移動できなかった：${run.errors}枚`);
  (run.places || []).forEach((pl) => lines.push(`  未登録の場所：${pl.lat}, ${pl.lng} 付近に${pl.count}枚（アプリで「ここは何ですか？」に答えてください）`));
  lines.push('');
  fs.appendFileSync(file, (fs.existsSync(file) ? '' : '﻿') + lines.join('\r\n') + '\r\n', 'utf8');
}

// 仕分けを元に戻す
async function undo(run) {
  let back = 0;
  const skipped = [];
  for (const m of run.moves.slice().reverse()) {
    if (!fs.existsSync(m.to)) { skipped.push(path.basename(m.to) + '（移動先に無い）'); continue; }
    if (fs.existsSync(m.from)) { skipped.push(path.basename(m.from) + '（元の場所に同名あり）'); continue; }
    try {
      await fsp.mkdir(path.dirname(m.from), { recursive: true });
      await renameOrCopy(m.to, m.from);
      back++;
    } catch (e) {
      skipped.push(path.basename(m.to) + '（' + e.message + '）');
    }
  }
  return { back, skipped };
}

module.exports = { parseLatLng, distance, matchSite, clusterPlaces, siteFolder, scan, moveFile, appendCsv, writeReport, undo, IMAGE_EXT };
