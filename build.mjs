import fs from 'node:fs'
const file = (name) => new URL(name, import.meta.url)
const read = (name) => fs.readFileSync(file(name), 'utf8')
const template = read('index.html')
  .replace('<!--garden-->', () => read('garden.svg'))
  .replace('/*style*/', () => read('style.css'))
function render(privatePage) {
  const js = read('common.js') + '\n' + read(privatePage ? 'admin.js' : 'client.js')
  new Function(js)
  const html = privatePage
    ? template
        .replace(/<div class="layout"[\s\S]*?(?=<section id="admin")/, '')
        .replace('<!--return-->', '<a href="/">返回吃菜登记</a>')
        .replace('<title>吃菜登记簿', '<title>吃菜管理后台')
    : template.replace(/<section id="admin"[\s\S]*?(?=<\/main>)/, '').replace('<!--return-->', '')
  return html.replace('/*client*/', () => js)
}
const schema = read('schema.sql')
  .replace(/^--.*$/gm, '')
  .split(/;\s*(?=CREATE|$)/)
  .map((s) => s.trim())
  .filter(Boolean)
const bundle =
  'const schema = ' +
  JSON.stringify(schema) +
  ';\n' +
  read('server.mjs') +
  '\nconst PAGE = ' +
  JSON.stringify(render(false)) +
  ';\nconst ADMIN = ' +
  JSON.stringify(render(true)) +
  ';\n'
fs.writeFileSync(file('worker.mjs'), bundle)
