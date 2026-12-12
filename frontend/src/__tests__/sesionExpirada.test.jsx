import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import App from '../App.jsx';
import { AuthProvider } from '../auth.jsx';
import { api } from '../api.js';

// ============================================================================
// Bug 2026-12-12: con un token vencido, el layout protegido (menú + nombre/rol)
// se pintaba con el usuario guardado en localStorage y el login aparecía dentro.
// Estas pruebas simulan el backend con fetch y verifican el flujo nuevo.
// ============================================================================
const json = (status, data) => Promise.resolve(new Response(JSON.stringify(data),
  { status, headers: { 'Content-Type': 'application/json' } }));

let ubicacion = null;
function Ubicacion() { ubicacion = useLocation(); return null; }

function montar(ruta, backend) {
  global.fetch = vi.fn((url, opciones = {}) => backend(String(url), opciones));
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <AuthProvider><App /><Ubicacion /></AuthProvider>
    </MemoryRouter>,
  );
}

const config = { nombre_sistema: 'Evaluación de Desempeño', metodo_acceso: 'correo' };

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); ubicacion = null;
  // Restos de la sesión anterior: un token ya vencido y el usuario cacheado por
  // versiones anteriores de la app.
  localStorage.setItem('token', 'token-vencido');
  localStorage.setItem('usuario', JSON.stringify({ nombre: 'Usuario Anterior', rol: 'administrador' }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('sesión vencida al abrir la app', () => {
  test('no pinta el layout ni datos del usuario anterior y lleva a /login con aviso', async () => {
    let resolverMe;
    const { container } = montar('/inicio', (url) => {
      if (url.endsWith('/api/auth/me')) {
        return new Promise((r) => { resolverMe = () => r(json(401, { error: 'Tu sesión ya no es válida. Vuelve a iniciar sesión.' })); });
      }
      if (url.endsWith('/api/config-empresa')) return json(200, config);
      return json(200, []);
    });

    // Mientras se valida con el backend: loader, sin menú ni usuario anterior.
    expect(screen.getByRole('status').textContent).toMatch(/Verificando tu sesión/);
    expect(container.querySelector('.sidebar')).toBeNull();
    expect(container.querySelector('.header-bar')).toBeNull();
    expect(container.textContent).not.toMatch(/Usuario Anterior/);
    const me = global.fetch.mock.calls.find(([u]) => u === '/api/auth/me');
    expect(me[1].headers.Authorization).toBe('Bearer token-vencido');

    resolverMe();

    expect(await screen.findByText('Tu sesión expiró. Vuelve a iniciar sesión.')).toBeTruthy();
    await waitFor(() => expect(ubicacion.pathname).toBe('/login'));
    expect(container.querySelector('.sidebar')).toBeNull();
    expect(container.querySelector('.header-bar')).toBeNull();
    expect(container.textContent).not.toMatch(/Usuario Anterior|Cerrar sesión/);
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('usuario')).toBeNull();
  });

  test('sin token no consulta /auth/me y va directo al login, sin aviso', async () => {
    localStorage.clear();
    const { container } = montar('/evaluaciones', (url) => (url.endsWith('/api/config-empresa') ? json(200, config) : json(200, [])));
    await waitFor(() => expect(ubicacion.pathname).toBe('/login'));
    expect(global.fetch.mock.calls.some(([u]) => u.endsWith('/auth/me'))).toBe(false);
    expect(container.querySelector('.sidebar')).toBeNull();
    expect(container.textContent).not.toMatch(/Tu sesión expiró/);
  });
});

describe('sesión válida', () => {
  test('el nombre y el rol salen del backend, no de localStorage', async () => {
    const { container } = montar('/administradores', (url) => {
      if (url.endsWith('/api/auth/me')) return json(200, { usuario: { nombre: 'Ana Vigente', rol: 'superadministrador', correo: 'ana@x.com', cedula: '1' } });
      if (url.endsWith('/api/config-empresa')) return json(200, config);
      return json(200, []);
    });
    await waitFor(() => expect(container.querySelector('.sidebar')).not.toBeNull());
    expect(container.querySelector('.header-bar').textContent).toMatch(/Ana Vigente/);
    expect(container.querySelector('.header-bar').textContent).toMatch(/Admin/);
    expect(container.textContent).not.toMatch(/Usuario Anterior/);
    expect(localStorage.getItem('usuario')).toBeNull();
    expect(localStorage.getItem('token')).toBe('token-vencido');
  });

  test('un 401 a mitad de sesión resetea el contexto y lleva a /login con replace', async () => {
    let vencido = false;
    const { container } = montar('/administradores', (url) => {
      if (url.endsWith('/api/auth/me')) return json(200, { usuario: { nombre: 'Ana Vigente', rol: 'superadministrador' } });
      if (url.endsWith('/api/config-empresa')) return json(200, config);
      if (url.endsWith('/api/algo') && vencido) return json(401, { error: 'x' });
      return json(200, []);
    });
    await waitFor(() => expect(container.querySelector('.sidebar')).not.toBeNull());
    vencido = true;
    let resuelta = false;
    api('/algo').then(() => { resuelta = true; });
    await waitFor(() => expect(ubicacion.pathname).toBe('/login'));
    expect(ubicacion.key).toBeDefined();
    expect(container.querySelector('.sidebar')).toBeNull();
    expect(container.textContent).not.toMatch(/Ana Vigente/);
    expect(await screen.findByText('Tu sesión expiró. Vuelve a iniciar sesión.')).toBeTruthy();
    expect(localStorage.getItem('token')).toBeNull();
    expect(resuelta).toBe(false);   // la pantalla que pidió no recibe un undefined
  });
});
