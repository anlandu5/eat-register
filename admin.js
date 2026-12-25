let epoch = 0,
  legacy = [],
  saving = false
function logoutView() {
  epoch++
  rows = []
  catalog = []
  legacy = []
  for (const id of ['orders', 'limits', 'filter', 'adminCount']) $(id).replaceChildren()
  $('login').hidden = false
  $('manage').hidden = true
  $('password').value = ''
}
function failure(e) {
  if (e.status === 401) logoutView()
  $('adminError').textContent = message(e)
}
function showLimits() {
  const box = $('limits')
  const drafts = new Map()
  for (const el of box.querySelectorAll('[data-dirty]')) {
    const card = el.closest('.cropCard')
    drafts.set(card.dataset.key, [
      el.value,
      card.querySelector('select').value,
      card.querySelector('input[type=datetime-local]').value,
      card.querySelector('.priceInput').value,
    ])
  }
  box.replaceChildren()
  for (const c of catalog.filter((c) => c.active)) {
    const block = node('form', null, 'limitRow')
    const name = node('div')
    name.append(node('strong', title(c)))
    if (info(c)) name.append(node('small', info(c)))
    name.append(servingTime(c))
    name.append(
      node(
        'small',
        '收菜 ' + new Date(c.when + 8 * hour).toISOString().slice(0, 19).replace('T', ' ')
      )
    )
    const counts = node('span', '已确认 ' + c.confirmed + ' · 排队中 ' + c.waiting, 'stats')
    const input = node('input')
    Object.assign(input, {
      type: 'number',
      value: c.capacity,
      min: '0',
      max: '9999',
      step: '1',
      required: true,
      inputMode: 'numeric',
    })
    input.setAttribute('aria-label', title(c) + ' 的总份数')
    const price = node('input', null, 'priceInput')
    Object.assign(price, {
      type: 'text',
      inputMode: 'decimal',
      placeholder: '留空隐藏',
      maxLength: 9,
      autocomplete: 'off',
    })
    price.setAttribute('aria-label', title(c) + ' 的单价（元/份）')
    price.value = hasPrice(c) ? money(c.priceCents).slice(1) : ''
    const field = (text, control) => {
      const label = node('label', text, 'configField')
      label.append(control)
      return label
    }
    const mode = node('select')
    mode.setAttribute('aria-label', title(c) + ' 的开放方式')
    for (const [value, label] of [
      ['closed', '未开放'],
      ['now', '立即开放'],
      ['later', '定时开放'],
    ])
      mode.add(new Option(label, value))
    mode.value = c.opens === null ? 'closed' : c.opens === 0 ? 'now' : 'later'
    const at = node('input')
    at.type = 'datetime-local'
    at.step = '1'
    at.setAttribute('aria-label', title(c) + ' 的开放时间（北京时间）')
    const local = (t) => new Date(t + 8 * hour).toISOString().slice(0, 19)
    at.max = local(c.when - 1000)
    at.value = local(c.opens || c.when - 8 * hour)
    const schedule = node('div', null, 'schedule')
    schedule.append(mode, at)
    function timed() {
      at.hidden = mode.value !== 'later'
      at.disabled = at.hidden
      at.required = !at.hidden
    }
    if (drafts.has(c.key)) {
      ;[input.value, mode.value, at.value, price.value] = drafts.get(c.key)
      input.dataset.dirty = '1'
    }
    timed()
    const save = node('button', '保存', 'save')
    const notice = node('small', null, 'note')
    notice.setAttribute('role', 'status')
    name.className = 'cropName'
    block.append(
      name,
      counts,
      field('总份数', input),
      field('单价（元/份）', price),
      schedule,
      save,
      notice
    )
    mode.onchange =
      at.oninput =
      price.oninput =
      input.oninput =
        () => {
          timed()
          input.dataset.dirty = '1'
          notice.textContent = ''
        }
    block.onsubmit = async (e) => {
      e.preventDefault()
      if (saving) return
      const n = Number(input.value)
      let cents
      try {
        cents = priceValue(price.value)
      } catch (err) {
        notice.textContent = message(err)
        price.focus()
        return
      }
      const opens =
        mode.value === 'closed' ? null : mode.value === 'now' ? 0 : Date.parse(at.value + '+08:00')
      if (opens !== null && (!Number.isSafeInteger(opens) || opens >= c.when)) {
        notice.textContent = '请设置早于收菜的开放时间'
        return
      }
      if (
        n < c.confirmed &&
        !confirm('减少名额会让 ' + (c.confirmed - n) + ' 份已确认名额改为排队，确认调整？')
      )
        return
      saving = true
      price.disabled = mode.disabled = at.disabled = input.disabled = save.disabled = true
      notice.textContent = '正在保存…'
      try {
        await api('/admin/limit', {
          crop: c.key,
          capacity: n,
          opens,
          ...(cents === c.priceCents ? {} : { priceCents: cents }),
        })
        const fresh = await api('/admin/list', {})
        const changed =
          fresh.crops.length !== catalog.length ||
          fresh.crops.some((v, i) => v.key !== catalog[i].key || v.number !== catalog[i].number)
        delete input.dataset.dirty
        apply(fresh)
        legacy = fresh.legacy
        if (changed) {
          updateGroups()
          return
        }
        const current = catalog.find((x) => x.key === c.key)
        if (current) {
          Object.assign(c, current)
          price.value = hasPrice(c) ? money(c.priceCents).slice(1) : ''
          counts.textContent = '已确认 ' + c.confirmed + ' · 排队中 ' + c.waiting
        }
        notice.textContent =
          '已保存，共 ' +
          n +
          ' 份 · ' +
          (unitPrice(c) || '价格已隐藏') +
          ' · ' +
          (opens === null ? '未开放' : opens <= now() ? '已开放' : '定时开放')
        showAdmin()
      } catch (e) {
        notice.textContent = message(e)
        if (e.status === 401) logoutView()
      } finally {
        saving = false
        price.disabled = mode.disabled = input.disabled = save.disabled = false
        timed()
      }
    }
    const card = node('article', null, 'cropCard')
    card.dataset.key = c.key
    card.append(block)
    box.append(card)
  }
  if (!box.childElementCount) box.append(node('p', '暂时没有待收的菜', 'empty'))
}
function archiveName(c) {
  return c?.when
    ? '已截止 · ' +
        new Date(c.when + 8 * hour).toISOString().slice(0, 19).replace('T', ' ') +
        (c.grower ? ' · ' + c.grower : '')
    : '已移除'
}
function cropBill(c, items) {
  if (!hasPrice(c)) return null
  const people = new Map()
  let confirmed = 0,
    waiting = 0
  for (const row of items) {
    const person = people.get(row.wechat) || { first: row.id, entries: 0, cents: 0 }
    person.entries++
    person.cents += row.confirmed * c.priceCents
    people.set(row.wechat, person)
    confirmed += row.confirmed
    waiting += row.waiting
  }
  return { people, confirmed, waiting, cents: confirmed * c.priceCents }
}
function detailsFor(items, label, c) {
  const panel = node('div', null, 'cropDetails')
  const bill = cropBill(c, items)
  const heading = node('div', null, 'detailHeading')
  heading.append(node('span', items.length ? '登记明细 · ' + items.length + ' 笔' : '暂无登记'))
  if (bill) {
    const sum = node('div', null, 'cropTotal')
    sum.append(node('span', '应收合计'), node('strong', money(bill.cents)))
    heading.append(sum)
  }
  panel.append(heading)
  if (bill && items.length) {
    panel.append(
      node(
        'div',
        '已确认 ' +
          bill.confirmed +
          ' 份 × ' +
          money(c.priceCents) +
          (bill.waiting ? ' · 排队 ' + bill.waiting + ' 份不计费' : ''),
        'billFormula'
      )
    )
  }
  for (const row of items) {
    const block = node('div', null, 'adminRow')
    const name = node('strong', row.nickname),
      wx = node('div', row.wechat)
    wx.prepend(node('small', '微信号'))
    const summary = row.crop ? statusText(row) : row.meal_date + ' · ' + row.quantity + ' 份'
    const amount = node('div', summary, row.waiting ? 'standby' : '')
    amount.append(node('small', '登记于 ' + row.submitted_at))
    block.append(name, wx, amount)
    if (bill) {
      block.classList.add('priced')
      const due = node('div', null, 'lineDue')
      const person = bill.people.get(row.wechat)
      due.append(
        node('small', person.entries > 1 ? '本笔应付' : '应付'),
        node('strong', money(row.confirmed * c.priceCents), row.confirmed ? '' : 'zeroDue')
      )
      if (person.entries > 1 && row.id === person.first) {
        due.append(
          node(
            'small',
            '同一微信号 ' + person.entries + ' 笔合计 ' + money(person.cents),
            'personTotal'
          )
        )
      }
      block.append(due)
    }
    block.append(
      button('删除', async () => {
        if (
          !confirm(
            '确认删除 ' +
              label +
              ' 下 ' +
              row.nickname +
              ' 的登记？' +
              summary +
              '。' +
              (c.active ? '排队中的申请将按顺序递补。' : '')
          )
        )
          return
        try {
          await api('/admin/remove', { id: row.id, uid: row.request_id, legacy: !row.crop })
          await manage()
        } catch (e) {
          failure(e)
        }
      })
    )
    panel.append(block)
  }
  return panel
}
function showAdmin() {
  const selected = $('filter').value
  const groups = new Map()
  for (const r of rows) {
    if (!groups.has(r.crop)) groups.set(r.crop, [])
    groups.get(r.crop).push(r)
  }
  const archive = $('orders')
  archive.replaceChildren()
  let total = 0,
    qty = 0
  for (const card of $('limits').children) {
    if (!card.dataset.key) continue
    const key = card.dataset.key,
      c = catalog.find((x) => x.key === key)
    card.hidden = !!selected && selected !== key
    const items = groups.get(key) || []
    if (!card.hidden) {
      total += items.length
      qty += items.reduce((n, r) => n + r.quantity, 0)
    }
    card.querySelector('.cropDetails')?.remove()
    if (c) {
      card.querySelector('.stats').textContent = '已确认 ' + c.confirmed + ' · 排队中 ' + c.waiting
      card.append(detailsFor(items, title(c), c))
    }
  }
  const past = catalog.filter((c) => !c.active && (!selected || selected === c.key))
  if (legacy.length && (!selected || selected === 'legacy')) past.push({ key: 'legacy' })
  let pastCount = 0
  for (const c of past) {
    const name = c.key === 'legacy' ? '原有按日登记' : archiveName(c)
    const items = c.key === 'legacy' ? legacy : groups.get(c.key) || []
    pastCount += items.length
    archive.append(node('strong', name, 'pastTitle'), detailsFor(items, name, c))
  }
  $('limits').hidden = !!selected && !catalog.some((c) => c.active && c.key === selected)
  $('history').hidden = !pastCount
  $('history').open = !!selected && !!pastCount
  $('historyLabel').textContent = '历史登记 · ' + pastCount + ' 笔'
  $('adminCount').textContent = $('limits').hidden ? '' : total + ' 笔登记 · 共 ' + qty + ' 份'
}
function updateGroups() {
  const old = $('filter').value
  $('filter').replaceChildren(new Option('全部菜', ''))
  for (const c of catalog) $('filter').add(new Option(c.active ? title(c) : archiveName(c), c.key))
  if (legacy.length) $('filter').add(new Option('原有按日登记', 'legacy'))
  if ([...$('filter').options].some((o) => o.value === old)) $('filter').value = old
  showLimits()
  showAdmin()
}
async function manage(auto = false) {
  const n = ++epoch
  $('adminError').textContent = ''
  try {
    const data = await api('/admin/list', {})
    if (n !== epoch) return
    if (
      auto &&
      (saving ||
        document.querySelector('[data-dirty]') ||
        $('limits').contains(document.activeElement))
    )
      return
    apply(data)
    legacy = data.legacy
    $('login').hidden = true
    $('manage').hidden = false
    updateGroups()
  } catch (e) {
    if (n !== epoch) return
    if (!auto || e.status === 401) logoutView()
    if (e.status !== 401) $('adminError').textContent = message(e)
  }
}
$('login').onsubmit = async (e) => {
  e.preventDefault()
  const b = $('login').querySelector('button')
  b.disabled = true
  try {
    await api('/admin/login', { password: $('password').value })
    $('password').value = ''
    await manage()
  } catch (e) {
    $('adminError').textContent = message(e)
  } finally {
    b.disabled = false
  }
}
$('filter').onchange = showAdmin
$('reload').onclick = () => manage()
$('leave').onclick = async () => {
  logoutView()
  try {
    await api('/admin/logout', {})
  } catch {
    $('adminError').textContent = '退出未确认，请重试或关闭本次浏览会话'
  }
}

manage()
addEventListener('pagehide', logoutView)
addEventListener('pageshow', (e) => {
  if (e.persisted) manage()
})
setInterval(() => {
  if (!document.hidden && !$('manage').hidden) manage(true)
}, 60000)
