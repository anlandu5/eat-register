import assert from 'node:assert/strict'
import { local, harvest } from './preview.mjs'
import fs from 'node:fs'
import vm from 'node:vm'
const code = crypto.randomUUID(),
  password = crypto.randomUUID()
const { source, target, send, linked } = local(code, password)
let cookie = '',
  client = '192.0.2.10'
async function call(path, body, status = 200) {
  const r = await send(
    new Request(
      'https://preview.invalid' + path,
      body
        ? {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Cookie: cookie,
              'CF-Connecting-IP': client,
            },
            body: JSON.stringify(body),
          }
        : {}
    )
  )
  assert.equal(
    r.status,
    status,
    path +
      ': ' +
      (await r
        .clone()
        .text()
        .then((s) => (r.status === status ? '' : s.slice(0, 60))))
  )
  if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
  return r.json()
}
const home = await (await send(new Request('https://preview.invalid/'))).text()
assert(!/管理后台|\/admin|按日期|吃几号/.test(home))
assert(home.includes('hidden data-peer-link'))
const linkedPreview = local(code, password, 'https://harvest.example.org/')
const linkedHome = await (await linkedPreview.send(new Request('https://preview.invalid/'))).text()
assert(linkedHome.includes('href="https://harvest.example.org/"'))
linkedPreview.source.close()
linkedPreview.target.close()
const api = await call('/meals'),
  [one, two] = api.crops
assert.equal(api.crops.length, 8)
const checkRanks = (data) => {
  const live = data.crops.filter((c) => c.active)
  assert.deepEqual(
    live.map((c) => c.number),
    live.map((_, i) => i + 1)
  )
  assert(live.every((c, i) => !i || c.when >= live[i - 1].when))
  assert(
    data.items.every((r) => data.crops.some((c) => c.key === r.crop && c.number === r.crop_number))
  )
}
checkRanks(api)
const ID = source
  .prepare('SELECT id FROM harvests ORDER BY harvest_time,id LIMIT 1 OFFSET 1')
  .get().id
assert.notEqual(ID, one.number)
assert.equal(one.when, two.when)
assert.notEqual(one.key, two.key)
assert(api.crops.every((c) => c.active && c.capacity === 9))
const wx = 'wx_private_' + crypto.randomUUID()
const owner = () =>
  crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')
const form = {
  token: owner(),
  nickname: '小葵',
  wechat: wx,
  crop: one.key,
  quantity: 8,
  code,
  id: crypto.randomUUID(),
}
const order = (quantity, crop = one.key) => ({
  ...form,
  token: owner(),
  quantity,
  crop,
  id: crypto.randomUUID(),
})
await call('/submit', { ...form, quantity: 1.5 }, 400)
await call('/submit', { ...form, quantity: 0 }, 400)
await call('/submit', { ...form, quantity: 10000 }, 400)
await call('/submit', { ...form, nickname: '用户 ' + wx }, 400)
await call('/submit', { ...form, crop: 'a'.repeat(64) }, 409)
await call('/submit', { ...form, code: 'invalid' }, 403)
assert(api.crops.every((c) => !c.open && c.opens === null))
await call('/submit', form, 409)
const setLimit = (capacity, expected = 200, opens = 0, crop = one.key) =>
  call('/admin/limit', { crop, capacity, opens }, expected)
await setLimit(2, 401)
await call('/admin/login', { password })
assert(api.crops.every((c) => c.priceCents === null))
const changePrice = (priceCents, status = 200) =>
  call('/admin/limit', { crop: one.key, capacity: 9, opens: 0, priceCents }, status)
for (const p of [-1, 0.01, '99', 100000000]) await changePrice(p, 400)
await changePrice(0)
assert.equal((await call('/meals')).crops[0].priceCents, 0)
await changePrice(null)
assert.equal((await call('/meals')).crops[0].priceCents, null)
await changePrice(1234)
assert.equal((await call('/admin/list', {})).crops[0].priceCents, 1234)
assert.equal((await call('/meals')).crops[1].priceCents, null)
await setLimit(9, 400, one.when)
await setLimit(9, 200, Date.now() + 600000)
await call('/submit', form, 409)
await setLimit(9)
await setLimit(9, 200, 0, two.key)
client = '192.0.2.21'
const twin = { ...order(1), nickname: 'sample_twin', wechat: 'sample_twin' }
const twinResult = await call('/submit', twin)
const twinPublic = (await call('/meals')).items.find((x) => x.id === twinResult.id)
assert.equal(twinPublic.nickname, twin.nickname)
assert(!Object.hasOwn(twinPublic, 'wechat'))
await call('/amend', { ...twin, wechat: '', quantity: 2, revision: 1 })
await call('/amend', { ...twin, nickname: 'new_twin', wechat: 'new_twin', revision: 2 })
await call('/cancel', { token: twin.token, revision: 3 })
client = '192.0.2.10'
await call('/admin/logout', {})
const first = await call('/submit', form)
assert.equal(first.confirmed, 8)
assert.deepEqual(await call('/submit', form), first)
await call('/submit', { ...form, quantity: 4 }, 409)
const second = order(3)
const split = await call('/submit', second)
assert.deepEqual([split.confirmed, split.waiting], [1, 2])
const third = order(4)
const queued = await call('/submit', third)
assert.equal(queued.waiting, 4)
const batch = await Promise.all(Array.from({ length: 5 }, () => call('/submit', order(3, two.key))))
assert.equal(
  batch.reduce((n, r) => n + r.confirmed, 0),
  9
)
const list = await call('/meals')
assert.equal(list.items.length, 8)
assert.deepEqual(
  list.crops.slice(0, 2).map((c) => [c.confirmed, c.waiting]),
  [
    [9, 6],
    [9, 6],
  ]
)
assert(!JSON.stringify(list).includes(wx))
assert(!JSON.stringify(list).includes(form.id))
assert(!JSON.stringify(list).includes('wechat'))
await setLimit(2, 401)
await call('/admin/list', {}, 401)
await call('/admin/remove', { id: 1 }, 401)
await call('/admin/login', { password: code }, 401)
await call('/admin/login', { password })
const row = (await call('/admin/list', {})).items[0]
assert.equal(row.wechat, wx)
for (const n of [-1, 1.5, 10000, '9']) await setLimit(n, 400)
await setLimit(0)
assert.equal((await call('/meals')).crops[0].waiting, 15)
await setLimit(11)
const stats = async () =>
  (await call('/meals')).items
    .filter((r) => r.crop === one.key)
    .map((r) => [r.confirmed, r.waiting])
assert.deepEqual(await stats(), [
  [8, 0],
  [3, 0],
  [0, 4],
])
await setLimit(5)
await call('/admin/remove', { id: row.id, uid: row.request_id })
assert.deepEqual(await stats(), [
  [3, 0],
  [2, 2],
])
assert(!JSON.stringify(list).includes(second.token))
await call('/mine', { token: owner() }, 404)
await call('/cancel', { token: owner(), revision: 1 }, 404)
const item = (await call('/mine', { token: second.token })).item
assert(!item.wechat)
const amend = { ...item, token: second.token, quantity: 5 }
await call('/amend', amend)
assert.deepEqual(await stats(), [
  [3, 2],
  [2, 2],
])
await call('/amend', amend, 409)
await call('/amend', { ...amend, revision: 2, quantity: 1 })
assert.deepEqual(await stats(), [
  [1, 0],
  [4, 0],
])
await setLimit(5, 200, null)
await call('/amend', { ...amend, revision: 3, quantity: 3 }, 409)
await setLimit(5)
await call('/cancel', { token: second.token, revision: 3 })
assert.deepEqual(await stats(), [[4, 0]])
await call('/mine', { token: second.token }, 404)
await call('/submit', order(3))
assert.deepEqual(await stats(), [
  [4, 0],
  [1, 2],
])
source
  .prepare(
    "UPDATE harvests SET harvest_time=datetime(harvest_time,'+2 days'),edit_hash=? WHERE id=?"
  )
  .run(crypto.randomUUID(), ID)
const moved = (await call('/meals')).crops.find((c) => c.key === one.key)
checkRanks(await call('/meals'))
checkRanks(await call('/admin/list', {}))
assert.equal(moved.number, 3)
assert.equal(moved.open, true)
assert.deepEqual(await stats(), [
  [4, 0],
  [1, 2],
])
assert.equal(moved.priceCents, 1234)
assert.equal(moved.capacity, 5)
assert.equal(moved.when, one.when + 172800000)
assert.equal((await call('/meals')).crops.find((c) => c.key === two.key).capacity, 9)
await call('/admin/logout', {})
await call('/admin/list', {}, 401)
await call('/admin/login', { password })
const sendAdmin = (op, data) =>
  harvest.fetch(
    new Request('https://harvest.internal/admin/api/' + op, {
      method: 'POST',
      headers: {
        Cookie: cookie.replace('__Host-meal', '__Host-harvest'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(data),
    }),
    linked
  )
client = '192.0.2.11'
const updatedCode = crypto.randomUUID()
assert.equal((await sendAdmin('code', { code: updatedCode })).status, 200)
await call('/submit', order(1), 403)
await call('/submit', { ...order(2), code: updatedCode })
const next = crypto.randomUUID()
assert.equal((await sendAdmin('password', { current: password, next, confirm: next })).status, 200)
await call('/admin/list', {}, 401)
await call('/admin/login', { password: next })
source.prepare("UPDATE harvests SET harvest_time='2020-01-01 00:00:00' WHERE id=?").run(ID)
const expired = await call('/meals')
checkRanks(expired)
assert.equal(expired.crops.length, 7)
assert(!expired.crops.some((c) => c.key === one.key))
assert(!expired.items.some((r) => r.crop === one.key))
const history = await call('/admin/list', {})
checkRanks(history)
assert.equal(history.crops.find((c) => c.key === one.key).number, null)
assert.equal(history.items.length, 8)
await call('/mine', { token: third.token }, 409)
await call('/submit', { ...order(1), code: updatedCode }, 409)
source.prepare('DELETE FROM harvests WHERE id=?').run(ID)
await call('/submit', { ...order(1), code: updatedCode }, 409)
assert(!(await call('/meals')).crops.some((c) => c.key === one.key))
assert.equal((await call('/admin/list', {})).items.length, 8)
const testWindow = vm.runInNewContext(fs.readFileSync('common.js', 'utf8') + ';windowText', {
  setInterval() {},
  document: {
    getElementById() {
      return {}
    },
  },
})
assert.equal(
  testWindow(Date.parse('2027-01-01T04:12:00+08:00'), Date.parse('2026-12-31T10:00:00+08:00')),
  '2026年12月31日 20:12 – 2027年1月1日 03:12'
)
const dateBase = Date.parse('2026-12-25T10:00:00+08:00')
assert.equal(
  testWindow(Date.parse('2026-12-27T12:51:00+08:00'), dateBase),
  '12月27日 04:51 – 11:51'
)
assert.equal(
  testWindow(Date.parse('2026-12-27T02:00:00+08:00'), dateBase),
  '12月26日 18:00 – 12月27日 01:00'
)
const testOpens = vm.runInNewContext(fs.readFileSync('common.js', 'utf8') + ';opensTime', {
  setInterval() {},
  document: {
    getElementById() {
      return {}
    },
  },
})
assert.equal(
  testOpens(
    { active: true, open: false, opens: Date.parse('2026-12-30T10:21:34+08:00') },
    dateBase
  ),
  '12月30日 10:21:34 开放'
)
const ui = vm.runInNewContext(fs.readFileSync('common.js', 'utf8') + ';({statusText,estimate})', {
  setInterval() {},
  document: {
    getElementById() {
      return {}
    },
  },
})
assert.equal(ui.statusText({ confirmed: 1, waiting: 4 }), '申请 5 份 · 已确认 1 份 · 排队中 4 份')
assert.equal(ui.statusText({ confirmed: 0, waiting: 2 }), '申请 2 份 · 已确认 0 份 · 排队中 2 份')
assert.equal(ui.statusText({ confirmed: 2, waiting: 0 }), '申请 2 份 · 已确认 2 份')
assert(ui.estimate(5, 1, 0).includes('确认 1 份，另有 4 份需要排队'))
assert(ui.estimate(2, 0, 7).includes('前面已有 7 份'))
assert(!home.includes('备用'))
assert(home.includes('id="mineDialog"'))
const pricing = vm.runInNewContext(
  fs.readFileSync('common.js', 'utf8') + ';({priceValue,unitPrice,totalText,predictedCount})',
  {
    setInterval() {},
    document: {
      getElementById() {
        return {}
      },
    },
  }
)
assert.equal(pricing.priceValue(' '), null)
assert.equal(pricing.priceValue('0'), 0)
assert.equal(pricing.priceValue('12.34'), 1234)
assert.equal(pricing.priceValue('1.2'), 120)
for (const s of ['-0.1', '4.567', '1000000', 'NaN', '1e5'])
  assert.throws(() => pricing.priceValue(s))
assert.equal(pricing.unitPrice({ priceCents: null }), '')
assert.equal(pricing.totalText({ priceCents: null }, 1, true), '')
assert.equal(pricing.totalText({ priceCents: 1234 }, 3, true), '预计合计 ¥37.02（3 份 × ¥12.34）')
assert.equal(pricing.totalText({ priceCents: 1234 }, 0, true), '预计合计 ¥0.00（0 份 × ¥12.34）')
const c = { key: 'a', confirmed: 4, capacity: 5 },
  mine = { crop: 'a', confirmed: 3, quantity: 3 }
assert.equal(pricing.predictedCount(c, 5), 1)
assert.equal(pricing.predictedCount(c, 5, mine), 4)
assert.equal(pricing.predictedCount(c, 2, mine), 2)
assert.equal(pricing.predictedCount({ ...c, capacity: 4 }, 5), 0)
assert.equal(pricing.predictedCount({ ...c, capacity: 4 }, 5, { ...mine, quantity: 5 }), 3)
const billSource = fs
  .readFileSync('admin.js', 'utf8')
  .match(/function cropBill[\s\S]*?(?=function detailsFor)/)[0]
const calc = vm.runInNewContext(
  fs.readFileSync('common.js', 'utf8') + '\n' + billSource + ';cropBill',
  {
    setInterval() {},
    document: {
      getElementById() {
        return {}
      },
    },
  }
)
const sample = [
  { id: 1, wechat: 'u1', confirmed: 2, waiting: 0 },
  { id: 2, wechat: 'u2', confirmed: 0, waiting: 5 },
  { id: 3, wechat: 'u1', confirmed: 1, waiting: 3 },
]
const bill = calc({ priceCents: 1234 }, sample)
assert.equal(bill.cents, 3702)
assert.equal(bill.waiting, 8)
assert.equal(bill.people.get('u1').cents, 3702)
assert.equal(bill.people.get('u1').entries, 2)
assert.equal(bill.people.get('u2').cents, 0)
assert.equal(calc({ priceCents: 0 }, sample).cents, 0)
assert.equal(calc({ priceCents: 1234 }, []).cents, 0)
assert.equal(calc({ priceCents: null }, sample), null)
assert(!home.includes('应收合计') && !home.includes('本笔应付'))
console.log('Price and admin billing tests passed')
source.close()
target.close()
console.log(
  'Passed: chronological ranking, moving active crops, private archive, closed by default, scheduled opening, self edit, cancel, same-time crops, 9 default, split 1+2, concurrent FIFO, privacy, quota, auto-promotion, shared login, expiry, midnight ETA'
)
