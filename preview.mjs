import './build.mjs'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { adminSQL } from '../harvest-register/bootstrap.mjs'
import '../harvest-register/build.mjs'
import { randomBytes } from 'node:crypto'
export const harvest = (await import('../harvest-register/worker.mjs')).default
const meals = (await import('./worker.mjs')).default
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
function d1(db) {
  return {
    async batch(statements) {
      db.exec('BEGIN')
      try {
        const results = []
        for (const stmt of statements) results.push(await stmt.run())
        db.exec('COMMIT')
        return results
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
    prepare(sql) {
      const stmt = db.prepare(sql)
      function wrapper(args) {
        return {
          run: async () => ({ meta: stmt.run(...args) }),
          first: async () => stmt.get(...args),
          all: async () => ({ results: stmt.all(...args) }),
          bind: (...values) => wrapper(values),
        }
      }
      return wrapper([])
    },
  }
}
export function local(code, password, harvestURL = '') {
  const source = new DatabaseSync(':memory:'),
    target = new DatabaseSync(':memory:')
  source.exec(read('../harvest-register/schema.sql'))
  source.exec(adminSQL(password))
  const now = Date.now()
  const put = source.prepare('INSERT INTO harvests(grower,harvest_time,request_id) VALUES(?,?,?)')
  for (const n of [-9, 2, 2, 3, 7, 11, 15, 24, 26]) {
    const stamp = new Date(now + n * 86400000 + 28800000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ')
    put.run('示例', stamp, crypto.randomUUID())
  }
  const linked = { DB: d1(source), FILL_CODE: code }
  const env = {
    DB: d1(target),
    HARVEST_URL: harvestURL,
    HARVEST: { fetch: (r) => harvest.fetch(r, linked) },
  }
  return { send: (r) => meals.fetch(r, env), source, target, linked }
}

if (import.meta.main) {
  const code = randomBytes(6).toString('hex')
  const password = randomBytes(18).toString('base64url')
  const { send, source, target } = local(code, password)
  const port = 8797
  const host = '127.0.0.1:' + port
  const server = createServer(async (req, res) => {
    if (req.headers.host !== host) return res.writeHead(400).end()
    try {
      const request = new Request('http://' + host + req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.method === 'POST' ? { body: req, duplex: 'half' } : {}),
      })
      const response = await send(request)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(await response.text())
    } catch {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  server.once('close', () => {
    source.close()
    target.close()
  })
  server.listen(port, '127.0.0.1', () => {
    console.log('本地预览 http://' + host + '/')
    console.log('在 /admin 中选择一棵示例菜，设为立即开放后保存。')
    console.log('本次临时填写码', code)
    console.log('本次临时管理员密码', password)
  })
}
