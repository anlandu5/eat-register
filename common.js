const $ = (id) => document.getElementById(id)
const node = (tag, text, cls) => {
  const n = document.createElement(tag)
  if (text != null) n.textContent = text
  if (cls) n.className = cls
  return n
}
const button = (label, fn, cls) => {
  const b = node('button', label, cls)
  b.type = 'button'
  b.onclick = fn
  return b
}
async function api(path, data) {
  const r = await fetch(path, {
    method: data ? 'POST' : 'GET',
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(18000),
  })
  const j = await r.json()
  if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status })
  return j
}
const message = (e) => (e.status ? e.message : '暂时无法连接，请稍后重试')
const hour = 3600000
let skew = 0
const now = () => Date.now() + skew
const clock = (t) => new Date(t + 8 * hour).toISOString().slice(11, 19)
function tick() {
  $('clock').textContent = '北京时间 ' + clock(now())
}
tick()
setInterval(tick, 1000)
function beijingDate(ms) {
  return new Date(ms + 8 * hour).toISOString().slice(0, 10)
}
function calendarLabel(date, withYear) {
  const [year, month, day] = date.split('-')
  return (withYear ? year + '年' : '') + Number(month) + '月' + Number(day) + '日'
}
function windowText(when, base = now()) {
  if (!when) return '已移除'
  const start = when - 8 * hour
  const end = when - hour
  const first = beijingDate(start)
  const last = beijingDate(end)
  const year = beijingDate(base).slice(0, 4)
  const showYear = first.slice(0, 4) !== year || last.slice(0, 4) !== year
  const left = calendarLabel(first, showYear) + ' ' + clock(start).slice(0, 5)
  const right = (first === last ? '' : calendarLabel(last, showYear) + ' ') + clock(end).slice(0, 5)
  return left + ' – ' + right
}
const title = (c) => '第 ' + c.number + ' 棵' + (c.grower ? ' · ' + c.grower : '')
const info = (c) => [c.region, c.team].filter(Boolean).join(' · ')
const statusText = (r) =>
  '申请 ' +
  (r.confirmed + r.waiting) +
  ' 份 · 已确认 ' +
  r.confirmed +
  ' 份' +
  (r.waiting ? ' · 排队中 ' + r.waiting + ' 份' : '')
const queueNote = '排队中的份数暂未分到。有人退出或增加名额时，按顺序自动递补。'
function estimate(n, free, waiting) {
  const take = Math.min(n, free)
  if (!take)
    return '名额已满，本次 ' + n + ' 份需排队。' + (waiting ? '前面已有 ' + waiting + ' 份。' : '')
  if (take === n) return '还有 ' + free + ' 份可选，预计可确认 ' + n + ' 份。'
  return '预计可确认 ' + take + ' 份，另有 ' + (n - take) + ' 份需要排队。'
}
const available = (c) => c.capacity - c.confirmed
const eta = (c) =>
  c.active
    ? '预计上菜 ' +
      windowText(c.when) +
      (now() > c.when - hour ? '（预计时段已过）' : now() >= c.when - 8 * hour ? '（时段内）' : '')
    : '已截止'
let catalog = [],
  rows = []
function apply(data) {
  skew = data.now - Date.now()
  tick()
  catalog = data.crops
  rows = data.items
}
const opensText = (c) => (!c.active ? '已截止' : c.open ? '已开放' : '未开放')
function opensTime(c, base = now()) {
  if (c.open || !c.opens || !c.active) return ''
  const day = beijingDate(c.opens)
  const showYear = day.slice(0, 4) !== beijingDate(base).slice(0, 4)
  return calendarLabel(day, showYear) + ' ' + clock(c.opens) + ' 开放'
}

const priceValue = (s) => {
  const input = s.trim()
  if (!input) return null
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(input))
    throw Object.assign(new Error('价格请填写非负金额，最多 6 位整数、2 位小数'), { status: 400 })
  const [whole, part = ''] = input.split('.')
  return Number(whole) * 100 + Number(part.padEnd(2, '0'))
}
const money = (cents) => '¥' + Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0')
const hasPrice = (c) => Number.isSafeInteger(c?.priceCents) && c.priceCents >= 0
const unitPrice = (c) =>
  hasPrice(c) ? (c.priceCents === 0 ? '免费 · ' : '') + money(c.priceCents) + '/份' : ''
function predictedCount(c, n, existing) {
  if (existing && existing.crop === c.key) {
    const extra = Math.max(0, n - existing.quantity)
    return Math.min(n, existing.confirmed + Math.min(extra, available(c)))
  }
  return Math.min(n, available(c))
}
function totalText(c, count, estimated) {
  if (!hasPrice(c)) return ''
  return (
    (estimated ? '预计合计 ' : '按当前单价合计 ') +
    money(c.priceCents * count) +
    '（' +
    count +
    ' 份 × ' +
    money(c.priceCents) +
    '）'
  )
}

function servingTime(c) {
  const badge = node('span', null, 'servingTime')
  if (!c.active) {
    badge.textContent = '已截止'
    return badge
  }
  const text = eta(c)
  badge.append(
    node('span', '预计上菜', 'timeLabel'),
    node('strong', text.slice('预计上菜 '.length))
  )
  return badge
}
