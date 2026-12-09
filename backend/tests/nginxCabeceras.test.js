// RNF-01 (ZAP baseline 2026-12-09): la SPA sale con cabeceras de seguridad.
const fs = require('fs');
const path = require('path');
const conf = fs.readFileSync(path.join(__dirname, '../../frontend/nginx.conf'), 'utf8');
const bloque = (inicio) => conf.slice(conf.indexOf(inicio), conf.indexOf('}', conf.indexOf(inicio)));

test.each(['Content-Security-Policy', 'X-Frame-Options', 'X-Content-Type-Options', 'Strict-Transport-Security',
  'Referrer-Policy', 'Permissions-Policy', 'Cross-Origin-Opener-Policy', 'Cache-Control'])(
  'la SPA envía %s', (cabecera) => {
    expect(bloque('location / {')).toMatch(new RegExp(`add_header ${cabecera} .* always;`));
  });

test('la CSP no permite scripts inline ni ser embebida', () => {
  const csp = conf.match(/set \$csp "([^"]+)"/)[1];
  expect(csp).toMatch(/script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client;/);
  expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  expect(csp).toMatch(/frame-ancestors 'none'/);
  expect(csp).toMatch(/object-src 'none'/);
});

test('la API no recibe cabeceras duplicadas de Nginx (las pone helmet)', () => {
  expect(bloque('location /api/ {')).not.toMatch(/add_header/);
});
