// 電車看板 — 西武新宿線・拝島線 発車標（静的サイト版）
// 時刻表ロジックは logic.js（Grok Bot Page 版から移植）、ここは描画と運行情報の取得。
import { LOOK, TYPES, DESTS, HOLIDAYS, META, EXTRA_DATES, JST, DOW, p2, dateKey, kindOf, fmtT, trainKey, upcoming, toEn } from "./logic.js";

const TID_URL = "https://mini-tokyo.appspot.com/tid";
const INFO_URL = "https://mini-tokyo.appspot.com/traininfo"; // 路線の運行情報（Mini Tokyo 3D、CORS 全許可）
const INFO_LINES = [["西武新宿線", "Seibu.Shinjuku"], ["西武拝島線", "Seibu.Haijima"]];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ?at=2026-12-11T23:00:00+09:00 で時刻を固定（動作確認用）
const params = new URLSearchParams(location.search);
const fixedAt = params.get("at") ? Date.parse(params.get("at")) : NaN;
const t0 = Date.now();
const nowMs = () => (isNaN(fixedAt) ? Date.now() : fixedAt + (Date.now() - t0));

const state = {
  station: params.get("station") || "下井草",
  mode: "auto",
  snap: { updatedAt: "", lines: [], trains: {} }, // status.json
  live: null, // ブラウザが直接取った /tid { trains, at }
  info: null, // ブラウザが直接取った /traininfo を status.json の lines 形式にしたもの { lines, at }
  refreshing: false,
};
if (!META.some((m) => m.name === state.station)) state.station = "下井草";

function jstIso(ms) {
  const d = new Date(ms + JST);
  return d.getUTCFullYear() + "-" + p2(d.getUTCMonth() + 1) + "-" + p2(d.getUTCDate()) + "T" + p2(d.getUTCHours()) + ":" + p2(d.getUTCMinutes()) + ":" + p2(d.getUTCSeconds()) + "+09:00";
}

// ---------- 運行情報 ----------
async function loadStatus() {
  try {
    const r = await fetch("status.json?_=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    if (j && Array.isArray(j.lines)) state.snap = { trains: {}, ...j };
  } catch (e) {
    console.warn("status.json:", e);
  }
}
// Mini Tokyo 3D の公開エンドポイントは CORS 全許可なので、ブラウザから直接取れる
async function loadLive() {
  try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 15000);
    const r = await fetch(TID_URL, { signal: ctl.signal });
    clearTimeout(to);
    if (!r.ok) throw new Error(r.status);
    const data = await r.json();
    const trains = {};
    for (const x of data) {
      const m = /^Seibu\.(Shinjuku|Haijima)\.(\d+)$/.exec((x && x.id) || "");
      if (m && typeof x.delay === "number") trains[m[1] + "." + m[2]] = Math.round(x.delay / 60000);
    }
    if (Object.keys(trains).length) state.live = { trains, at: jstIso(Date.now()) };
  } catch (e) {
    console.warn("tid:", e);
  }
}
// /traininfo の1路線分を status.json の lines の形 { line, status, detail, delayMin } に変換する。
// 該当エントリがなければ平常運転。運転見合わせ・運休は status に「見合わせ」「運休」が含まれるようにして isSevere で拾えるようにする。
const jaOf = (v) => (v && typeof v === "object" ? v.ja || "" : typeof v === "string" ? v : "");
function infoLine(name, rw, data) {
  const es = data.filter((x) => x && x.railway === rw);
  if (!es.length) return { line: name, status: "平常運転", detail: "", delayMin: 0 };
  const rank = (x) => {
    const all = jaOf(x.status) + jaOf(x.text);
    if (x.suspended || /見合わせ/.test(all) || (x.ranges || []).some((r) => r && r.kind === "suspended")) return 3;
    if (/運休/.test(all)) return 2;
    return 1;
  };
  const e = es.slice().sort((a, b) => rank(b) - rank(a))[0];
  const detail = es.map((x) => jaOf(x.text)).filter(Boolean).join(" ");
  const r = rank(e);
  let status = jaOf(e.status) || "運行情報";
  if (r === 3 && status.indexOf("見合わせ") < 0) status = "運転見合わせ";
  else if (r === 2 && status.indexOf("運休") < 0 && status.indexOf("見合わせ") < 0) status = "運休";
  else if (status === "平常運転") status = "運行情報";
  const d = /(\d+)\s*分/.exec(detail);
  return { line: name, status, detail, delayMin: d ? parseInt(d[1], 10) : 0 };
}
async function loadInfo() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (attempt) await new Promise((r) => setTimeout(r, 1500));
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 15000);
      const r = await fetch(INFO_URL, { signal: ctl.signal });
      clearTimeout(to);
      if (!r.ok) throw new Error(r.status);
      const data = await r.json();
      if (!Array.isArray(data)) throw new Error("unexpected json");
      state.info = { lines: INFO_LINES.map(([name, rw]) => infoLine(name, rw, data)), at: jstIso(Date.now()) };
      return;
    } catch (e) {
      console.warn("traininfo:", e);
    }
  }
}
async function refreshAll() {
  if (state.refreshing) return; // 前回の取得が終わるまでは重ねて取りに行かない（古い応答が新しい表示を上書きしないため）
  state.refreshing = true;
  $("refresh").disabled = true;
  try {
    await Promise.all([loadStatus(), loadLive(), loadInfo()]);
  } finally {
    state.refreshing = false;
    $("refresh").disabled = false;
    render(true);
  }
}

// ---------- 描画 ----------
let lastPanels = "", lastNotes = "";

function render(force) {
  const now = nowMs();
  const local = now + JST;
  const dayStartLocal = Math.floor((local - 4 * 3600000) / 86400000) * 86400000;
  const nowSec = (local - dayStartLocal) / 1000;
  const noonReal = dayStartLocal + 12 * 3600000 - JST;
  const mode = state.mode;
  const kToday = mode === "auto" ? kindOf(noonReal) : mode;
  const kTomorrow = mode === "auto" ? kindOf(noonReal + 86400000) : mode;
  const holiday = HOLIDAYS[dateKey(noonReal)];
  const dToday = dateKey(noonReal);
  const dTomorrow = dateKey(noonReal + 86400000);
  const extraDay = EXTRA_DATES.indexOf(dToday) >= 0;
  const si = Math.max(0, META.findIndex((m) => m.name === state.station));
  const meta = META[si];

  // 遅延データ：status.json と、ブラウザで直接取得した分のうち新しい方
  let snap = state.snap;
  let trains = snap.trains || {};
  let trainsAt = snap.trainsAt || "";
  let trainsStale = !!snap.trainsStale;
  if (state.live && (!trainsAt || Date.parse(state.live.at) >= Date.parse(trainsAt))) {
    trains = state.live.trains;
    trainsAt = state.live.at;
    trainsStale = false;
  }
  const trainsAtMs = trainsAt ? Date.parse(trainsAt) : NaN;
  const trainsOld = !isNaN(trainsAtMs) && Date.now() - trainsAtMs > 20 * 60000 && isNaN(fixedAt);
  const delays = trainsOld ? {} : trains;
  const hasTrains = Object.keys(delays).length > 0;
  // 路線の運行情報：ブラウザで直接取得した /traininfo と status.json（Yahoo!路線情報、GitHub Actions 経由）のうち新しい方
  let infoSrc = "yahoo";
  if (state.info && (!snap.updatedAt || !state.snap.lines.length || Date.parse(state.info.at) >= Date.parse(snap.updatedAt))) {
    snap = { ...snap, lines: state.info.lines, updatedAt: state.info.at };
    infoSrc = "live";
  }
  const updatedMs = snap.updatedAt ? Date.parse(snap.updatedAt) : NaN;
  const stale = !isNaN(updatedMs) && Date.now() - updatedMs > 15 * 60000 && isNaN(fixedAt);
  const isSevere = (s) => s.indexOf("見合わせ") >= 0 || s.indexOf("運休") >= 0;
  const ownLine = meta.line === "拝島線" ? "西武拝島線" : "西武新宿線";
  const lines = snap.lines || [];
  const affected = (de) =>
    lines.filter(
      (l) =>
        l.status !== "平常運転" &&
        (l.line === ownLine || (meta.line === "新宿線" && de === "拝" && l.line === "西武拝島線") || (meta.line === "拝島線" && de === "宿" && l.line === "西武新宿線")),
    );
  const msgText = snap.updatedAt
    ? lines
        .filter((l) => l.line === ownLine || l.status !== "平常運転")
        .map((l) => l.line + " " + l.status + (l.status !== "平常運転" && l.detail ? "：" + l.detail : ""))
        .join("　　")
    : "電車は時刻表の予定時刻で表示しています";
  const marquee = msgText.length > 18;
  const noteOf = (r) => {
    if (r.id !== "" && !r.next && delays[trainKey(r.id)] !== undefined) {
      const d = delays[trainKey(r.id)];
      return d >= 1 ? "約" + d + "分遅れ" : "";
    }
    const aff = affected(r.de);
    if (aff.length === 0) return "";
    if (aff.some((l) => isSevere(l.status))) return aff[0].status;
    const md = aff.reduce((a, l) => Math.max(a, l.delayMin), 0);
    return md > 0 ? "約" + md + "分遅れ" : aff[0].status;
  };
  const trainsLine = trainsAt
    ? "遅延データ " + trainsAt.slice(11, 16) + (trainsStale ? "（取得できなかったため前回のデータ）" : "") + (trainsOld ? " ・ 古いため列車ごとの遅れは表示していません" : "")
    : snap.updatedAt && !hasTrains
      ? "列車ごとの遅延データは取得できていません（路線全体の運行情報で表示）"
      : "";

  const platOf = (dm, ty, pl) => (pl ? pl : dm.byType && dm.byType[ty] ? dm.byType[ty] : dm.plat || "");

  // ヘッダ（駅名・時計）
  const dt = new Date(local);
  $("stname").textContent = meta.name + (meta.num ? "（" + meta.num + "）" : "（" + meta.line + "）");
  $("clock").textContent =
    dt.getUTCFullYear() + "年" + (dt.getUTCMonth() + 1) + "月" + dt.getUTCDate() + "日（" + DOW[dt.getUTCDay()] + "） " + p2(dt.getUTCHours()) + ":" + p2(dt.getUTCMinutes()) + ":" + p2(dt.getUTCSeconds()) + " JST";
  const lateNight = dt.getUTCHours() < 4;
  const diaText =
    (kToday === "wd" ? "平日ダイヤ" : "土休日ダイヤ") +
    (mode === "auto" && holiday ? "（" + holiday + "）" : "") +
    (mode !== "auto" ? "（手動切替）" : "") +
    (mode === "auto" && lateNight ? "（前日ダイヤの深夜列車）" : "");

  const panels = [];
  if (meta.u) panels.push({ key: "u", dm: meta.u });
  if (meta.d) panels.push({ key: "d", dm: meta.d });

  const html = panels
    .map((pn) => {
      const rows = upcoming(si, pn.key, kToday, kTomorrow, dToday, dTomorrow, nowSec, LOOK.rows, delays);
      const first = rows.length > 0 ? rows[0] : null;
      const plate = first ? platOf(pn.dm, first.ty, first.pl) : pn.dm.plat || "";
      const hasBT = !!pn.dm.byType;
      // 遅れ欄は常に固定幅で表示。番線欄は番線表示のある駅だけ、時分の左側に置く（時分の位置を看板ごとに変えない）
      const cols = hasBT ? "minmax(max-content,1.25fr) minmax(max-content,1.2fr) minmax(max-content,.6fr) minmax(max-content,.9fr) minmax(max-content,1.15fr)" : "minmax(max-content,.55fr) minmax(max-content,1.35fr) minmax(max-content,.9fr) minmax(max-content,1.15fr)";
      // 方面名は「・」の区切りでだけ折り返す（駅名の途中で切らない）
      const dirHtml = String(pn.dm.label).split("・").map((p, i, a) => '<span class="dir-part">' + esc(p) + (i < a.length - 1 ? "・" : "") + "</span>").join("");
      const en = toEn(pn.dm.label);
      const rowHtml = rows
        .map((r) => {
          const note = noteOf(r);
          return (
            '<div class="row" style="display:contents">' +
            '<span class="t nw">' + esc(TYPES[r.ty].label) + "</span>" +
            '<span class="t nw">' + esc(DESTS[r.de] || r.de) + "</span>" +
            (hasBT ? '<span class="t nw">' + esc(platOf(pn.dm, r.ty, r.pl)) + "</span>" : "") +
            '<span class="t nw' + (hasBT ? "" : " tcol") + '">' + (r.next ? "翌" : "") + fmtT(r.t) + "</span>" +
            '<span class="t sm nw dcol">' + esc(note) + "</span>" +
            "</div>"
          );
        })
        .join("");
      // 公式の運行情報が平常運転でも、先発列車に遅れがあればテロップで知らせる
      let bmsg = msgText;
      if (snap.updatedAt && first && !lines.some((l) => l.status !== "平常運転") && first.id !== "" && !first.next && delays[trainKey(first.id)] >= 1) {
        bmsg = ownLine + "　先発の" + (DESTS[first.de] || first.de) + "ゆきは約" + delays[trainKey(first.id)] + "分遅れています";
      }
      const bmarq = bmsg.length > 18;
      const dur = Math.max(12, Math.round(bmsg.length * 0.7));
      return (
        '<div class="board"><div class="head">' +
        '<div class="en"><b>' + (pn.key === "u" ? "上り" : "下り") + "</b>" + esc(en) + "</div>" +
        '<div class="dir">' + dirHtml + "</div>" +
        (plate ? '<div class="plate">' + esc(plate) + "</div>" : "") +
        '</div><div class="led"><div class="ledgrid" style="grid-template-columns:' + cols + '">' +
        '<div class="row hd" style="display:contents">' +
        '<span class="lbl">種別</span><span class="lbl">行先</span>' + (hasBT ? '<span class="lbl">番線</span>' : "") + '<span class="lbl' + (hasBT ? "" : " tcol") + '">時分</span>' +
        '<span class="lbl">お知らせ</span>' +
        "</div>" + rowHtml + "</div>" +
        '<div class="marq"><span class="t sm" style="' + (bmarq ? "white-space:nowrap;animation:seibuScroll " + dur + 's linear infinite' : "white-space:normal") + '">' + esc(bmsg) + "</span></div>" +
        "</div></div>"
      );
    })
    .join("");
  if (force || html !== lastPanels) { $("panels").innerHTML = html; lastPanels = html; }

  const notes =
    "<span>" + esc(diaText + " ・ 発車時刻は時刻表の予定時刻") + "</span>" +
    (extraDay ? "<span>" + esc("本日（金曜）の深夜は臨時列車を含みます：拝島ライナー91号 西武新宿 23:11発、準急 新所沢ゆき 西武新宿 0:08発（西武鉄道 2026-12-01 発表。表示時刻のうち主要駅以外は推定）") + "</span>" : "") +
    (trainsLine ? "<span>" + esc(trainsLine) + "</span>" : "") +
    (snap.updatedAt ? "<span>" + esc("運行情報 更新 " + snap.updatedAt.slice(11, 16) + "（" + (infoSrc === "live" ? "Mini Tokyo 3D" : "Yahoo!路線情報") + "）" + (stale ? " ・ 情報が古い可能性があります" : "")) + "</span>" : "");
  if (force || notes !== lastNotes) { $("notes").innerHTML = notes; lastNotes = notes; }
}

// ---------- 初期化 ----------
const sel = $("station");
sel.innerHTML = META.map((m) => '<option value="' + esc(m.name) + '">' + esc(m.name + "（" + (m.num ? m.num : m.line) + "）") + "</option>").join("");
function saveStation(name) {
  try { localStorage.setItem("dk-seibu-st", name); } catch (e) {}
  try { document.cookie = "dk_seibu_st=" + encodeURIComponent(name) + ";max-age=31536000;path=/;SameSite=Lax"; } catch (e) {}
}
function loadSavedStation() {
  try { const v = localStorage.getItem("dk-seibu-st"); if (v) return v; } catch (e) {}
  try { const m = document.cookie.match(/(?:^|;\s*)dk_seibu_st=([^;]+)/); if (m) return decodeURIComponent(m[1]); } catch (e) {}
  return null;
}
const savedSt = loadSavedStation();
if (savedSt && META.some((m) => m.name === savedSt)) state.station = savedSt;
sel.value = state.station;
// 駅を切り替える共通処理（駅セレクト・附近の駅・入力履歴のどれから選んでも履歴に残す）
function pickStation(name, fromSelect) {
  if (!META.some((m) => m.name === name)) return;
  state.station = name;
  sel.value = name;
  saveStation(name);
  render(true);
  histAdd(name);
}
sel.addEventListener("change", () => pickStation(sel.value, true));
$("mode").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  state.mode = b.dataset.v;
  for (const x of $("mode").children) x.classList.toggle("on", x === b);
  render(true);
});
$("refresh").addEventListener("click", refreshAll);

// ---------- 入力履歴（最大8件・新しい順・localStorage "dsk-hist"） ----------
const HKEY = "dsk-hist", HMAX = 6;
const COLOR = { "新宿線": "#0099CC", "拝島線": "#0099CC" }; // 西武の新宿線・拝島線のラインカラー
const metaOf = (name) => META.find((m) => m.name === name);
function histLoad() {
  try { const v = JSON.parse(localStorage.getItem(HKEY) || "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch (e) { return []; }
}
function histAdd(name) {
  const list = histLoad().filter((n) => n !== name);
  list.unshift(name);
  try { localStorage.setItem(HKEY, JSON.stringify(list.slice(0, HMAX))); } catch (e) {}
  histBarRender();
}
function lineText(m) { return "西武" + m.line + (m.num ? " " + m.num : ""); }
function histBarRender() {
  const ul = $("histchips");
  ul.innerHTML = "";
  const items = histLoad().map(metaOf).filter(Boolean).slice(0, HMAX);
  if (!items.length) { const li = document.createElement("li"); li.className = "empty-h"; li.textContent = "まだ履歴がありません"; ul.appendChild(li); return; }
  for (const m of items) {
    const li = document.createElement("li"), b = document.createElement("button"), n = document.createElement("b"), s = document.createElement("span");
    const w = document.createElement("div"), x = document.createElement("button");
    w.className = "histdel-chip" + (m.name === state.station ? " on" : ""); w.style.setProperty("--lc", COLOR[m.line] || "#888");
    b.type = "button"; b.className = "histpick"; b.title = lineText(m) + " " + m.name;
    n.textContent = m.name; s.textContent = m.line + (m.num ? " " + m.num : "");
    b.appendChild(n); b.appendChild(s);
    b.addEventListener("click", () => { closeMenus(); pickStation(m.name); });
    x.type = "button"; x.className = "histdel"; x.textContent = "×"; x.setAttribute("aria-label", m.name + "を履歴から削除"); x.title = "削除";
    x.addEventListener("click", (ev) => {
      ev.stopPropagation();
      try { localStorage.setItem(HKEY, JSON.stringify(histLoad().filter((nm) => nm !== m.name))); } catch (e) {}
      histBarRender();
    });
    w.appendChild(b); w.appendChild(x); li.appendChild(w);
    ul.appendChild(li);
  }
}
histBarRender();

// ---------- 附近の駅（直線距離 1km 以内の駅をすべて、近い順） ----------
const NEAR_MAX = 1000;
const MENUS = {};
function closeMenus(except) {
  for (const k of Object.keys(MENUS)) {
    if (k === except) continue;
    MENUS[k].menu.hidden = true; MENUS[k].btn.setAttribute("aria-expanded", "false");
  }
  if (except !== "near") stopNearWatch();
}
function regMenu(key, btn, menu, onOpen) {
  MENUS[key] = { btn, menu };
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const open = menu.hidden;
    closeMenus(open ? key : null);
    menu.hidden = !open; btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) onOpen();
  });
  menu.addEventListener("click", (ev) => ev.stopPropagation());
}
function stItem(m, dist, onPick, on) {
  const li = document.createElement("li"); li.className = "cand" + (on ? " on" : ""); li.style.setProperty("--lc", COLOR[m.line] || "#888");
  const sw = document.createElement("span"); sw.className = "sw";
  const col = document.createElement("span"); col.className = "col";
  const ln = document.createElement("span"), nm = document.createElement("span");
  ln.className = "ln"; ln.textContent = lineText(m);
  nm.className = "nm"; nm.textContent = m.name;
  col.appendChild(ln); col.appendChild(nm); li.appendChild(sw); li.appendChild(col);
  if (dist) { const d = document.createElement("span"); d.className = "dist"; d.textContent = dist; li.appendChild(d); }
  li.addEventListener("click", onPick);
  return li;
}
function noteLi(text, cls) { const li = document.createElement("li"); li.className = "note " + (cls || ""); li.textContent = text; return li; }
let COORDS = null, nearSeq = 0;
let nearWatch = null, nearLast = null;
function stopNearWatch() {
  if (nearWatch != null && navigator.geolocation) navigator.geolocation.clearWatch(nearWatch);
  nearWatch = null; nearLast = null; nearSeq++;
}
async function loadCoords() {
  if (COORDS) return COORDS;
  const r = await fetch("coords.json");
  if (!r.ok) throw new Error(r.status);
  COORDS = (await r.json()).stations;
  return COORDS;
}
function hav(lat1, lng1, lat2, lng2) {
  const R = 6371000, r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function fmtDist(m) { return m < 1000 ? "約" + (Math.round(m / 10) * 10 || 10) + "m" : "約" + (m / 1000).toFixed(1) + "km"; }
function nearest(lat, lng) {
  const out = [];
  for (const m of META) {
    const c = COORDS[m.name];
    if (!c) continue;
    const d = hav(lat, lng, c[0], c[1]);
    if (d <= NEAR_MAX) out.push({ m, d });
  }
  return out.sort((a, b) => a.d - b.d);
}
function renderNear(items, acc) {
  const ul = $("nearmenu"); ul.innerHTML = "";
  const accTxt = acc != null ? "現在地の精度：±" + Math.round(acc) + "m" : "";
  if (acc != null && acc > 300) ul.appendChild(noteLi(accTxt + "（精度が低いため、実際の最寄り駅と異なる場合があります）", "warn"));
  else if (accTxt) ul.appendChild(noteLi(accTxt));
  for (const b of items) ul.appendChild(stItem(b.m, fmtDist(b.d), () => { closeMenus(); pickStation(b.m.name); }));
  if (!items.length) ul.appendChild(noteLi("1km以内に駅がありません"));
  ul.appendChild(noteLi("直線距離です（徒歩の道のりとは異なります）。"));
}
function openNear() {
  const ul = $("nearmenu"), my = ++nearSeq;
  ul.innerHTML = ""; ul.appendChild(noteLi("取得中…"));
  const fail = (msg) => { if (my !== nearSeq) return; ul.innerHTML = ""; ul.appendChild(noteLi(msg, "err")); };
  if (!navigator.geolocation) { fail("この端末・ブラウザでは位置情報を利用できません。"); return; }
  loadCoords().then(() => {
    if (my !== nearSeq) return;
    // メニューが開いている間は位置を追い続け、移動したら最寄り駅を更新する。
    // maximumAge: 0 でキャッシュ済みの古い位置は使わない。閉じたら closeMenus が clearWatch する。
    nearWatch = navigator.geolocation.watchPosition((pos) => {
      if (my !== nearSeq) return;
      const lat = pos.coords.latitude, lng = pos.coords.longitude;
      if (nearLast && hav(lat, lng, nearLast[0], nearLast[1]) < 10) return; // 10m 未満の揺れでは描き直さない
      nearLast = [lat, lng];
      renderNear(nearest(lat, lng), pos.coords.accuracy);
    }, (err) => {
      if (nearLast) return; // 一度取れていれば、一時的な失敗では表示を消さない
      fail(err && err.code === 1 ? "位置情報の利用が許可されていません。ブラウザ／端末の設定で許可してください。" :
        err && err.code === 3 ? "位置情報の取得がタイムアウトしました。もう一度お試しください。" : "現在地を取得できませんでした。電波の良い場所でもう一度お試しください。");
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
  }, () => fail("駅の位置データを読み込めませんでした。"));
}
regMenu("near", $("nearbtn"), $("nearmenu"), openNear);
document.addEventListener("click", () => closeMenus());
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeMenus(); });

render(true);
setInterval(() => render(false), 1000);
refreshAll();
setInterval(() => { if (!document.hidden) refreshAll(); }, 60 * 1000); // status.json・/tid・/traininfo を毎分まとめて取り直す（背景では取りに行かない）
// タブを背景に置いた／画面ロックしたあと戻ってきたら、60秒周期を待たずにすぐ取り直す
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { render(true); refreshAll(); }
});
