/* 盘面联动仪表盘 —— 前端渲染（无依赖，原生 JS + SVG） */
const $ = (sel, root = document) => root.querySelector(sel)
const state = { panel: null, theme: localStorage.getItem('panel-theme') || 'dark', logs: [], t50Filter: '全部', bucket: null, compare: false, nextEvent: null, captureAt: 0, reloadOnce: false, stream: null, streamOk: false }

/* ---------- 格式化 ---------- */
const maxOf = (a, b = []) => Math.max(...a, ...b)
const minOf = (a, b = []) => Math.min(...a, ...b)
const nf = (v, d = 0) => (v === null || v === undefined || Number.isNaN(v) ? '--' : Number(v).toFixed(d))
function cls(v) { return v > 0 ? 'up' : v < 0 ? 'down' : 'flat' }
function signPct(v) { return v === null || v === undefined ? '--' : (v > 0 ? '+' : '') + nf(v, 2) + '%' }
function money(v) {
  if (v === null || v === undefined) return '--'
  const a = Math.abs(v)
  if (a >= 1e12) return (v / 1e12).toFixed(2) + '万亿'
  if (a >= 1e8) return (v / 1e8).toFixed(2) + '亿'
  if (a >= 1e4) return (v / 1e4).toFixed(0) + '万'
  return nf(v, 0)
}

/* ---------- 主题 ---------- */
function applyTheme(t) {
  state.theme = t
  document.documentElement.dataset.theme = t
  localStorage.setItem('panel-theme', t)
  document.querySelectorAll('[data-theme-btn]').forEach((b) => b.classList.toggle('on', b.dataset.themeBtn === t))
}

/* ---------- KPI ---------- */
function kpi({ lab, val, sub, tone, bar, spark }) {
  const barHtml = bar ? '<div class="bar">' + bar + '</div>' : ''
  return '<div class="kpi' + (spark ? ' spark' : '') + '">' +
    '<div class="lab"><span>' + lab + '</span></div>' +
    '<div class="val ' + (tone || '') + '">' + val + '</div>' +
    (sub ? '<div class="sub">' + sub + '</div>' : '') + barHtml + (spark || '') + '</div>'
}

function sparkSVG(values, color) {
  if (!values || values.length < 2) return ''
  const w = 86, h = 26, lo = Math.min(...values), hi = Math.max(...values), sp = hi - lo || 1
  const pts = values.map((v, i) => (i / (values.length - 1) * w).toFixed(1) + ',' + (h - (v - lo) / sp * (h - 4) - 2).toFixed(1)).join(' ')
  return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '"><polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="1.4"/></svg>'
}

function renderKPIs(p) {
  const m = p.market, i = p.index
  const upShare = m.up + m.down > 0 ? m.up / (m.up + m.down) * 100 : 0
  const pm = state.compare && p.prev ? p.prev.market : null
  const dd = (cur, old, unit = '', digits = 0) => {
    if (!pm || old === null || old === undefined || cur === null || cur === undefined) return ''
    const v = cur - old
    return ' · 较昨日 ' + (v > 0 ? '+' : '') + v.toFixed(digits) + unit
  }
  const tempBar = (v, color) => '<i style="width:' + Math.max(2, Math.min(100, v)) + '%;background:' + color + '"></i>'
  const tiles = [
    kpi({ lab: '上证指数', val: nf(i.sh.price, 2), sub: signPct(i.sh.pct) + ' · 深成 ' + signPct(i.sz.pct), tone: cls(i.sh.pct) > 0 ? '' : '', spark: sparkSVG(i.spark, i.sh.pct >= 0 ? 'var(--up)' : 'var(--down)') }),
    kpi({ lab: '两市成交额', val: m.amountText, sub: (m.amountDelta === null ? '量能 --' : '较昨日 ' + signPct(m.amountDelta)) + dd(m.totalAmount / 1e8, pm && pm.totalAmount / 1e8, ' 亿') }),
    kpi({ lab: '涨 / 跌家数', val: '<span class="up">' + m.up + '</span> / <span class="down">' + m.down + '</span>', sub: '平 ' + m.flat + ' · 覆盖 ' + m.scanned, bar: '<i style="width:' + upShare.toFixed(0) + '%;background:var(--up)"></i><i style="width:' + (100 - upShare).toFixed(0) + '%;background:var(--down)"></i>' }),
    kpi({ lab: '涨停 / 跌停', val: '<span class="up">' + m.limitUp + '</span> / <span class="down">' + m.limitDown + '</span>', sub: '昨日涨停 ' + p.prevZtCount + ' 家' + dd(m.limitUp, pm?.limitUp, ' 家') }),
    kpi({ lab: '炸板 / 大面', val: '<span class="warn" style="color:var(--warn)">' + m.zhaban + '</span> / ' + m.bigLoss, sub: '大面 = 跌幅≥7% 家数' }),
    kpi({ lab: '最高连板 / 首板', val: m.maxStreak + ' 板 <small>/ ' + m.firstBoard + '</small>', sub: '晋级率 ' + nf(m.promoteRate, 1) + '%' + dd(m.maxStreak, pm?.maxStreak, ' 板') }),
    kpi({ lab: '昨日涨停溢价', val: signPct(m.premium), sub: '封板率 ' + nf(m.sealRate, 1) + '%', tone: cls(m.premium) }),
    kpi({ lab: '炸板率', val: nf(m.zbRate, 1) + '%', sub: '昨日 ' + nf(m.prevZbRate, 1) + '% · 封板率 ' + nf(m.sealRate, 1) + '%' + dd(m.zbRate, pm?.zbRate, 'pp', 1), tone: m.zbRate > 25 ? 'down' : '' }),
    kpi({ lab: '情绪温度 · 大盘', val: m.bigTemp, sub: '涨跌家数 + 指数涨幅', bar: tempBar(m.bigTemp, 'var(--info)') }),
    kpi({ lab: '情绪温度 · 短线', val: m.shortTemp, sub: '涨停 + 连板 + 封板 + 溢价' + dd(m.shortTemp, pm?.shortTemp), bar: tempBar(m.shortTemp, 'var(--accent)') }),
  ]
  $('#kpis').innerHTML = tiles.join('')
}

/* ---------- 题材梯队 ---------- */
function renderThemes(p) {
  if (!p.themes?.length) return ($('#themes').innerHTML = '<div class="empty">暂无题材数据</div>')
  const rows = p.themes.map((t) => {
    const lead = t.leader ? t.leader.name + (t.leader.streak > 1 ? ' <span class="tag up">' + t.leader.streak + '板</span>' : '') : '--'
    return '<tr>' +
      '<td>' + t.name + '</td>' +
      '<td class="num"><span class="score"><i><b style="width:' + t.score + '%"></b></i>' + t.score + '</span></td>' +
      '<td class="num ' + cls(t.pct) + '">' + signPct(t.pct) + '</td>' +
      '<td class="num">' + (t.mainIn === null || t.mainIn === undefined ? '--' : money(t.mainIn)) + '</td>' +
      '<td class="num ' + (t.count > 0 ? 'up' : 'flat') + '">' + t.count + '</td>' +
      '<td>' + lead + '</td></tr>'
  }).join('')
  $('#themes').innerHTML = '<table><thead><tr><th>题材</th><th class="num">评分</th><th class="num">涨幅</th><th class="num">主力净流入</th><th class="num">涨停数</th><th>龙头</th></tr></thead><tbody>' + rows + '</tbody></table>'
}

/* ---------- 连板梯队 ---------- */
function renderLadder(p) {
  $('#promoteRate').textContent = nf(p.market.promoteRate, 1) + '%'
  if (!p.ladder?.length) return ($('#ladder').innerHTML = '<div class="empty">暂无连板数据</div>')
  $('#ladder').innerHTML = p.ladder.map((lv) => {
    const chips = lv.stocks.map((s) => '<span class="chip zt" title="封板 ' + s.time + ' · ' + (s.board || '') + '">' + s.name + '<span class="t">' + s.time.slice(0, 5) + '</span></span>').join('')
    const more = lv.count > lv.stocks.length ? '<span class="chip">+' + (lv.count - lv.stocks.length) + '</span>' : ''
    return '<div class="lv' + (lv.level >= 4 ? ' hot' : '') + '"><div class="badge">' + lv.level + '板 · ' + lv.count + '</div><div class="chips">' + chips + more + '</div></div>'
  }).join('')
}

/* ---------- 分时 SVG（含资金柱 / 买卖点） ---------- */
function chartSVG(h) {
  const rows = h.intraday?.rows || []
  if (rows.length < 2) return '<div class="empty">暂无分时数据</div>'
  const W = 520, H = 150, PL = 6, PR = 6, PT = 12, PB = 30
  const pre = h.intraday.preClose || rows[0].c
  const closes = rows.map((r) => r.c)
  const macd = rows.map((r) => r.a).filter((v) => v > 0)
  const lo = Math.min(...closes, ...macd), hi = Math.max(...closes, ...macd)
  const span = hi - lo || 1, pad = span * 0.1
  const flat = maxOf(closes, macd) - minOf(closes, macd) < Math.abs(closes[0] || 1) * 0.004
  const midY = PT + (H - PT - PB) / 2
  const y = (v) => (flat ? midY : PT + (H - PT - PB) * (1 - (v - lo + pad) / (span + 2 * pad)))
  const x = (i) => PL + (W - PL - PR) * (i / (rows.length - 1))
  const line = (key) => rows.map((r, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(r[key]).toFixed(1)).join(' ')
  const up = closes[closes.length - 1] >= pre
  const color = up ? 'var(--up)' : 'var(--down)'
  const showPre = pre >= lo - (hi - lo) * 0.5 && pre <= hi + (hi - lo) * 0.5
  const area = flat ? '' : 'M' + x(0) + ' ' + (H - PB) + ' ' + rows.map((r, i) => 'L' + x(i).toFixed(1) + ' ' + y(r.c).toFixed(1)).join(' ') + ' L' + x(rows.length - 1) + ' ' + (H - PB) + ' Z'
  const maxAmt = Math.max(...rows.map((r) => r.v || 0)) || 1
  const bars = rows.map((r, i) => {
    const bh = Math.max(1, Math.sqrt((r.v || 0) / maxAmt) * (PB - 6))
    const w = Math.max(1, (W - PL - PR) / rows.length - 0.6)
    const c = i > 0 && r.c >= rows[i - 1].c ? 'var(--up)' : 'var(--down)'
    return '<rect x="' + (x(i) - w / 2).toFixed(1) + '" y="' + (H - 3 - bh).toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + c + '" opacity=".45"/>'
  }).join('')
  const marks = (h.marks || []).map((mk) => {
    if (mk.i >= rows.length) return ''
    const cx = x(mk.i), cy = y(mk.price)
    const isBuy = mk.type === 'buy'
    return '<g><circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="3.2" fill="' + (isBuy ? 'var(--up)' : 'var(--down)') + '" stroke="var(--panel)" stroke-width="1"/>' +
      '<text x="' + cx.toFixed(1) + '" y="' + (cy - 6).toFixed(1) + '" font-size="8" fill="' + (isBuy ? 'var(--up)' : 'var(--down)') + '" text-anchor="middle">' + (isBuy ? 'B' : 'S') + '</text></g>'
  }).join('')
  const avgLine = macd.length ? '<path d="' + line('a') + '" fill="none" stroke="var(--accent)" stroke-width="1" stroke-dasharray="3 2" opacity=".9"/>' : ''
  return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
    '<defs><linearGradient id="g' + h.code + '" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="' + color + '" stop-opacity=".22"/><stop offset="100%" stop-color="' + color + '" stop-opacity="0"/></linearGradient></defs>' +
    (showPre ? '<line x1="' + PL + '" y1="' + y(pre).toFixed(1) + '" x2="' + (W - PR) + '" y2="' + y(pre).toFixed(1) + '" stroke="var(--line-2)" stroke-dasharray="4 3"/>' : '') +
    (area ? '<path d="' + area + '" fill="url(#g' + h.code + ')"/>' : '') +
    '<path d="' + line('c') + '" fill="none" stroke="' + color + '" stroke-width="1.5"/>' + avgLine +
    bars + marks + '</svg>'
}

/* ---------- 持仓 ---------- */
function renderHoldings(p) {
  if (!p.holdings?.length) return ($('#holdings').innerHTML = '<div class="empty">还没有持仓，点右上角「持仓配置」添加</div>')
  $('#holdings').innerHTML = p.holdings.map((h) => {
    const vc = h.verdict.includes('持有') ? 'hold' : h.verdict.includes('观察') ? 'wait' : 'cut'
    const cards = h.cards.map((c) => '<span class="cond' + (c.pass ? ' on' : '') + (c.prog >= 80 && !c.pass ? ' near' : '') + '" data-k="' + c.key.replace('₂', '2') + '" title="' + c.detail + ' · ' + (c.gap || '') + '">' + c.key + ' ' + c.label + '<i class="pg" style="width:' + (c.prog || 0) + '%"></i></span>').join('')
    const gapLine = h.cards.filter((c) => !c.pass && c.gap && c.gap !== '—').map((c) => c.key + ' ' + c.gap).join(' · ')
    const profitTone = h.profitPct > 0 ? 'up' : h.profitPct < 0 ? 'down' : ''
    return '<div class="hold" data-hold-code="' + h.code + '">' +
      '<div class="h-top"><div><span class="name">' + h.name + '</span><span class="code">' + h.code + '</span></div>' +
      '<div><span class="px ' + cls(h.pct) + '">' + nf(h.price, 2) + '</span> <span class="pct ' + cls(h.pct) + '">' + signPct(h.pct) + '</span></div></div>' +
      '<div class="stats">' +
      '<div class="stat"><div class="k">成本</div><div class="v">' + nf(h.cost, 2) + '</div></div>' +
      '<div class="stat"><div class="k">浮盈</div><div class="v ' + profitTone + '">' + signPct(h.profitPct) + ' · ' + money(h.profitAmt) + '</div></div>' +
      '<div class="stat"><div class="k">MA5</div><div class="v">' + nf(h.ma5, 2) + '</div></div>' +
      '<div class="stat"><div class="k">市值</div><div class="v">' + money(h.marketValue) + '</div></div></div>' +
      chartSVG(h) +
      '<div class="cards">' + cards + '<span class="verdict ' + vc + '">' + h.verdict + '</span></div>' +
      '<div class="cards"><button class="mini" data-log="buy" data-code="' + h.code + '" data-name="' + h.name + '" data-price="' + h.price + '">记一笔买入</button>' +
      '<button class="mini" data-log="sell" data-code="' + h.code + '" data-name="' + h.name + '" data-price="' + h.price + '">记一笔卖出</button>' +
      '<span class="hint">分时均价 ' + nf(h.intraday.rows.at(-1)?.a, 2) + ' · 买点/卖点 ' + (h.marks?.length || 0) + ' 个</span></div>' +
      (gapLine ? '<div class="hint gap-line">距达标：' + gapLine + '</div>' : '') +
      '</div>'
  }).join('')
}

/* ---------- 周期 ---------- */
/* ---------- 交易时段节奏 ---------- */
function renderPhases(p) {
  const list = p.phases || []
  if (!list.length) return ($('#phases').innerHTML = '<div class="empty">暂无数据</div>')
  $('#phases').innerHTML = list.map((x) => {
    const isPct = x.unit === '%'
    const v = isPct ? signPct(x.value) : x.value + '<small>' + x.unit + '</small>'
    const tone = isPct ? cls(x.value) : ''
    return '<div class="ph' + (x.active ? ' on' : '') + '">' +
      '<div class="ph-top"><span class="pl">' + x.label + '</span><span class="pt">' + x.time + '</span></div>' +
      '<div class="pv ' + tone + '">' + v + '</div>' +
      '<div class="pn">' + x.note + '</div></div>'
  }).join('')
}

/* ---------- 连板 50 强（题材筛选 + 持仓定位） ---------- */
function renderTop50(p) {
  const list = p.top50 || []
  if (!list.length) return ($('#top50').innerHTML = '<div class="empty">暂无涨停数据</div>')
  const bk = state.bucket
  const base = bk ? list.filter((s) => {
    const [h, m] = String(s.time || '00:00').split(':').map(Number)
    const hm = (h || 0) * 100 + (m || 0)
    return hm >= bk.lo && hm < bk.hi
  }) : list
  const counts = new Map()
  base.forEach((s) => { const b = s.board || '其他'; counts.set(b, (counts.get(b) || 0) + 1) })
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
  const cur = state.t50Filter || '全部'
  const chips = (bk ? ['<span class="fchip on bk" data-clear="1" title="点击取消时段筛选">时段 ' + bk.label + ' ✕</span>'] : [])
    .concat(['<span class="fchip' + (cur === '全部' ? ' on' : '') + '" data-filter="全部">全部 ' + base.length + '</span>'])
    .concat(top.map(([b, n]) => '<span class="fchip' + (cur === b ? ' on' : '') + '" data-filter="' + b + '">' + b + ' ' + n + '</span>'))
  const shown = cur === '全部' ? base : base.filter((s) => (s.board || '其他') === cur)
  const held = new Set((p.holdings || []).map((h) => h.code))
  const tiles = shown.map((s) => {
    const hot = s.streak >= 3
    const bd = s.streak > 1 ? s.streak + '板' : '首板'
    const isHeld = held.has(s.code)
    return '<div class="t50' + (hot ? ' hot' : '') + (isHeld ? ' held' : '') + '" data-code="' + s.code + '" title="' +
      (s.board || '') + ' · ' + signPct(s.pct) + (isHeld ? ' · 已持仓，点击定位到持仓卡' : '') + '">' +
      '<span class="rk">' + s.rank + '</span>' +
      '<span class="tn">' + s.name + (isHeld ? '<i class="held-dot"></i>' : '') + '</span>' +
      '<span class="bd">' + bd + '</span>' +
      '<span class="tt">' + s.time + '</span></div>'
  }).join('')
  $('#top50').innerHTML = '<div class="fbar">' + chips.join('') + '</div>' +
    (tiles ? '<div class="tgrid">' + tiles + '</div>' : '<div class="empty">' + (bk ? '该时段封板的股票不在连板 50 强内' : '该题材下的涨停不在前 50') + '</div>')
}

/* ---------- 下一时段倒计时 ---------- */
function fmtLeft(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0')
}
function renderNextEvent() {
  const ev = state.nextEvent
  const el = $('#nextev')
  if (!el || !ev) return
  const left = ev.ms - (Date.now() - (state.captureAt || Date.now()))
  el.innerHTML = left > 0
    ? '距 <b>' + ev.label + '</b>（' + ev.when + '）还有 <b class="mono">' + fmtLeft(left) + '</b>'
    : '<b>' + ev.label + '</b> ' + ev.when + ' · 数据刷新中…'
  if (left <= 0 && !state.reloadOnce) { state.reloadOnce = true; load(false) }
}

function renderPhase(p) {
  const order = [['ice', '冰点'], ['repair', '修复'], ['rise', '主升'], ['peak', '高潮'], ['ebb', '退潮']]
  const phaseName = p.phase.name.replace('期', '')
  $('#phase').innerHTML =
    '<div class="phase-top"><span class="phase-name">' + phaseName + '</span><span class="phase-desc">大盘 ' + p.market.bigTemp + ' · 短线 ' + p.market.shortTemp + '</span></div>' +
    '<div class="phase-bar">' + order.map(([k, n]) => '<div class="' + (k === p.phase.key ? 'on' : '') + '">' + n + '</div>').join('') + '</div>' +
    '<div class="checks">' + p.bias.checks.map((c) => '<div class="check' + (c.ok ? ' ok' : '') + '"><span class="dot"></span><span>' + c.text + '</span></div>').join('') + '</div>' +
    '<p class="hint" style="margin:8px 0 0">联动操作基调：' + p.bias.title + '</p>'
}

/* ---------- 六战法 ---------- */
function renderStrategies(p) {
  $('#strategies').innerHTML = p.strategies.map((s) => {
    const bools = s.conds.map((c) => '<i class="' + (c ? 'on' : '') + '"></i>').join('')
    return '<div class="srow' + (s.hit ? ' hit' : '') + '">' +
      '<div><div class="nm">' + s.name + '</div><div class="rule">' + s.rule + '</div><div class="nums">' + s.nums.join(' · ') + '</div></div>' +
      '<div class="bools">' + bools + '</div>' +
      '<div class="res' + (s.hit ? ' on' : '') + '">' + (s.hit ? '命中 ' + s.passed + '/' + s.total : s.passed + '/' + s.total) + '</div></div>'
  }).join('')
}

/* ---------- 时间轴 ---------- */
function renderTimeline(p) {
  if (!p.timeline?.length) return ($('#timeline').innerHTML = '<div class="empty">暂无涨停数据</div>')
  const max = Math.max(...p.timeline.map((t) => t.count), 1)
  $('#timeline').innerHTML = p.timeline.map((t) => {
    const chips = t.stocks.map((s) => '<span class="chip zt" title="' + s.time + '">' + s.name + '<span class="t">' + (s.streak > 1 ? s.streak + '板' : '首板') + '</span></span>').join('')
    const more = t.count > t.stocks.length ? '<span class="chip">+' + (t.count - t.stocks.length) + '</span>' : ''
    const h = Math.round(t.count / max * 46) + 4
    const sel = state.bucket && state.bucket.lo === t.lo
    return '<div class="row' + (sel ? ' sel' : '') + '" data-lo="' + t.lo + '" data-hi="' + t.hi + '" data-label="' + t.label + '" title="点击只看该时段封板的连板 50 强">' +
      '<div class="tk">' + t.label + '</div><div class="cnt">' + t.count +
      '<div class="bar-h" style="width:' + h + 'px;margin-top:2px"></div></div>' +
      '<div class="chips">' + (chips || '<span class="hint">—</span>') + more + '</div></div>'
  }).join('')
}

/* ---------- 日志 ---------- */
async function loadLogs() {
  try { state.logs = await (await fetch('/api/log')).json() } catch { state.logs = [] }
  renderLogs()
}
function renderLogs() {
  const el = $('#loglist')
  if (!state.logs.length) return (el.innerHTML = '<div class="empty">还没有记录。在持仓卡上点「记一笔」。</div>')
  el.innerHTML = state.logs.map((l) => '<div class="log"><div><span class="a ' + l.action + '">' + (l.action === 'buy' ? '买入' : '卖出') + '</span> ' +
    l.name + ' <span class="t">' + nf(l.price, 2) + '</span> <span class="hint">' + (l.note || '') + '</span></div>' +
    '<div class="t">' + (l.at || '').slice(5, 16) + '</div></div>').join('')
}
async function addLog(action, code, name, price, note = '') {
  await fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, code, name, price: Number(price), note }) })
  loadLogs()
}

/* ---------- 主渲染 ---------- */
function render() {
  const p = state.panel
  if (!p || p.error) {
    $('#subtitle').textContent = p?.error ? '数据异常：' + p.error : '数据加载中…'
    return
  }
  $('#subtitle').textContent = p.tradeDate + ' 收盘 · 抓取 ' + p.iso + ' · 东财 + 腾讯 · SSE 实时推送' +
    (state.compare && p.prev ? ' · 对比 ' + p.prev.tradeDate : '')
  syncCompare(p)
  const pill = $('#sessionPill')
  pill.textContent = p.session.label
  pill.className = 'pill' + (p.session.key === 'open' ? ' ok' : '')
  $('#stalePill').hidden = !p._stale
  renderKPIs(p); renderThemes(p); renderLadder(p); renderHoldings(p)
  renderTimeline(p); renderPhase(p); renderStrategies(p); renderTop50(p); renderPhases(p)
  state.nextEvent = p.nextEvent || null
  state.captureAt = Date.now()
  state.reloadOnce = false
  renderNextEvent()
  $('#notes').innerHTML = p.notes.map((n) => '<li>' + n + '</li>').join('')
}

/* ---------- 数据加载 ---------- */
async function load(force = false) {
  try {
    const r = await fetch('/api/panel' + (force ? '?force=1' : ''))
    state.panel = await r.json()
  } catch (e) {
    if (state.panel) state.panel._stale = true
    else state.panel = { error: e.message }
  }
  render()
}

/* ---------- 持仓弹窗 ---------- */
const CODES = []
function holdRow(h = {}) {
  const tr = document.createElement('tr')
  tr.innerHTML = '<td><input class="f-code" value="' + (h.code || '') + '" placeholder="000158"></td>' +
    '<td><input class="f-name" value="' + (h.name || '') + '" placeholder="自动"></td>' +
    '<td><input class="f-cost" type="number" step="0.01" value="' + (h.cost ?? '') + '"></td>' +
    '<td><input class="f-shares" type="number" step="100" value="' + (h.shares ?? '') + '"></td>' +
    '<td><button class="mini f-del">删除</button></td>'
  tr.querySelector('.f-del').onclick = () => tr.remove()
  return tr
}
function openHold() {
  const tb = $('#holdRows'); tb.innerHTML = ''
  const list = state.panel?.holdings?.length ? state.panel.holdings : []
  list.forEach((h) => tb.appendChild(holdRow(h)))
  $('#holdModal').hidden = false
}
async function saveHold() {
  const rows = [...document.querySelectorAll('#holdRows tr')]
  const holdings = []
  for (const tr of rows) {
    const code = tr.querySelector('.f-code').value.trim()
    if (!code) continue
    let name = tr.querySelector('.f-name').value.trim()
    const cost = parseFloat(tr.querySelector('.f-cost').value)
    const shares = parseFloat(tr.querySelector('.f-shares').value)
    if (!name) {
      try { const q = await (await fetch('/api/quote?code=' + code)).json(); name = q.name || code } catch { name = code }
    }
    holdings.push({ code, name, cost: isFinite(cost) ? cost : 0, shares: isFinite(shares) ? shares : 0, market: /^(6|9)/.test(code) ? 1 : 0 })
  }
  await fetch('/api/holdings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ holdings }) })
  $('#holdModal').hidden = true
  await load(true)
}

/* ---------- 事件 ---------- */
applyTheme(state.theme)
document.querySelectorAll('[data-theme-btn]').forEach((b) => b.onclick = () => applyTheme(b.dataset.themeBtn))
$('#refreshBtn').onclick = async () => { await load(true) }
function syncCompare(p) {
  const b = $('#cmpBtn')
  if (!b) return
  const has = !!(p || state.panel)?.prev
  b.disabled = !has
  b.classList.toggle('on', state.compare)
  b.textContent = state.compare ? '对比昨日 ✓' : '对比昨日'
  b.title = has ? '与 ' + state.panel.prev.tradeDate + ' 的快照对比' : '暂无上一交易日快照（服务运行当天起每天存一份）'
}
$('#cmpBtn').onclick = () => { state.compare = !state.compare; render() }
$('#holdBtn').onclick = openHold
$('#holdClose').onclick = () => ($('#holdModal').hidden = true)
$('#holdAdd').onclick = () => $('#holdRows').appendChild(holdRow({}))
$('#holdSave').onclick = saveHold
$('#clearLog').onclick = async () => {
  if (!confirm('清空本地操作记录？')) return
  for (const l of state.logs) { /* 服务端仅支持追加，这里重建空数组 */ }
  await fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'clear' }) })
  state.logs = []; renderLogs()
}
document.addEventListener('click', (e) => {
  const f = e.target.closest('.fchip')
  if (f) {
    if (f.dataset.clear) { state.bucket = null; renderTimeline(state.panel); renderTop50(state.panel); return }
    state.t50Filter = f.dataset.filter
    renderTop50(state.panel)
    return
  }
  const tr = e.target.closest('#timeline .row[data-lo]')
  if (tr) {
    const lo = Number(tr.dataset.lo), hi = Number(tr.dataset.hi)
    state.bucket = (state.bucket && state.bucket.lo === lo) ? null : { lo, hi, label: tr.dataset.label }
    state.t50Filter = '全部'
    renderTimeline(state.panel)
    renderTop50(state.panel)
    return
  }
  const t50 = e.target.closest('.t50')
  if (t50) {
    const card = document.querySelector('.hold[data-hold-code="' + t50.dataset.code + '"]')
    if (!card) return
    card.scrollIntoView({ behavior: 'smooth', block: 'center' })
    card.classList.remove('flash')
    void card.offsetWidth
    card.classList.add('flash')
    return
  }
  const t = e.target.closest('[data-log]')
  if (!t) return
  const note = prompt('备注（可留空）：', '') || ''
  addLog(t.dataset.log, t.dataset.code, t.dataset.name, t.dataset.price, note)
})

/* ---------- SSE 推送（失败自动退回轮询） ---------- */
function startStream() {
  if (state.stream || !('EventSource' in window)) return
  try { state.stream = new EventSource('/api/stream') } catch { return }
  state.stream.addEventListener('panel', (ev) => {
    try {
      state.panel = JSON.parse(ev.data)
      state.streamOk = true
      render()
    } catch {}
  })
  state.stream.onerror = () => {
    state.streamOk = false
    if (state.stream && state.stream.readyState === EventSource.CLOSED) {
      state.stream = null
      setTimeout(startStream, 6000)
    }
  }
}

setInterval(() => {
  const age = Math.max(0, Math.round((Date.now() - (state.captureAt || Date.now())) / 1000))
  $('#countdown').textContent = age
  const label = $('#syncState')
  if (label) label.textContent = state.streamOk ? '推送' : '轮询'
  renderNextEvent()
  if (age > 30) load(false)
}, 1000)

load(true).then(() => { startStream(); loadLogs() })
