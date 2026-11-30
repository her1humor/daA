// 盘面联动 · 情绪周期仪表盘 —— 零依赖后端（Node 18+）
// 数据源：东方财富 push2 / push2ex 公开行情接口 + 腾讯日K；全部只读，本地运行。
import http from 'node:http'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const WEB = path.join(ROOT, 'web')
const CFG = path.join(ROOT, 'config')
const PORT = Number(process.env.PANEL_PORT || 8137)

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const HDR = { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' }

/* ---------------- 基础工具 ---------------- */
async function getJson(url, timeout = 15000) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeout)
  try {
    const r = await fetch(url, { headers: HDR, signal: ac.signal })
    const txt = await r.text()
    try { return JSON.parse(txt) } catch { throw new Error('非 JSON 响应: ' + txt.slice(0, 80)) }
  } finally { clearTimeout(timer) }
}

const cache = new Map()
async function cached(key, ttl, fn) {
  const hit = cache.get(key)
  const now = Date.now()
  if (hit && now - hit.at < ttl) return hit.v
  try {
    const v = await fn()
    cache.set(key, { v, at: now })
    return v
  } catch (e) {
    if (hit) return hit.v // 失败时退回上一次快照
    throw e
  }
}

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const r1 = (v) => (num(v) === null ? null : Math.round(v * 10) / 10)
const r2 = (v) => (num(v) === null ? null : Math.round(v * 100) / 100)
const pad2 = (n) => String(n).padStart(2, '0')
const fmtTime = (fbt) => {
  if (!fbt && fbt !== 0) return '--'
  const s = String(fbt).padStart(6, '0')
  return s.slice(0, 2) + ':' + s.slice(2, 4) + ':' + s.slice(4, 6)
}
const secid = (code, market) => (market === 1 || /^(6|9)/.test(code) ? '1.' : '0.') + code
const money = (v) => (num(v) === null ? '--' : v >= 1e12 ? (v / 1e12).toFixed(2) + '万亿' : v >= 1e8 ? (v / 1e8).toFixed(0) + '亿' : (v / 1e4).toFixed(0) + '万')

/* ---------------- 快慢分层 TTL 与 SSE 推送 ---------------- */
const TTL = { index: 6000, sectors: 60000, breadth: 60000, trend: 10000, panel: 6000 }

/* ---------------- 行情快照 ---------------- */
const INDEX_IDS = '1.000001,0.399001,0.399006,1.000688,0.399005'
async function fetchIndexes() {
  return cached('idx', TTL.index, async () => {
    const j = await getJson('https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&secids=' + INDEX_IDS +
      '&fields=f2,f3,f4,f5,f6,f12,f14,f15,f16,f17,f18')
    const rows = j.data?.diff || []
    const obj = {}
    for (const r of rows) obj[r.f12] = { code: r.f12, name: r.f14, price: num(r.f2), pct: num(r.f3), amount: num(r.f6) }
    return obj
  })
}

/* 指数日K（含成交额），用于 5 日均额与交易日历 */
async function fetchIndexKline(code, market) {
  const key = 'ik_' + code
  return cached(key, 60000, async () => {
    const beg = ymd(Date.now() - 40 * 864e5, '')
    const j = await getJson('https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + secid(code, market) +
      '&ut=fa5fd1943c7b386f172d6893dbfba10b&klt=101&fqt=1&beg=' + beg + '&end=20500101' +
      '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f56,f57')
    return (j.data?.klines || []).map((line) => {
      const p = line.split(',')
      return { date: p[0], close: num(+p[2]), vol: num(+p[3]), amount: num(+p[4]) }
    })
  })
}

/* ---------------- 涨停/炸板/跌停 池 ---------------- */
async function fetchPool(kind, date) {
  const endpoints = {
    zt: { url: 'getTopicZTPool', sort: 'fbt%3Aasc', size: 200 },
    zb: { url: 'getTopicZBPool', sort: 'fbt%3Aasc', size: 200 },
    dt: { url: 'getTopicDTPool', sort: 'fund%3Aasc', size: 100 },
  }
  const ep = endpoints[kind]
  const key = kind + '_' + date
  return cached(key, 20000, async () => {
    let out = [], page = 0, total = null
    while (page < 6) {
      const j = await getJson('https://push2ex.eastmoney.com/' + ep.url +
        '?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=' + page +
        '&pagesize=' + ep.size + '&sort=' + ep.sort + '&date=' + date)
      const d = j.data
      if (!d) break
      total = d.tc
      out = out.concat(d.pool || [])
      if (out.length >= (d.tc || 0) || (d.pool || []).length < ep.size) break
      page++
    }
    return { date, total: total ?? out.length, items: out }
  })
}

/* ---------------- 板块排行 ---------------- */
async function fetchSectors() {
  return cached('sectors', TTL.sectors, async () => {
    // 行业板块共 400 个（细分三级），pz 上限 100，必须分页，否则「汽车零部件」这类板块拿不到
    const rows = []
    for (let pn = 1; pn <= 4; pn++) {
      const j = await getJson('https://push2.eastmoney.com/api/qt/clist/get?pn=' + pn + '&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m%3A90%2Bt%3A2' +
        '&fields=f12,f14,f3,f62,f104,f105,f128,f136,f140,f141')
      const diff = j.data?.diff || []
      rows.push(...diff)
      if (diff.length < 100) break
    }
    return rows.map((r) => ({
      code: r.f12, name: r.f14, pct: num(r.f3), mainIn: num(r.f62), up: num(r.f104), down: num(r.f105),
      leader: r.f128, leaderCode: r.f140, leaderPct: num(r.f136),
    }))
  })
}

/* ---------------- 全市场宽度（分页扫描，缓存 90s） ---------------- */
async function fetchBreadth() {
  return cached('breadth', TTL.breadth, async () => {
    const FS = 'fs=m%3A0%2Bt%3A6%2Cm%3A0%2Bt%3A80%2Cm%3A1%2Bt%3A2%2Cm%3A1%2Bt%3A23'
    const first = await getJson('https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&' + FS + '&fields=f2,f3,f12,f14')
    const total = first.data?.total || 0
    const pages = Math.min(70, Math.ceil(total / 100))
    const rows = (first.data?.diff || []).slice()
    const tasks = []
    for (let p = 2; p <= pages; p++) tasks.push(p)
    let cursor = 0
    const worker = async () => {
      while (cursor < tasks.length) {
        const p = tasks[cursor++]
        try {
          const j = await getJson('https://push2.eastmoney.com/api/qt/clist/get?pn=' + p + '&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&' + FS + '&fields=f2,f3,f12,f14')
          if (j.data?.diff) rows.push(...j.data.diff)
        } catch { /* 单页失败忽略 */ }
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker))
    let up = 0, down = 0, flat = 0, limitUp = 0, limitDown = 0, bigLoss = 0, bigGain = 0, valid = 0
    for (const r of rows) {
      const pct = num(r.f3)
      if (pct === null) continue
      valid++
      if (pct > 0.01) up++
      else if (pct < -0.01) down++
      else flat++
      if (pct >= 9.8) limitUp++
      if (pct <= -9.8) limitDown++
      if (pct <= -7) bigLoss++
      if (pct >= 7) bigGain++
    }
    return { total: valid, up, down, flat, limitUp, limitDown, bigLoss, bigGain, scanned: rows.length }
  })
}

/* ---------------- 批量报价 ---------------- */
async function fetchQuotes(codes) {
  // codes: ['1.600519', '0.000158']
  if (!codes.length) return {}
  const uniq = [...new Set(codes)]
  const chunks = []
  for (let i = 0; i < uniq.length; i += 60) chunks.push(uniq.slice(i, i + 60))
  const out = {}
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const j = await getJson('https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&secids=' + chunk.join(',') +
        '&fields=f2,f3,f4,f5,f6,f8,f10,f12,f13,f14,f15,f16,f17,f18,f20')
      for (const r of j.data?.diff || []) {
        out[r.f12] = {
          code: r.f12, name: r.f14, price: num(r.f2), pct: num(r.f3), amount: num(r.f6),
          high: num(r.f15), low: num(r.f16), open: num(r.f17), preClose: num(r.f18),
          turnover: num(r.f8), volRatio: num(r.f10), mktCap: num(r.f20),
        }
      }
    } catch { /* 忽略单批失败 */ }
  }))
  return out
}

/* ---------------- 分时 & 日K ---------------- */
async function fetchTrend(code, market) {
  const key = 'tr_' + code
  return cached(key, TTL.trend, async () => {
    const j = await getJson('https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=' + secid(code, market) +
      '&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=1')
    const d = j.data || {}
    const rows = (d.trends || []).map((line) => {
      const p = line.split(',')
      return { t: p[0].slice(11, 16), open: +p[1], close: +p[2], high: +p[3], low: +p[4], vol: +p[5], amount: +p[6], avg: +p[7] }
    })
    return { code: d.code || code, name: d.name, preClose: num(d.preClose), rows }
  })
}

async function fetchDaily(code, market) {
  const key = 'dk_' + code
  return cached(key, 120000, async () => {
    const pfx = (market === 1 || /^(6|9)/.test(code) ? 'sh' : 'sz') + code
    const j = await getJson('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + pfx + ',day,,,30,qfq')
    const d = j.data?.[pfx] || {}
    const arr = d.qfqday || d.day || []
    return arr.map((r) => ({ date: r[0], open: +r[1], close: +r[2], high: +r[3], low: +r[4], vol: +r[5] }))
  })
}

/* ---------------- 日期 ---------------- */
function ymd(ms, sep = '-') {
  const d = new Date(ms)
  return d.getFullYear() + sep + pad2(d.getMonth() + 1) + sep + pad2(d.getDate())
}
function beijingNow() {
  const now = new Date()
  const bj = new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60000)
  return { d: bj, iso: ymd(bj.getTime()) + ' ' + pad2(bj.getHours()) + ':' + pad2(bj.getMinutes()) + ':' + pad2(bj.getSeconds()) }
}
function sessionState(bj) {
  const m = bj.getHours() * 60 + bj.getMinutes()
  const wd = bj.getDay()
  if (wd === 0 || wd === 6) return { key: 'closed', label: '休市' }
  if (m < 565) return { key: 'pre', label: '盘前' }
  if (m < 690) return { key: 'open', label: '交易中' }
  if (m < 780) return { key: 'lunch', label: '午间休市' }
  if (m < 900) return { key: 'open', label: '交易中' }
  return { key: 'closed', label: '已收盘' }
}

/* ---------------- 持仓配置 ---------------- */
const DEFAULT_HOLDINGS = [
  { code: '000158', market: 0, name: '常山北明', cost: 13.90, shares: 2000 },
  { code: '300750', market: 0, name: '宁德时代', cost: 198.50, shares: 300 },
]
async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(path.join(CFG, file), 'utf8')) } catch { return fallback }
}
async function writeJson(file, data) {
  await mkdir(CFG, { recursive: true })
  await writeFile(path.join(CFG, file), JSON.stringify(data, null, 2), 'utf8')
}

/* ---------------- 六战法条件 ---------------- */
function buildStrategies(ctx) {
  const { ztCount, zbRate, shortTemp, maxStreak, firstBoard, sealRate, promoteRate, premium, zbStocks, ztStocks, dtCount, bigTemp } = ctx
  const rows = [
    {
      name: '首板半路', rule: '涨停≥60 · 封板率≥70% · 短线温度≥55 · 最高连板≥3',
      conds: [ztCount >= 60, sealRate >= 0.7, shortTemp >= 55, maxStreak >= 3],
      nums: ['涨停 ' + ztCount, '封板率 ' + (sealRate * 100).toFixed(0) + '%', '短线 ' + shortTemp, '连板 ' + maxStreak + '板'],
      action: '轻仓试首板，破均价线就走',
    },
    {
      name: '弱转强', rule: '昨日炸板股今日 ≥3% 家数≥3 · 大盘温度≥50',
      conds: [zbStocks.yA3 >= 3, bigTemp >= 50],
      nums: ['昨日炸板今日>3% ' + zbStocks.yA3 + '家', '大盘 ' + bigTemp],
      action: '看昨日炸板今日高开走强的第一只',
    },
    {
      name: '反包', rule: '昨日炸板今日涨停≥1 · 涨停总数≥50',
      conds: [zbStocks.yZt >= 1, ztCount >= 50],
      nums: ['昨日炸板今涨停 ' + zbStocks.yZt + '家', '涨停 ' + ztCount],
      action: '反包只做低位、且大盘不破位',
    },
    {
      name: '打板', rule: '首板≥30 · 炸板率≤25% · 短线温度≥50',
      conds: [firstBoard >= 30, zbRate <= 0.25, shortTemp >= 50],
      nums: ['首板 ' + firstBoard, '炸板率 ' + (zbRate * 100).toFixed(0) + '%', '短线 ' + shortTemp],
      action: '打板只打板块龙头，不接加速板',
    },
    {
      name: '分歧低吸', rule: '最高连板≥4 · 炸板率≥25% · 大盘温度≥55',
      conds: [maxStreak >= 4, zbRate >= 0.25, bigTemp >= 55],
      nums: ['连板 ' + maxStreak + '板', '炸板率 ' + (zbRate * 100).toFixed(0) + '%', '大盘 ' + bigTemp],
      action: '低吸超预期个股，仓位≤3成',
    },
    {
      name: '空间板接力', rule: '最高连板 4~7板 · 晋级率≥50% · 跌停≤5',
      conds: [maxStreak >= 4 && maxStreak <= 7, promoteRate >= 0.5, dtCount <= 5],
      nums: ['连板 ' + maxStreak + '板', '晋级率 ' + (promoteRate * 100).toFixed(0) + '%', '跌停 ' + dtCount],
      action: '接力只做最高板的分歧板，别碰跟风',
    },
  ]
  return rows.map((r) => ({ ...r, hit: r.conds.every(Boolean), passed: r.conds.filter(Boolean).length, total: r.conds.length }))
}

/* ---------------- 主面板聚合 ---------------- */
let latestPanel = null
let latestPanelAt = 0
let building = null
let snapWriteAt = 0
const sseClients = new Set()
function broadcast(panel) {
  if (!sseClients.size) return
  const payload = 'event: panel\ndata: ' + JSON.stringify(panel) + '\n\n'
  for (const client of sseClients) {
    try { client.write(payload) } catch { sseClients.delete(client) }
  }
}

async function buildPanel() {
  const { d, iso } = beijingNow()
  const session = sessionState(d)

  const [idx, idxShK, idxSzK] = await Promise.all([
    fetchIndexes(), fetchIndexKline('000001', 1), fetchIndexKline('399001', 0),
  ])
  const sh = idx['000001'] || {}
  const sz = idx['399001'] || {}
  const cyb = idx['399006'] || {}
  const kc = idx['000688'] || {}

  // 交易日：以上证日K最后一天为准
  const dates = idxShK.map((k) => k.date)
  const lastTradeDate = dates[dates.length - 1] || ymd(Date.now())
  const prevTradeDate = dates[dates.length - 2] || lastTradeDate
  const dDate = lastTradeDate.replace(/-/g, '')
  const dPrev = prevTradeDate.replace(/-/g, '')

  const [zt, zbp, dt, sectors, breadth] = await Promise.all([
    fetchPool('zt', dDate), fetchPool('zb', dDate), fetchPool('dt', dDate),
    fetchSectors(), fetchBreadth(),
  ])
  const [ztPrev, zbPrev] = await Promise.all([fetchPool('zt', dPrev), fetchPool('zb', dPrev)])

  const ztItems = zt.items || []
  const zbItems = zbp.items || []
  const dtItems = dt.items || []
  const ztCount = zt.total || ztItems.length
  const zbCount = zbp.total || zbItems.length
  const dtCount = dt.total || dtItems.length
  const zbRate = ztCount + zbCount > 0 ? zbCount / (ztCount + zbCount) : 0
  const prevZbRate = (ztPrev.total + zbPrev.total) > 0 ? zbPrev.total / (ztPrev.total + zbPrev.total) : 0
  const sealRate = ztCount + zbCount > 0 ? ztCount / (ztCount + zbCount) : 0

  const maxStreak = ztItems.reduce((m, s) => Math.max(m, s.lbc || 1), 0)
  const firstBoard = ztItems.filter((s) => (s.lbc || 1) === 1).length
  const promoteCount = ztItems.filter((s) => (s.lbc || 1) >= 2).length
  const promoteRate = (ztPrev.total || 0) > 0 ? promoteCount / ztPrev.total : 0

  // 两市成交额 + 量能对比
  const totalAmount = (sh.amount || 0) + (sz.amount || 0)
  const amtHist = [...idxShK, ...idxSzK]
  const shAmt = idxShK.length >= 2 ? idxShK[idxShK.length - 1].amount : null
  const shAmtPrev = idxShK.length >= 2 ? idxShK[idxShK.length - 2].amount : null
  const amountDelta = shAmt && shAmtPrev ? shAmt / shAmtPrev - 1 : null

  // 昨日涨停今日溢价 / 昨日炸板今日表现
  const yZtCodes = (ztPrev.items || []).slice(0, 120).map((s) => secid(s.c, s.m))
  const yZbCodes = (zbPrev.items || []).slice(0, 120).map((s) => secid(s.c, s.m))
  const [yZtQ, yZbQ] = await Promise.all([fetchQuotes(yZtCodes), fetchQuotes(yZbCodes)])
  const yZtPcts = Object.values(yZtQ).map((q) => q.pct).filter((p) => p !== null && p !== undefined)
  const premium = yZtPcts.length ? yZtPcts.reduce((a, b) => a + b, 0) / yZtPcts.length : 0
  const yZb = Object.values(yZbQ)
  const yA3 = yZb.filter((q) => (q.pct || 0) >= 3).length
  const yZt2 = yZb.filter((q) => (q.pct || 0) >= 9.8).length

  // 情绪温度
  const breadthRatio = breadth.up + breadth.down > 0 ? (breadth.up - breadth.down) / (breadth.up + breadth.down) : 0
  const bigTemp = Math.round(clamp(50 + 30 * breadthRatio + 20 * clamp((sh.pct || 0) / 3, -1, 1), 0, 100))
  const shortTemp = Math.round(clamp(
    22 + 30 * Math.min(ztCount / 150, 1) + 12 * Math.min(maxStreak / 7, 1) +
    18 * Math.max(0, 1 - zbRate / 0.35) + 18 * clamp(premium / 3, 0, 1), 0, 100))

  // 周期定位
  let phase = '修复期', phaseKey = 'repair', phaseDesc = ''
  if (ztCount < 35 || bigTemp < 40) { phase = '冰点期'; phaseKey = 'ice'; phaseDesc = '涨停稀少，亏钱效应主导，等待首板与弱转强信号' }
  else if (zbRate > 0.32 && ztCount < (ztPrev.total || ztCount) * 0.75) { phase = '退潮期'; phaseKey = 'ebb'; phaseDesc = '炸板率抬升且涨停收缩，降低预期、快进快出' }
  else if (ztCount >= 80 && shortTemp >= 72) { phase = '高潮期'; phaseKey = 'peak'; phaseDesc = '情绪高位，接力溢价高但分歧风险大，落袋优先' }
  else if (ztCount >= 55 && maxStreak >= 4 && shortTemp >= 55) { phase = '主升期'; phaseKey = 'rise'; phaseDesc = '主升段，持股为主，回踩不破 MA5 不减仓' }
  else { phase = '修复期'; phaseKey = 'repair'; phaseDesc = '修复期，轻仓试错，优先首板与低吸' }

  // 题材梯队：板块涨幅 × 涨停家数 × 连板高度
  const hyMap = new Map()
  for (const s of ztItems) {
    const k = s.hybk || '其他'
    const cur = hyMap.get(k) || { count: 0, maxStreak: 0, leader: null }
    cur.count++
    if ((s.lbc || 1) > cur.maxStreak) { cur.maxStreak = s.lbc || 1; cur.leader = { code: s.c, name: s.n, streak: s.lbc || 1 } }
    hyMap.set(k, cur)
  }
  const norm = (s) => String(s || '').replace(/[ⅠⅡⅢ]/g, '').replace(/\s/g, '')
  // 板块名 → 涨停池行业名 的最近匹配：优先完全一致，其次最长公共前缀（≥2 字）
  const sectorByName = new Map(sectors.map((s) => [norm(s.name), s]))
  const findSector = (name) => {
    const n = norm(name)
    if (sectorByName.has(n)) return sectorByName.get(n)
    let best = null, bestLen = 1
    for (const s of sectors) {
      const sn = norm(s.name)
      let k = 0
      while (k < n.length && k < sn.length && n[k] === sn[k]) k++
      if (k > bestLen || (k === bestLen && k > 1 && (!best || sn.length < norm(best.name).length))) { best = s; bestLen = k }
    }
    return best
  }
  // 涨停池 hybk 会被东财截断成 8 字节（如「计算机设」「汽车零部」），
  // 命中板块后回填板块全名，保证显示完整。
  const fullName = (name, sec) => {
    const clean = String(name).replace(/[ⅠⅡⅢ]/g, '')
    if (!sec) return clean
    const sn = String(sec.name).replace(/[ⅠⅡⅢ]/g, '')
    let k = 0
    const a = norm(clean), b = norm(sn)
    while (k < a.length && k < b.length && a[k] === b[k]) k++
    return k >= 2 && b.length > a.length ? sn : clean
  }
  const themeScore = (pct, count, streak) =>
    Math.round(clamp(38 + 16 * Math.log10(1 + count) + Math.max(0, pct || 0) * 1.1 + (streak - 1) * 2.5, 0, 99))
  const themeMap = new Map()
  for (const [name, v] of hyMap) {
    const sec = findSector(name)
    const pct = sec ? r2(sec.pct) : null
    const display = fullName(name, sec)
    const score = themeScore(pct, v.count, v.maxStreak)
    themeMap.set(display, { name: display, pct, mainIn: sec ? sec.mainIn : null, count: v.count, maxStreak: v.maxStreak, leader: v.leader, score })
  }
  for (const sec of sectors.slice(0, 24)) {
    if (themeMap.size >= 14) break
    const nm = String(sec.name).replace(/[ⅠⅡⅢ]/g, '')
    if (themeMap.has(nm) || [...themeMap.values()].some((t) => norm(t.name) === norm(nm))) continue
    const score = themeScore(sec.pct, 0, 1)
    themeMap.set(nm, { name: nm, pct: r2(sec.pct), mainIn: sec.mainIn, count: 0, maxStreak: 0, leader: sec.leader ? { code: sec.leaderCode, name: sec.leader, streak: 0 } : null, score })
  }
  const themes = [...themeMap.values()].sort((a, b) => b.score - a.score).slice(0, 8)

  // 连板梯队
  const ladderMap = new Map()
  for (const s of ztItems) {
    const lv = s.lbc || 1
    if (!ladderMap.has(lv)) ladderMap.set(lv, [])
    ladderMap.get(lv).push({ code: s.c, name: s.n, pct: r2(s.zdp), time: fmtTime(s.fbt), zbc: s.zbc || 0, board: s.hybk })
  }
  const ladder = [...ladderMap.entries()].sort((a, b) => b[0] - a[0]).slice(0, 6)
    .map(([lv, arr]) => ({ level: lv, count: arr.length, stocks: arr.slice(0, 10) }))

  // 涨停时间轴
  const buckets = [
    { key: '09:15-09:25', label: '竞价', lo: 915, hi: 925 },
    { key: '09:25-09:45', label: '开盘抢筹', lo: 925, hi: 945 },
    { key: '09:45-10:15', label: '早盘', lo: 945, hi: 1015 },
    { key: '10:15-11:30', label: '上午', lo: 1015, hi: 1130 },
    { key: '13:00-14:00', label: '午后', lo: 1300, hi: 1400 },
    { key: '14:00-14:30', label: '尾盘前', lo: 1400, hi: 1430 },
    { key: '14:30-15:00', label: '尾盘', lo: 1430, hi: 1500 },
  ]
  const timeline = buckets.map((b) => {
    const items = ztItems.filter((s) => {
      const t = s.fbt
      if (!t) return false
      const hm = Math.floor(t / 100)
      return hm >= b.lo && hm < b.hi
    }).sort((a, b2) => a.fbt - b2.fbt)
    return { label: b.label, key: b.key, lo: b.lo, hi: b.hi, count: items.length, stocks: items.slice(0, 12).map((s) => ({ code: s.c, name: s.n, streak: s.lbc || 1, time: fmtTime(s.fbt) })) }
  })

  // 持仓
  // 交易时段节奏（盘前/竞价/早盘/盘中/尾盘/盘后）+ 连板 50 强
  const mins = (t) => { const [h, m] = String(t || '00:00').split(':').map(Number); return (h || 0) * 60 + (m || 0) }
  const wAuction = ztItems.filter((s) => mins(fmtTime(s.fbt)) < 570)
  const wOpen = ztItems.filter((s) => mins(fmtTime(s.fbt)) >= 570 && mins(fmtTime(s.fbt)) < 630)
  const wMid = ztItems.filter((s) => mins(fmtTime(s.fbt)) >= 630 && mins(fmtTime(s.fbt)) < 840)
  const wLate = ztItems.filter((s) => mins(fmtTime(s.fbt)) >= 840)
  const nowMin = d.getHours() * 60 + d.getMinutes()
  const wday = d.getDay()
  let activeKey = nowMin < 555 ? 'pre' : 'post'
  if (wday !== 0 && wday !== 6) {
    if (nowMin < 555) activeKey = 'pre'
    else if (nowMin < 570) activeKey = 'auction'
    else if (nowMin < 630) activeKey = 'open'
    else if (nowMin < 840) activeKey = 'mid'
    else if (nowMin < 900) activeKey = 'late'
    else activeKey = 'post'
  }
  const phases = [
    { key: 'pre', label: '盘前', time: '09:15 前', value: r2(premium), unit: '%', note: '昨日涨停今日溢价，预期锚' },
    { key: 'auction', label: '竞价', time: '09:15-09:25', value: wAuction.length, unit: '家', note: '竞价封板（含一字板）' },
    { key: 'open', label: '早盘', time: '09:30-10:30', value: wOpen.length, unit: '家', note: '抢筹最快的一小时' },
    { key: 'mid', label: '盘中', time: '10:30-14:00', value: wMid.length, unit: '家', note: '分歧转一致的主时段' },
    { key: 'late', label: '尾盘', time: '14:00-15:00', value: wLate.length, unit: '家', note: '尾盘封板定次日溢价' },
    { key: 'post', label: '盘后', time: '15:00 后', value: r2(sealRate * 100), unit: '%', note: '收盘封板率，次日预期' },
  ].map((p) => ({ ...p, active: p.key === activeKey }))

  const top50 = [...ztItems]
    .sort((a, b) => (b.lbc || 1) - (a.lbc || 1) || mins(fmtTime(a.fbt)) - mins(fmtTime(b.fbt)))
    .slice(0, 50)
    .map((s, i) => ({ rank: i + 1, code: s.c, name: s.n, streak: s.lbc || 1, time: fmtTime(s.fbt).slice(0, 5), board: fullName(s.hybk || '', findSector(s.hybk || '')), pct: r2(s.zdp) }))

  // 下一时段倒计时（盘中自动跳，收盘后指向下一交易日竞价）
  const marks = [[555, '竞价'], [570, '早盘'], [630, '盘中'], [840, '尾盘'], [900, '收盘']]
  let evtTarget = null
  let evtLabel = ''
  if (wday >= 1 && wday <= 5) {
    for (const [mm2, lb] of marks) {
      if (mm2 > nowMin) { evtTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(mm2 / 60), mm2 % 60, 0, 0); evtLabel = lb; break }
    }
  }
  if (!evtTarget) {
    const nd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 15, 0, 0)
    do { nd.setDate(nd.getDate() + 1) } while (nd.getDay() === 0 || nd.getDay() === 6)
    evtTarget = nd
    evtLabel = '竞价'
  }
  const dayDiff = Math.round((new Date(evtTarget.getFullYear(), evtTarget.getMonth(), evtTarget.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000)
  const wdNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const hhmm = pad2(evtTarget.getHours()) + ':' + pad2(evtTarget.getMinutes())
  const evtWhen = dayDiff === 0 ? '今日 ' + hhmm : dayDiff === 1 ? '明日 ' + hhmm : wdNames[evtTarget.getDay()] + ' ' + hhmm
  const nextEvent = { label: evtLabel, when: evtWhen, ms: Math.max(0, evtTarget.getTime() - d.getTime()) }

  const holdingsCfg = await readJson('holdings.json', DEFAULT_HOLDINGS)
  const holdCodes = holdingsCfg.map((h) => secid(h.code, h.market))
  const holdQ = await fetchQuotes(holdCodes)
  const holdings = await Promise.all(holdingsCfg.map(async (h) => {
    const q = holdQ[h.code] || {}
    const [trend, daily] = await Promise.all([fetchTrend(h.code, h.market), fetchDaily(h.code, h.market)])
    const closes = daily.map((k) => k.close).filter((v) => v > 0)
    const ma5 = closes.length >= 5 ? closes.slice(-5).reduce((a, b) => a + b, 0) / 5 : null
    const price = q.price ?? (trend.rows.at(-1)?.close ?? null)
    const pct = q.pct ?? (trend.preClose ? (price / trend.preClose - 1) * 100 : null)
    const profitPct = price !== null && h.cost ? (price / h.cost - 1) * 100 : null
    const profitAmt = price !== null && h.cost && h.shares ? (price - h.cost) * h.shares : null
    const marketValue = price !== null && h.shares ? price * h.shares : null
    const rows = trend.rows
    const avgLast = rows.at(-1)?.avg ?? null
    const lastClose = rows.at(-1)?.close ?? price
    // 条件卡（带 0~100 接近度 + 差多少达标）
    const limitPct = /^(30|68)/.test(h.code) ? 20 : 10
    const aboveAvg = avgLast > 0 && lastClose >= avgLast
    const pctVal = pct === null ? 0 : pct
    const cards = [
      { key: 'A', label: '强势', pass: pct !== null && pct >= 3 && aboveAvg,
        prog: Math.round(clamp(pctVal / 3 * 80 + (aboveAvg ? 20 : 0), 0, 100)),
        gap: pct === null ? '等待报价' : aboveAvg ? (pctVal >= 3 ? '涨幅与均价均达标' : '还差 ' + (3 - pctVal).toFixed(1) + '% 涨幅') : '低于分时均价 ' + ((1 - lastClose / avgLast) * 100).toFixed(1) + '%',
        detail: '涨幅≥3% 且 站上分时均价' },
      { key: 'B', label: '封板', pass: pct !== null && pct >= limitPct - 0.3 && q.high === q.price,
        prog: Math.round(clamp(pctVal / limitPct * 100, 0, 100)),
        gap: pct === null ? '等待报价' : pct >= limitPct - 0.3 ? (q.high === q.price ? '封板中' : '已开板') : '距涨停 ' + (limitPct - pctVal).toFixed(1) + '%',
        detail: '触及涨停价且未开板' },
      { key: 'C', label: '破位', pass: !!(ma5 && price !== null && price < ma5),
        prog: ma5 && price !== null ? (price < ma5 ? 100 : Math.round(clamp((1 - price / ma5) * 2000, 0, 99))) : 0,
        gap: ma5 && price !== null ? (price < ma5 ? '低于 MA5 ' + ((1 - price / ma5) * 100).toFixed(1) + '%' : '高于 MA5 ' + ((price / ma5 - 1) * 100).toFixed(1) + '%') : '无 MA5',
        detail: '现价跌破 MA5' },
      { key: 'C₂', label: '开板', pass: !!(q.high && q.price && trend.preClose && q.high >= trend.preClose * (1 + (limitPct - 0.4) / 100) && q.price < q.high),
        prog: q.high && trend.preClose ? ((q.high / trend.preClose - 1) * 100 >= limitPct - 0.4 ? (q.price < q.high ? 100 : 99) : Math.round(clamp((q.high / trend.preClose - 1) * 100 / limitPct * 100, 0, 99))) : 0,
        gap: q.high && trend.preClose ? ((q.high / trend.preClose - 1) * 100 >= limitPct - 0.4 ? (q.price < q.high ? '涨停后回落 ' + ((q.high - q.price) / q.high * 100).toFixed(1) + '%' : '封板未开板') : '最高距涨停 ' + (limitPct - (q.high / trend.preClose - 1) * 100).toFixed(1) + '%') : '—',
        detail: '盘中触及涨停价但现价回落' },
    ]
    // 买卖点：分时价与均价线的上下穿
    const marks = []
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1], cur = rows[i]
      if (prev.close <= prev.avg && cur.close > cur.avg) marks.push({ i, t: cur.t, type: 'buy', price: cur.close })
      if (prev.close >= prev.avg && cur.close < cur.avg) marks.push({ i, t: cur.t, type: 'sell', price: cur.close })
    }
    // 一字板/单边上涨没有均线穿越，补一个开盘后的首个买点
    if (!marks.length && price && trend.preClose && price > trend.preClose) {
      const i = rows.findIndex((r) => r.close > trend.preClose)
      if (i >= 0) marks.push({ i, t: rows[i].t, type: 'buy', price: rows[i].close })
    }
    let verdict = '观察'
    if (cards[3].pass) verdict = '减仓/离场'
    else if (cards[2].pass) verdict = '减仓'
    else if (cards[1].pass) verdict = '持有（封板）'
    else if (cards[0].pass) verdict = '持有'
    return {
      ...h, price: r2(price), pct: r2(pct), preClose: trend.preClose, ma5: r2(ma5),
      profitPct: r1(profitPct), profitAmt: profitAmt === null ? null : Math.round(profitAmt),
      marketValue: marketValue === null ? null : Math.round(marketValue),
      cards, verdict,
      intraday: { rows: rows.map((x) => ({ t: x.t, c: x.close, a: x.avg, v: x.amount })), preClose: trend.preClose },
      marks: marks.slice(-8),
    }
  }))

  const totalProfit = holdings.reduce((s, h) => s + (h.profitAmt || 0), 0)

  const ctx = {
    ztCount, zbRate, shortTemp, maxStreak, firstBoard, sealRate, promoteRate, premium,
    zbStocks: { yA3, yZt: yZt2 }, ztStocks: ztItems, dtCount, bigTemp,
  }
  const strategies = buildStrategies(ctx)

  const checks = [
    { ok: ztCount >= 50, text: '涨停 ' + ztCount + ' 家（≥50 为活跃）' },
    { ok: zbRate <= 0.25, text: '炸板率 ' + (zbRate * 100).toFixed(1) + '%（≤25% 为健康）' },
    { ok: premium > 0, text: '昨日涨停溢价 ' + premium.toFixed(2) + '%（>0 接力有钱赚）' },
    { ok: maxStreak >= 3, text: '最高连板 ' + maxStreak + ' 板（≥3 有空间）' },
    { ok: dtCount <= 8, text: '跌停 ' + dtCount + ' 家（≤8 亏钱效应可控）' },
  ]

  const panel = {
    ts: Date.now(), iso, session,
    tradeDate: lastTradeDate, prevTradeDate,
    index: {
      sh: { name: '上证指数', price: r2(sh.price), pct: r2(sh.pct) },
      sz: { name: '深证成指', price: r2(sz.price), pct: r2(sz.pct) },
      cyb: { name: '创业板指', price: r2(cyb.price), pct: r2(cyb.pct) },
      kc: { name: '科创50', price: r2(kc.price), pct: r2(kc.pct) },
      spark: idxShK.slice(-20).map((k) => k.close),
    },
    market: {
      totalAmount, amountText: money(totalAmount), amountDelta: r1(amountDelta === null ? null : amountDelta * 100),
      up: breadth.up, down: breadth.down, flat: breadth.flat, scanned: breadth.total,
      limitUp: ztCount, limitDown: dtCount, zhaban: zbCount, bigLoss: breadth.bigLoss, bigGain: breadth.bigGain,
      maxStreak, firstBoard, promoteRate: r1(promoteRate * 100), premium: r2(premium),
      zbRate: r1(zbRate * 100), prevZbRate: r1(prevZbRate * 100), sealRate: r1(sealRate * 100),
      bigTemp, shortTemp,
    },
    phase: { key: phaseKey, name: phase, desc: phaseDesc },
    bias: { title: phaseDesc, checks },
    themes, ladder, timeline, holdings, strategies, phases, top50, nextEvent,
    prevZtCount: ztPrev.total || 0,
    notes: [
      '行情数据：东方财富 push2 / push2ex 公开接口（指数、涨停/炸板/跌停池、板块），日K来自腾讯行情；均为只读公开数据。',
      '涨停数取「涨停池」口径，炸板率 = 炸板数 ÷（涨停数 + 炸板数）；大面 = 全市场跌幅 ≥7% 家数。',
      '情绪温度与周期为本地规则计算（涨跌家数、涨停数、连板高度、封板率、溢价加权），非官方指标。',
      '条件卡与六战法为「布尔条件比对」，只描述当下面貌，不构成任何投资建议。',
      'SSE 实时推送：服务端约 8 秒一轮（指数/报价/分时快变，板块 60 秒、全市场宽度 60 秒慢变）；非交易时段展示最近一个交易日收盘数据。',
    ],
  }

  // 历史快照：data/YYYYMMDD.json，每天一份收盘快照；有上一交易日快照时输出 panel.prev 供「对比昨日」
  try {
    const dataDir = path.join(ROOT, 'data')
    await mkdir(dataDir, { recursive: true })
    const snap = {
      tradeDate: lastTradeDate, savedAt: iso,
      market: panel.market, phase: panel.phase,
      index: { sh: panel.index.sh.pct, sz: panel.index.sz.pct },
    }
    if (Date.now() - snapWriteAt > 30000) {
      await writeFile(path.join(dataDir, lastTradeDate.replace(/-/g, '') + '.json'), JSON.stringify(snap))
      snapWriteAt = Date.now()
    }
    const raw = await readFile(path.join(dataDir, prevTradeDate.replace(/-/g, '') + '.json'), 'utf8')
    const ps = JSON.parse(raw)
    panel.prev = { tradeDate: ps.tradeDate, market: ps.market, phase: ps.phase, index: ps.index }
  } catch { panel.prev = null }

  return panel
}

async function getPanel(force = false) {
  if (!force && latestPanel && Date.now() - latestPanelAt < TTL.panel) return latestPanel
  if (building) return building
  building = (async () => {
    try {
      latestPanel = await buildPanel()
      latestPanelAt = Date.now()
      latestPanel._stale = false
      broadcast(latestPanel)
    } catch (e) {
      console.error('[panel] 构建失败:', e.message)
      if (latestPanel) { latestPanel._stale = true; latestPanel._error = e.message }
      else latestPanel = { error: e.message, ts: Date.now() }
    } finally { building = null }
    return latestPanel
  })()
  return building
}

/* ---------------- HTTP ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' }

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(body)
}
async function body(req) {
  let data = ''
  for await (const chunk of req) data += chunk
  try { return JSON.parse(data || '{}') } catch { return {} }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  try {
    if (url.pathname === '/api/panel') {
      const p = await getPanel(url.searchParams.get('force') === '1')
      return send(res, 200, JSON.stringify(p))
    }
    if (url.pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write('retry: 4000\n\n')
      const first = latestPanel && !latestPanel.error ? latestPanel : await getPanel(false)
      res.write('event: panel\ndata: ' + JSON.stringify(first) + '\n\n')
      sseClients.add(res)
      const hb = setInterval(() => {
        try { res.write(': ping\n\n') } catch { sseClients.delete(res) }
      }, 15000)
      req.on('close', () => { clearInterval(hb); sseClients.delete(res) })
      return
    }
    if (url.pathname === '/api/holdings') {
      if (req.method === 'POST') {
        const b = await body(req)
        const list = Array.isArray(b.holdings) ? b.holdings.filter((h) => h.code && h.cost && h.shares) : []
        await writeJson('holdings.json', list)
        latestPanel = null
        return send(res, 200, JSON.stringify({ ok: true, count: list.length }))
      }
      return send(res, 200, JSON.stringify(await readJson('holdings.json', DEFAULT_HOLDINGS)))
    }
    if (url.pathname === '/api/log') {
      if (req.method === 'POST') {
        const b = await body(req)
        const logs = await readJson('actions.json', [])
        logs.unshift({ ...b, ts: Date.now(), at: beijingNow().iso })
        await writeJson('actions.json', logs.slice(0, 200))
        return send(res, 200, JSON.stringify({ ok: true }))
      }
      return send(res, 200, JSON.stringify(await readJson('actions.json', [])))
    }
    if (url.pathname === '/api/quote') {
      const code = url.searchParams.get('code')
      const m = /^(6|9)/.test(code) ? 1 : 0
      const q = await fetchQuotes([secid(code, m)])
      return send(res, 200, JSON.stringify(q[code] || {}))
    }
    // 静态资源
    let file = url.pathname === '/' ? '/index.html' : url.pathname
    const full = path.join(WEB, path.normalize(file).replace(/^([/\\])+/, ''))
    if (!full.startsWith(WEB)) return send(res, 403, '{"error":"forbidden"}')
    try {
      const buf = await readFile(full)
      return send(res, 200, buf, MIME[path.extname(full)] || 'application/octet-stream')
    } catch {
      return send(res, 404, '{"error":"not found"}')
    }
  } catch (e) {
    console.error('[http]', e.message)
    return send(res, 500, JSON.stringify({ error: e.message }))
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log('盘面联动仪表盘: http://127.0.0.1:' + PORT)
  getPanel(true).then((p) => console.log('[warmup] ' + (p.error ? '失败 ' + p.error : '完成 交易日 ' + p.tradeDate)))
})
setInterval(() => { getPanel(true).catch(() => {}) }, 8000)
