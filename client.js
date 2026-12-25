const crop = $('crop'),
  qty = $('qty')
let requestId = crypto.randomUUID(),
  openKey = '',
  busy = false,
  loading = false
const selected = () => catalog.find((c) => c.key === crop.value && c.active && c.when > now())
const makeToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, '0')
  ).join('')
let edit = null,
  token = makeToken()
const saved = new Map()
function remember(id, value) {
  if (value) saved.set(id, value)
  else saved.delete(id)
  try {
    if (value) localStorage.setItem('meal-' + id, value)
    else localStorage.removeItem('meal-' + id)
  } catch {}
}
function keyFor(id) {
  try {
    return saved.get(id) || localStorage.getItem('meal-' + id)
  } catch {
    return saved.get(id)
  }
}
function pickOptions(wanted) {
  const permitted = catalog.filter((c) => c.open || (c.active && c.key === edit?.crop))
  crop.value = permitted.some((c) => c.key === wanted) ? wanted : ''
}
function renderPicker() {
  const box = $('pickList'),
    current = box.scrollTop
  box.replaceChildren()
  const choices = catalog.filter((c) => c.active)
  $('pickHelp').textContent = choices.some((c) => c.open)
    ? '点选已开放的菜，名额已满时可以排队。'
    : '目前还没有开放的菜，开放后即可选择。'
  for (const c of choices) {
    const b = button(
      '',
      () => {
        if (!c.open || c.when <= now()) {
          expireNow()
          return
        }
        crop.value = c.key
        openKey = c.key
        $('picker').close()
        draw()
      },
      'pickRow'
    )
    const label = node('span', null, 'cropTitle')
    label.append(node('strong', title(c)))
    if (info(c)) label.append(node('small', info(c)))
    label.append(servingTime(c))
    if (hasPrice(c)) label.append(node('span', unitPrice(c), 'cropPrice'))
    if (opensTime(c)) label.append(node('small', opensTime(c), 'openAt'))
    b.append(
      label,
      node(
        'strong',
        c.open ? (available(c) ? '剩 ' + available(c) + ' 份' : '已满，可排队') : '未开放',
        c.open ? 'amount' : 'muted'
      )
    )
    if (c.key === crop.value) b.classList.add('current')
    b.disabled = !c.open
    box.append(b)
  }
  box.scrollTop = current
}
$('choose').onclick = () => {
  renderPicker()
  $('picker').showModal()
  refresh()
}
$('closePicker').onclick = () => $('picker').close()
const mineDialog = $('mineDialog')
const linkHelp = '换设备前请复制修改链接。持有链接的人可以修改或撤销，请勿转发。'
$('myOrders').onclick = () => {
  $('owned').scrollTop = 0
  $('linkHint').textContent = linkHelp
  mineDialog.showModal()
  refresh()
}
$('closeMine').onclick = () => mineDialog.close()
function showOwned() {
  const box = $('owned'),
    position = box.scrollTop
  box.replaceChildren()
  const mine = rows.filter((r) => keyFor(r.id))
  $('myOrders').hidden = !mine.length
  $('orderCount').textContent = mine.length
  if (!mine.length) {
    if (mineDialog.open) mineDialog.close()
    return
  }
  for (const r of mine) {
    const key = keyFor(r.id)
    const line = node('div', null, 'ownedRow')
    const label = node('div', '第 ' + r.crop_number + ' 棵 · ' + r.nickname)
    label.append(node('small', statusText(r), r.waiting ? 'standby' : ''))
    const actions = node('div', null, 'rowActions')
    actions.append(
      button('修改', () => {
        mineDialog.close()
        openMine(key)
      }),
      button('撤销', () => cancelMine(r, key), 'standby'),
      button('复制修改链接', async () => {
        const link = location.origin + '/#edit=' + key
        try {
          await navigator.clipboard.writeText(link)
          $('linkHint').textContent = '专属修改链接已复制，请勿转发给他人'
        } catch {
          prompt('请保存自己的修改链接，勿分享给他人', link)
        }
      })
    )
    line.append(label, actions)
    box.append(line)
  }
  box.scrollTop = position
}
async function openMine(key) {
  if (busy) return
  $('personal').textContent = ''
  try {
    const { item } = await api('/mine', { token: key })
    remember(item.id, key)
    await refresh()
    if (!catalog.some((c) => c.key === item.crop && c.active)) {
      showOwned()
      throw Object.assign(new Error('这棵菜已截止'), { status: 409 })
    }
    edit = { ...item, token: key }
    $('success').hidden = true
    $('order').hidden = false
    $('problem').textContent = ''
    $('nick').value = item.nickname
    qty.value = item.quantity
    $('wechat').value = ''
    $('code').value = ''
    $('wechat').placeholder = '留空保留原微信号'
    $('wechat').required = false
    $('codeRow').hidden = true
    $('code').required = false
    $('stop').hidden = false
    privacyHint()
    openKey = item.crop
    pickOptions(item.crop)
    controls()
    draw()
    $('nick').focus()
  } catch (e) {
    $('personal').textContent = message(e)
  }
}
async function cancelMine(r, key) {
  if (
    busy ||
    !confirm(
      '撤销第 ' + r.crop_number + ' 棵的 ' + r.quantity + ' 份登记？空出的名额会按排队顺序分配。'
    )
  )
    return
  try {
    const { item } = await api('/mine', { token: key })
    if (item.quantity !== r.quantity || item.crop !== r.crop)
      throw Object.assign(new Error('登记已变化，请刷新后确认'), { status: 409 })
    await api('/cancel', { token: key, revision: item.revision })
    remember(r.id, null)
    mineDialog.close()
    if (edit?.id === r.id || !$('success').hidden) resetOrder()
    $('personal').textContent = '已撤销，名额已重新分配'
    await refresh()
  } catch (e) {
    $('linkHint').textContent = message(e)
  }
}
function privacyHint() {
  const id = $('wechat').value.trim().toLowerCase()
  const same = !!id && id === $('nick').value.trim().toLowerCase()
  $('wxHint').textContent = same ? '与公开昵称相同' : '仅管理员可见'
  $('wxNotice').hidden = !same && !(edit && !id)
  $('wxNotice').textContent = same
    ? '两项可以相同。群昵称会公开，其他人也能看到这个微信号。'
    : edit && !id
      ? '留空会保留原微信号。若昵称和微信号相同，微信号会随昵称公开。'
      : ''
}
$('nick').addEventListener('input', privacyHint)
$('wechat').addEventListener('input', privacyHint)
function exitEdit() {
  edit = null
  $('order').reset()
  privacyHint()
  $('wechat').placeholder = '填写微信号'
  $('wechat').required = true
  $('codeRow').hidden = false
  $('code').required = true
  $('stop').hidden = true
  $('send').textContent = '提交登记'
  token = makeToken()
  requestId = crypto.randomUUID()
}
$('stop').onclick = () => resetOrder()
// A pinned panel taller than the viewport prevents scrolling down to the submit button.
const formSide = document.querySelector('.form-side')
function fitPanel() {
  formSide.classList.toggle('fits', formSide.offsetHeight + 8 <= window.innerHeight)
}
new ResizeObserver(fitPanel).observe(formSide)
addEventListener('resize', fitPanel)
function preview() {
  const c = selected(),
    n = Number(qty.value)
  $('pickLabel').textContent = c ? title(c) : '点此选菜'
  const out = $('choice')
  out.replaceChildren()
  $('send').disabled =
    busy ||
    !c ||
    c.when <= now() ||
    (!c.open && (!edit || c.key !== edit.crop || n > edit.quantity))
  $('send').textContent = edit ? '保存修改' : busy ? '正在登记…' : '提交登记'
  if (!c) {
    out.append(
      node('span', catalog.some((x) => x.open) ? '请选择一棵菜' : '目前没有开放的菜，请留意清单')
    )
    return
  }
  const free = available(c),
    actual = Math.min(free, n)
  out.append(servingTime(c))
  if (hasPrice(c) && Number.isSafeInteger(n) && n > 0 && n <= 9999) {
    const existing = edit ? rows.find((r) => r.id === edit.id) : null
    const count = predictedCount(c, n, existing)
    if (!edit || existing) {
      out.append(node('div', totalText(c, count, true), 'amountDue'))
      if (count < n)
        out.append(
          node('div', '排队中的 ' + (n - count) + ' 份不计费，递补成功后再计入。', 'previewNote')
        )
    }
  }
  if (edit) {
    out.append(
      node(
        'div',
        !c.open
          ? '已暂停开放，只能减量或修改个人信息'
          : edit.crop === c.key
            ? '减量会释放名额，加量部分排到队尾'
            : '换菜会释放原名额，重新排队',
        'standby'
      )
    )
    return
  }
  if (Number.isInteger(n) && n > 0 && n <= 9999) {
    const extra = n - actual
    out.append(node('strong', estimate(n, free, c.waiting), extra ? 'standby' : 'amount'))
    if (extra && !hasPrice(c)) out.append(node('div', '有空位后按顺序自动递补。', 'previewNote'))
    $('send').textContent = busy ? '正在登记…' : actual ? '提交登记' : '提交排队申请'
  }
}
function draw() {
  const out = $('records')
  out.replaceChildren()
  const active = catalog.filter((c) => c.active)
  showOwned()
  $('overview').textContent =
    active.length +
    ' 棵待收 · 已开放 ' +
    active.filter((c) => c.open).length +
    ' 棵 · 满额后按顺序递补'
  for (const c of catalog) {
    const group = node('div', null, 'group')
    if (!c.open) group.classList.add('locked')
    const isOpen = openKey === c.key
    const b = button(
      '',
      () => {
        openKey = isOpen ? '' : c.key
        if (c.open && c.when > now()) crop.value = c.key
        draw()
        out.children[catalog.indexOf(c)].querySelector('button').focus({ preventScroll: true })
      },
      'summary'
    )
    b.setAttribute('aria-expanded', String(isOpen))
    if (c.key === crop.value) group.classList.add('selected')
    const left = node('span', null, 'cropTitle')
    left.append(node('strong', title(c)))
    if (info(c)) left.append(node('small', info(c)))
    left.append(servingTime(c))
    if (hasPrice(c)) left.append(node('span', unitPrice(c), 'cropPrice'))
    if (opensTime(c)) left.append(node('small', opensTime(c), 'openAt'))
    const right = node('span', null, 'totals')
    const free = available(c)
    right.append(
      node(
        'strong',
        c.open ? (free ? '剩 ' + free + ' 份' : '已满，可排队') : opensText(c),
        !c.open ? 'muted' : free ? 'amount' : 'standby'
      )
    )
    if (c.open || c.confirmed || c.waiting)
      right.append(node('small', '已确认 ' + c.confirmed + ' / ' + c.capacity + ' 份'))
    if (c.waiting) right.append(node('small', c.waiting + ' 份排队中', 'standby'))
    b.append(left, right, node('span', null, 'arrow'))
    group.append(b)
    if (isOpen) {
      const details = node('div', null, 'detail')
      const orders = rows.filter((r) => r.crop === c.key)
      if (orders.length) {
        const table = node('table', null, 'allocation')
        table.setAttribute('aria-label', title(c) + ' 的登记明细')
        const header = table.createTHead().insertRow()
        for (const t of ['群昵称', '申请', '已确认', '排队中']) {
          const th = node('th', t)
          th.scope = 'col'
          header.append(th)
        }
        const list = table.createTBody()
        for (const r of orders) {
          const tr = list.insertRow()
          const nick = node('th', r.nickname)
          nick.scope = 'row'
          tr.append(
            nick,
            node('td', r.quantity + ' 份'),
            node('td', r.confirmed + ' 份', r.confirmed ? 'confirmed' : 'zero'),
            node('td', r.waiting + ' 份', r.waiting ? 'standby' : 'zero')
          )
        }
        details.append(table)
        if (c.waiting) details.append(node('div', queueNote, 'queueHelp'))
      }
      if (!orders.length) details.append(node('p', '还没有人登记这棵菜'))
      if (c.open)
        details.append(
          button(
            free ? '登记这棵菜 →' : '申请排队 →',
            () => {
              crop.value = c.key
              if (!$('success').hidden) resetOrder()
              preview()
              $('nick').focus()
              $('order').scrollIntoView({ block: 'center', behavior: 'smooth' })
            },
            'pick'
          )
        )
      group.append(details)
    }
    out.append(group)
  }
  if ($('picker').open) renderPicker()
  if (!catalog.length) out.append(node('p', '暂时没有待收的菜', 'empty'))
  preview()
}
// Expire on the server clock even while a request is pending or offline.
function prune() {
  const time = now()
  const next = catalog.filter((c) => c.active && c.when > time)
  if (next.length === catalog.length) return false
  catalog = next
  const ranks = new Map()
  catalog.forEach((c, i) => {
    c.number = i + 1
    ranks.set(c.key, c.number)
  })
  rows = rows.filter((r) => ranks.has(r.crop))
  for (const r of rows) r.crop_number = ranks.get(r.crop)
  return true
}
function showReceipt(c, r) {
  const box = $('outcome')
  box.dataset.crop = c.key
  box.dataset.id = r.id
  box.replaceChildren(node('strong', title(c)), node('div', statusText(r)), servingTime(c))
  if (hasPrice(c)) box.append(node('div', totalText(c, r.confirmed, false), 'amountDue'))
  if (r.waiting) box.append(node('div', queueNote, 'queueHelp'))
}
function syncSelection(old) {
  if (edit && !catalog.some((c) => c.key === edit.crop)) {
    exitEdit()
    $('personal').textContent = '原登记已截止'
  }
  if (!$('success').hidden) {
    const c = catalog.find((c) => c.key === $('outcome').dataset.crop)
    const r = rows.find((r) => String(r.id) === $('outcome').dataset.id)
    if (c && r) showReceipt(c, r)
    else {
      $('success').hidden = true
      $('order').hidden = false
      $('outcome').replaceChildren()
    }
  }
  pickOptions(old)
  draw()
}
function expireNow() {
  if (!prune()) return false
  syncSelection(crop.value)
  return true
}
async function refresh() {
  if (loading || busy) return
  loading = true
  $('refresh').disabled = true
  try {
    const data = await api('/meals')
    const old = crop.value
    apply(data)
    prune()
    $('loading').textContent = ''
    syncSelection(old)
  } catch (e) {
    $('loading').textContent = message(e) + '，请刷新清单'
  } finally {
    loading = false
    $('refresh').disabled = false
  }
}
function resetOrder() {
  $('success').hidden = true
  $('order').hidden = false
  $('problem').textContent = ''
  const old = crop.value
  exitEdit()
  pickOptions(old)
  $('nick').focus()
  controls()
  draw()
}
function step(n) {
  qty.value = Math.min(9999, Math.max(1, Math.floor(Number(qty.value) || 0) + n))
  controls()
}
function controls() {
  $('minus').disabled = Number(qty.value) <= 1
  $('plus').disabled = Number(qty.value) >= 9999
  preview()
}
$('minus').onclick = () => step(-1)
$('plus').onclick = () => step(1)
qty.oninput = controls
controls()
$('refresh').onclick = refresh
$('more').onclick = resetOrder

$('order').onsubmit = async (e) => {
  e.preventDefault()
  if (busy) return
  privacyHint()
  const c = selected()
  if (!c) {
    $('choose').click()
    return
  }
  const data = {
    token: edit?.token || token,
    revision: edit?.revision,
    id: requestId,
    nickname: $('nick').value.trim(),
    wechat: $('wechat').value.trim(),
    quantity: Number(qty.value),
    crop: c.key,
    code: $('code').value,
  }
  busy = true
  $('send').disabled = true
  $('send').textContent = '正在登记…'
  $('problem').textContent = ''
  let reload = false
  try {
    const receipt = await api(edit ? '/amend' : '/submit', data)
    remember(receipt.id, data.token)
    $('success').querySelector('h3').textContent = edit ? '修改成功' : '登记成功'
    $('personal').textContent = ''
    showReceipt(c, receipt)
    exitEdit()
    $('code').value = ''
    $('wechat').value = ''
    $('order').hidden = true
    $('success').hidden = false
    $('success').querySelector('h3').focus()
    pickOptions(c.key)
    openKey = c.key
    reload = true
  } catch (e) {
    $('problem').textContent = message(e)
    if (e.status === 403) {
      $('code').value = ''
      $('code').focus()
    }
    if (e.status === 409) reload = true
  } finally {
    busy = false
    controls()
  }
  if (reload) await refresh()
}
const fromLink = location.hash.match(/^#edit=([0-9a-f]{64})$/)?.[1]
if (fromLink) {
  history.replaceState(null, '', '/')
  openMine(fromLink)
} else refresh()
setInterval(() => {
  if (
    !document.hidden &&
    (expireNow() || catalog.some((c) => !c.open && c.opens !== null && c.opens <= now()))
  )
    refresh()
}, 1000)
setInterval(() => {
  if (!document.hidden) refresh()
}, 30000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    expireNow()
    refresh()
  }
})
