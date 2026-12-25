const headers = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, noarchive',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
}
const json = (body, status = 200, extra = {}) =>
  Response.json(body, { status, headers: { ...headers, ...extra } })
const fail = (error, status = 400) => json({ error }, status)
const clean = (v) => (typeof v === 'string' ? v.trim() : '')
const registered = new WeakSet()
async function setup(db) {
  if (!db) throw Error('DB')
  if (registered.has(db)) return
  for (const sql of schema) await db.prepare(sql).run()
  registered.add(db)
}
const recent = new Map()
function limited(req, kind, max) {
  const now = Date.now(),
    key = kind + ':' + (req.headers.get('cf-connecting-ip') || 'local')
  if (recent.size > 5000) recent.clear()
  let entry = recent.get(key)
  if (!entry || entry.until <= now) recent.set(key, (entry = { n: 0, until: now + 60000 }))
  return ++entry.n > max
}
// Only these fixed requests can be sent to the internal service. Never forward user paths.
async function source(env, path, body, token) {
  const opts = body
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    : {}
  if (token) opts.headers.Cookie = '__Host-harvest=' + token
  return env.HARVEST.fetch(new Request('https://harvest.internal' + path, opts))
}
const DEFAULT_LIMIT = 9
const validKey = (k) => typeof k === 'string' && /^[0-9a-f]{64}$/.test(k)
async function crops(env) {
  const result = new Map()
  let offset = 0
  for (;;) {
    const r = await source(env, '/harvests?crops=1&offset=' + offset)
    if (!r.ok) throw Error('crops')
    const page = await r.json()
    for (const row of page.items) {
      const when = Date.parse(row.harvest_time.replace(' ', 'T') + '+08:00')
      if (!validKey(row.key) || !Number.isFinite(when) || !Number.isSafeInteger(row.number))
        throw Error('source')
      result.set(row.key, {
        key: row.key,
        number: row.number,
        grower: row.grower,
        region: row.region,
        team: row.team,
        when,
      })
    }
    if (!page.more) return result
    if (!page.items.length) throw Error('pages')
    offset += page.items.length
  }
}
const setCookie = (token, age) => ({
  'Set-Cookie':
    '__Host-meal=' + token + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + age,
})
const tokenFrom = (req) =>
  req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-meal=([a-f0-9-]{72})(?:;|$)/)?.[1]
async function auth(env, req, action, data) {
  if (action === 'login') {
    if (limited(req, 'admin', 8)) return fail('操作频繁，请稍后再试', 429)
    if (!clean(data.password) || data.password.length > 128) return fail('请填写管理员密码')
    const res = await source(env, '/admin/api/login', { password: data.password })
    const token = res.headers.get('set-cookie')?.match(/__Host-harvest=([a-f0-9-]{72});/)?.[1]
    await res.body?.cancel()
    if (res.status === 401) return fail('管理员密码不正确', 401)
    if (res.status === 429) return fail('操作频繁，请稍后再试', 429)
    if (!res.ok || !token) throw Error('login')
    return json({ ok: true }, 200, setCookie(token, 28800))
  }
  const token = tokenFrom(req)
  if (action === 'logout') {
    if (token) {
      try {
        const r = await source(env, '/admin/api/logout', {}, token)
        await r.body?.cancel()
      } catch {}
    }
    return json({ ok: true }, 200, setCookie('', 0))
  }
  if (!token) return fail('请登录管理后台', 401)
  // Validate the original session on each request. Do not request any harvest records.
  const check = await source(env, '/admin/api/list', { offset: 2147483647 }, token)
  await check.body?.cancel()
  if (check.status === 401) return json({ error: '登录已失效，请重新登录' }, 401, setCookie('', 0))
  if (check.status !== 200) throw Error('auth')
  await setup(env.DB)
  if (action === 'remove') {
    if (!Number.isSafeInteger(data.id) || data.id <= 0) return fail('记录无效')
    const table = data.legacy === true ? 'meals' : 'crop_meals'
    const removed = await env.DB.prepare('DELETE FROM ' + table + ' WHERE id=? AND request_id=?')
      .bind(data.id, clean(data.uid))
      .run()
    return removed.meta.changes ? json({ ok: true }) : fail('记录已变化，请刷新', 409)
  }
  if (action === 'limit') {
    if (
      !validKey(data.crop) ||
      !Number.isInteger(data.capacity) ||
      data.capacity < 0 ||
      data.capacity > 9999
    )
      return fail('请填写 0 至 9999 的整数')
    const crop = (await crops(env)).get(data.crop)
    if (!crop || crop.when <= Date.now()) return fail('这棵菜已截止或已移除', 409)
    const opens = data.opens
    if (opens !== null && (!Number.isSafeInteger(opens) || opens < 0 || opens >= crop.when))
      return fail('开放时间必须早于收菜时间')
    const limit = env.DB.prepare(
      'INSERT INTO crop_limits(crop,capacity,opens_at) VALUES(?,?,?) ON CONFLICT(crop) DO UPDATE SET capacity=excluded.capacity, opens_at=excluded.opens_at'
    ).bind(data.crop, data.capacity, opens)
    // Clients with an older admin page can still save a limit without resetting the price.
    if (data.priceCents === undefined) await limit.run()
    else {
      const p = data.priceCents
      if (p !== null && (!Number.isSafeInteger(p) || p < 0 || p > 99999999))
        return fail('价格须在 0 至 999999.99 元之间')
      const price =
        p === null
          ? env.DB.prepare('DELETE FROM crop_prices WHERE crop=?').bind(data.crop)
          : env.DB.prepare(
              'INSERT INTO crop_prices(crop,price_cents) VALUES(?,?) ON CONFLICT(crop) DO UPDATE SET price_cents=excluded.price_cents'
            ).bind(data.crop, p)
      await env.DB.batch([limit, price])
    }
    return json({ ok: true })
  }
  return list(env, true)
}
// Read queue positions and limits in the same SQLite snapshot.
async function snapshot(env, admin = false) {
  await setup(env.DB)
  const catalog = await crops(env)
  const { results } = await env.DB.prepare(
    'SELECT m.crop,m.id,m.crop_number,m.nickname,m.quantity,q.quantity AS part,q.seq,' +
      'NULL AS opens,NULL AS cents' +
      (admin ? ',m.wechat,m.submitted_at,m.request_id' : '') +
      ' FROM crop_queue q JOIN crop_meals m ON m.id=q.meal UNION ALL ' +
      'SELECT l.crop,0,NULL,NULL,l.capacity,0,0,l.opens_at,p.price_cents' +
      (admin ? ',NULL,NULL,NULL' : '') +
      ' FROM crop_limits l LEFT JOIN crop_prices p ON p.crop=l.crop ORDER BY seq'
  ).all()
  const now = Date.now(),
    orders = new Map()
  for (const c of catalog.values())
    Object.assign(c, {
      capacity: DEFAULT_LIMIT,
      priceCents: null,
      opens: null,
      confirmed: 0,
      waiting: 0,
      active: c.when > now,
      open: false,
    })
  for (const row of results) {
    if (!row.id) {
      const c = catalog.get(row.crop)
      if (c)
        Object.assign(c, {
          capacity: row.quantity,
          priceCents: row.cents,
          opens: row.opens,
          open: c.active && row.opens !== null && row.opens <= now,
        })
      continue
    }
    if (!catalog.has(row.crop))
      catalog.set(row.crop, {
        key: row.crop,
        number: row.crop_number,
        active: false,
        open: false,
        opens: null,
        when: null,
        capacity: 0,
        confirmed: 0,
        waiting: 0,
      })
    const c = catalog.get(row.crop)
    const confirmed = Math.min(row.part, c.capacity - c.confirmed)
    c.confirmed += confirmed
    c.waiting += row.part - confirmed
    if (!orders.has(row.id)) {
      const { part, seq, opens, cents, ...order } = row
      orders.set(row.id, { ...order, confirmed: 0, waiting: 0 })
    }
    const order = orders.get(row.id)
    order.confirmed += confirmed
    order.waiting += row.part - confirmed
  }
  // Rank this response only. Stored keys, limits and queue positions stay fixed.
  const visible = [...catalog.values()]
    .filter((c) => c.active)
    .sort((a, b) => a.when - b.when || a.number - b.number)
  visible.forEach((c, i) => {
    c.number = i + 1
  })
  if (admin) {
    for (const c of catalog.values()) {
      if (!c.active && (c.confirmed || c.waiting)) {
        c.number = null
        visible.push(c)
      }
    }
  }
  const items = []
  for (const order of orders.values()) {
    const c = catalog.get(order.crop)
    if (c.active || admin) items.push({ ...order, crop_number: c.number })
  }
  return { now, crops: visible, items }
}
async function list(env, admin = false) {
  const data = await snapshot(env, admin)
  if (admin)
    data.legacy = (
      await env.DB.prepare(
        'SELECT id,nickname,wechat,meal_date,quantity,request_id,submitted_at FROM meals ORDER BY id'
      ).all()
    ).results
  return json(data)
}
const keyOf = async (token) => {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('meal-owner:' + token)
  )
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')
}
async function receipt(env, id) {
  const r = (await snapshot(env)).items.find((x) => x.id === id)
  return r
    ? json({ ok: true, id, confirmed: r.confirmed, waiting: r.waiting })
    : fail('登记状态已变化，请刷新确认', 409)
}
async function submit(req, env, data, path) {
  if (limited(req, 'entry', 30)) return fail('操作频繁，请一分钟后再试', 429)
  const owner = await keyOf(data.token)
  if (!owner) return fail('修改凭证无效，请刷新页面', 403)
  await setup(env.DB)
  const db = env.DB
  const old = await db
    .prepare(
      'SELECT id,crop,nickname,wechat,quantity,revision,request_id FROM crop_meals WHERE owner_hash=?'
    )
    .bind(owner)
    .first()
  if (path !== '/submit') {
    if (!old) return fail('未找到这笔登记，链接可能已失效', 404)
    if (path === '/mine' || path === '/cancel') {
      const original = (await crops(env)).get(old.crop)
      if (!original || original.when <= Date.now()) return fail('这棵菜已截止', 409)
    }
    if (path === '/mine') {
      const { request_id, wechat, ...item } = old
      return json({ item })
    }
    if (old.revision !== data.revision) return fail('登记已更新，请重新打开修改', 409)
    if (path === '/cancel') {
      const r = await db
        .prepare('DELETE FROM crop_meals WHERE owner_hash=? AND revision=?')
        .bind(owner, data.revision)
        .run()
      return r.meta.changes ? json({ ok: true }) : fail('登记已变化，请刷新', 409)
    }
  }
  const nickname = clean(data.nickname),
    wechat = clean(data.wechat) || (path === '/amend' ? old.wechat : ''),
    crop = clean(data.crop),
    id = clean(data.id),
    code = clean(data.code)
  if (!nickname || nickname.length > 40 || /[\u0000-\u001f]/.test(nickname))
    return fail('请填写微信群昵称，最多 40 个字符')
  if (!wechat || wechat.length > 64 || /[\s\u0000-\u001f]/.test(wechat))
    return fail('请填写有效的微信号，不要包含空格')
  if (
    wechat.length >= 5 &&
    wechat.toLowerCase() !== nickname.toLowerCase() &&
    nickname.toLowerCase().includes(wechat.toLowerCase())
  )
    return fail('昵称中包含微信号，请分开填写或将两项填成一样')
  if (!Number.isInteger(data.quantity) || data.quantity < 1 || data.quantity > 9999)
    return fail('吃菜数量须为 1 至 9999 的整数')
  if (!validKey(crop)) return fail('请选择一棵菜，旧页面请刷新', 409)
  const openSQL =
    'EXISTS(SELECT 1 FROM crop_limits WHERE crop=? AND opens_at IS NOT NULL AND opens_at<=?)'
  if (path === '/amend') {
    const requiresOpen = crop !== old.crop || data.quantity > old.quantity
    const catalog = await crops(env)
    const selected = catalog.get(crop)
    if (
      !selected ||
      selected.when <= Date.now() ||
      !catalog.get(old.crop) ||
      catalog.get(old.crop).when <= Date.now()
    )
      return fail('这棵菜已截止，请刷新清单', 409)
    const result = await db
      .prepare(
        'UPDATE crop_meals SET crop=?,crop_number=?,nickname=?,wechat=?,quantity=?,revision=revision+1 WHERE owner_hash=? AND revision=? AND (?=0 OR ' +
          openSQL +
          ')'
      )
      .bind(
        crop,
        selected.number,
        nickname,
        wechat,
        data.quantity,
        owner,
        data.revision,
        requiresOpen ? 1 : 0,
        crop,
        Date.now()
      )
      .run()
    if (!result.meta.changes) return fail('暂未开放或登记已变化，请重新打开修改', 409)
    return receipt(env, old.id)
  }
  if (!/^[a-f0-9-]{36}$/.test(id)) return fail('请刷新重试')
  if (!code || code.length > 64) return fail('请填写收菜登记簿的填写码')
  const res = await source(env, '/verify', { code })
  const ok = res.ok && (await res.json()).ok === true
  if (!res.ok) await res.body?.cancel()
  if (res.status === 403) return fail('填写码不正确，请重新输入', 403)
  if (res.status === 429) return fail('请求频繁，请稍后再试', 429)
  if (!ok) throw Error('verify')
  if (
    old &&
    old.request_id === id &&
    old.crop === crop &&
    old.nickname === nickname &&
    old.wechat === wechat &&
    old.quantity === data.quantity
  )
    return receipt(env, old.id)
  if (old) return fail('登记已提交，请刷新确认', 409)
  const selected = (await crops(env)).get(crop)
  if (!selected || selected.when <= Date.now()) return fail('这棵菜已截止，请重新选择', 409)
  const sql =
    'INSERT INTO crop_meals(request_id,crop,crop_number,nickname,wechat,quantity,owner_hash) SELECT ?,?,?,?,?,?,? WHERE ' +
    openSQL +
    ' ON CONFLICT DO NOTHING'
  await db
    .prepare(sql)
    .bind(id, crop, selected.number, nickname, wechat, data.quantity, owner, crop, Date.now())
    .run()
  const row = await db
    .prepare(
      'SELECT id FROM crop_meals WHERE owner_hash=? AND request_id=? AND crop=? AND nickname=? AND wechat=? AND quantity=?'
    )
    .bind(owner, id, crop, nickname, wechat, data.quantity)
    .first()
  return row ? receipt(env, row.id) : fail('这棵菜尚未开放或已提交，请刷新', 409)
}
// Optional public navigation only. Service authentication never uses this URL.
function withSiteLink(page, address) {
  if (!address) return page
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username || url.password) return page
    return page.replace('hidden data-peer-link', () => 'href="' + url.origin + '/"')
  } catch {
    return page
  }
}
export default {
  async fetch(req, env) {
    const { pathname: path, origin, searchParams } = new URL(req.url)
    try {
      if (['/', '/admin', '/admin/'].includes(path) && ['GET', 'HEAD'].includes(req.method)) {
        return new Response(
          req.method === 'HEAD' ? null : withSiteLink(path === '/' ? PAGE : ADMIN, env.HARVEST_URL),
          { headers: { ...headers, 'Content-Type': 'text/html;charset=utf-8' } }
        )
      }
      if (path === '/meals' && req.method === 'GET') return await list(env)
      if (
        ![
          '/submit',
          '/mine',
          '/amend',
          '/cancel',
          '/admin/login',
          '/admin/logout',
          '/admin/list',
          '/admin/remove',
          '/admin/limit',
        ].includes(path)
      )
        return fail('找不到页面', 404)
      if (req.method !== 'POST') return fail('无效请求', 405)
      if (
        (req.headers.get('origin') && req.headers.get('origin') !== origin) ||
        !req.headers.get('content-type')?.startsWith('application/json')
      )
        return fail('请求不正确', 403)
      if (Number(req.headers.get('content-length')) > 4096) return fail('内容过长', 413)
      let data
      try {
        let raw = '',
          size = 0
        const decode = new TextDecoder()
        for await (const part of req.body) {
          size += part.length
          if (size > 4096) return fail('内容过长', 413)
          raw += decode.decode(part, { stream: true })
        }
        data = JSON.parse(raw + decode.decode())
        if (!data || typeof data !== 'object') return fail('请求不正确')
      } catch {
        return fail('请求不正确')
      }
      if (!path.startsWith('/admin/')) return await submit(req, env, data, path)
      return await auth(env, req, path.slice(7), data)
    } catch {
      return fail('服务暂时不可用，请稍后刷新重试', 503)
    }
  },
}
