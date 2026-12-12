// Node 22+ y Edge local. API simulada; verifica la interfaz compilada, no el backend.
// npm run build; node tests/interfaz-simple.browser.cjs
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const perfil = path.join(root, 'node_modules/.cache/interfaz-simple-edge-' + Date.now());
fs.mkdirSync(perfil, { recursive: true });
let browser, ws, server, count = 0, failNext = false;
const cambios = [];
const personas = [
  { cedula: 'gerente', nombre_completo: 'Gerente General', correo: 'gerente@example.com', no_sujeto_evaluacion: true },
  { cedula: 'ana', nombre_completo: 'Ana Prueba', correo: 'ana@example.com', formato_codigo: 'F1', formato_activo: true, correo_evaluador: 'gerente@example.com', jefe_reporte: 'Gerente General', evaluador_valido: true },
  { cedula: 'pendiente', nombre_completo: 'Colaborador Pendiente', correo: 'pendiente@example.com' },
];
const formatos = [{ codigo: 'F1', nombre: 'Formato 1', activo: true }, { codigo: 'F2', nombre: 'Formato 2', activo: true }];
const evaluadores = [{ cedula: 'gerente', nombre_completo: 'Gerente General', correo: 'gerente@example.com' }, { cedula: 'otro', nombre_completo: 'Otro Evaluador', correo: 'otro@example.com' }];
const pausa = ms => new Promise(r => setTimeout(r, ms));
async function hasta(fn) { for (let n = 0; n < 100; n++) { if (await fn()) return; await pausa(50); } throw Error('Tiempo agotado'); }
async function check(nombre, fn) { await fn(); console.log('UI OK: ' + nombre); count++; }
async function main() {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      let data = [];
      if (req.method === 'PATCH') {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw); cambios.push({ ruta: url.pathname, body });
        if (failNext) { failNext = false; res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Error de prueba visible junto al botón' })); }
        const persona = personas.find(c => c.cedula === url.pathname.split('/')[3]);
        Object.assign(persona, body);
        if (url.pathname.endsWith('/datos')) { persona.formato_activo = true; persona.evaluador_valido = !!body.correo_evaluador; }
        data = persona;
      } else if (url.pathname === '/api/asignaciones') data = personas;
      else if (url.pathname.endsWith('/evaluadores')) data = evaluadores;
      else if (url.pathname === '/api/formatos') data = url.search ? [] : formatos;
      else if (url.pathname === '/api/auth/me') data = { usuario: { rol: 'administrador', nombre: 'Admin' } };
      else if (url.pathname === '/api/config-empresa') data = { nombre_empresa: 'Prueba UI', nombre_sistema: 'Evaluaciones', color_primario: '#F26A21', frecuencia_evaluacion: 'trimestral', periodos_por_anio: 4, dias_activacion_periodo: 60 };
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(data));
    }
    const file = url.pathname.startsWith('/assets/') ? path.join(root, 'dist', path.basename(path.dirname(url.pathname)), path.basename(url.pathname)) : path.join(root, 'dist/index.html');
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  browser = spawn(process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + perfil, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  browser.on('error', e => console.error(e.message));
  await hasta(() => fs.existsSync(path.join(perfil, 'DevToolsActivePort')));
  const port = fs.readFileSync(path.join(perfil, 'DevToolsActivePort'), 'utf8').split('\n')[0];
  const target = await (await fetch('http://127.0.0.1:' + port + '/json/new?' + base, { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', e => { const data = JSON.parse(e.data); if (pending.has(data.id)) { const { resolve, reject } = pending.get(data.id); pending.delete(data.id); if (data.error) reject(Error(JSON.stringify(data.error))); else resolve(data.result); } });
  const cdp = (method, params) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  const run = async expression => { const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
  await cdp('Page.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('token','prueba-ui');window.alert=()=>{throw Error('Diálogo inesperado')};" });
  await cdp('Page.navigate', { url: base + '/asignaciones' });
  await hasta(() => run("document.querySelectorAll('tbody tr').length === 3"));
  const set = async (selector, value, tag = 'HTMLInputElement') => run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(${tag}.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event(${JSON.stringify(tag === 'HTMLSelectElement' ? 'change' : 'input')},{bubbles:true})); })()`);
  const click = text => run(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);
  await check('tabla y estado de cima sin aviso de sin formato', async () => {
    const texto = await run('document.body.innerText'); assert.ok(texto.includes('No sujeto a evaluación')); assert.ok(texto.includes('1 colaboradores tienen asignaciones pendientes'));
    assert.ok(!texto.includes('Asignación masiva')); assert.equal(await run("document.querySelectorAll('input[type=checkbox]').length"), 0);
  });
  await check('búsqueda por correo', async () => { await set('input[placeholder]', 'ana@example.com'); await hasta(() => run("document.querySelectorAll('tbody tr').length === 1")); assert.ok((await run("document.querySelector('tbody').innerText")).includes('Ana Prueba')); });
  await check('filtro no sujeto', async () => { await set('input[placeholder]', ''); await set('.fila-form select', 'no_sujeto_evaluacion', 'HTMLSelectElement'); await hasta(() => run("document.querySelectorAll('tbody tr').length === 1")); assert.ok((await run("document.querySelector('tbody').innerText")).includes('Gerente General')); });
  await set('.fila-form select', '', 'HTMLSelectElement'); await set('input[placeholder]', 'ana');
  await hasta(() => run("document.querySelectorAll('tbody tr').length === 1")); await click('Editar');
  await check('cambiar selectores no guarda hasta pulsar guardar', async () => { await set('section select', 'F2', 'HTMLSelectElement'); assert.equal(cambios.length, 0); });
  await check('guardado conjunto en una sola petición', async () => {
    await run("(() => { const el=document.querySelectorAll('section select')[1]; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'otro@example.com');el.dispatchEvent(new Event('change',{bubbles:true})); })()");
    await click('Guardar formato y evaluador'); await hasta(() => run("document.querySelector('[role=alert]')?.textContent.includes('Cambios guardados')"));
    assert.equal(cambios.length, 1); assert.deepEqual(cambios[0], { ruta: '/api/asignaciones/ana/datos', body: { formato_codigo: 'F2', correo_evaluador: 'otro@example.com' } });
  });
  await check('editor antes de la tabla (visible con muchas filas)', async () => {
    assert.equal(await run("!!(document.querySelector('section[aria-label]').compareDocumentPosition(document.querySelector('table')) & Node.DOCUMENT_POSITION_FOLLOWING)"), true);
  });
  // IS-R03: el error del guardado conjunto, dentro de SU formulario y con estilo de error.
  await check('error del backend visible junto al guardado', async () => { failNext = true; await click('Guardar formato y evaluador'); await hasta(() => run("document.querySelector('section form [role=alert].error')?.textContent.includes('Error de prueba')")); });
  await check('marca exige motivo y se guarda por separado', async () => {
    assert.equal(await run("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Marcar no sujeto')).disabled"), true);
    await set('section input', 'Cima de la organización'); await click('Marcar no sujeto a evaluación');
    await hasta(() => run("document.querySelector('section')?.innerText.includes('Volver a sujeto')"));
    assert.deepEqual(cambios.at(-1).body, { no_sujeto_evaluacion: true, motivo: 'Cima de la organización' });
  });
  await check('cancelar/cerrar editor no envía cambios', async () => { const n = cambios.length; await click('Cerrar editor'); assert.equal(await run("document.querySelector('section[aria-label]') === null"), true); assert.equal(cambios.length, n); });
  await cdp('Page.navigate', { url: base + '/admin' });
  await hasta(() => run("document.body.innerText.includes('Períodos de evaluación')"));
  await check('administración sin controles de frecuencia ni días', async () => { assert.equal(await run("document.querySelector('#frecuencia-ciclo,#dias-activacion') === null"), true); const texto = await run('document.body.innerText'); assert.ok(!texto.includes('Guardar ciclo')); assert.ok(!texto.includes('Frecuencia vigente')); });
  console.log('Comprobaciones navegador: ' + count);
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => { if (ws) ws.close(); if (browser) browser.kill(); if (server) await new Promise(r => server.close(r)); });
