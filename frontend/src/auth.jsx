import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, alExpirarSesion, guardarToken, hayToken, limpiarRestosAntiguos } from './api.js';

// ============================================================================
// Contexto de autenticación (2026-12-12).
// Bug corregido: con la sesión vencida, la app pintaba el menú y el nombre/rol
// guardados en localStorage y el login aparecía DENTRO del layout. Ahora:
//   1. Al iniciar, si hay token, se valida con GET /auth/me antes de mostrar
//      cualquier ruta protegida ('validando' → loader).
//   2. El usuario y el rol vienen de la respuesta del backend; en el navegador
//      solo se guarda el token.
//   3. Un 401 en cualquier petición (interceptor de api.js) llega aquí: se
//      resetea el contexto y se navega a /login con replace.
// estado: 'validando' | 'autenticado' | 'anonimo' | 'error' (no se pudo
// consultar al backend: no se muestra nada protegido, se ofrece reintentar).
// ============================================================================
const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const navegar = useNavigate();
  const [estado, setEstado] = useState(() => { limpiarRestosAntiguos(); return hayToken() ? 'validando' : 'anonimo'; });
  const [usuario, setUsuario] = useState(null);

  const validar = useCallback(() => {
    if (!hayToken()) { setUsuario(null); setEstado('anonimo'); return Promise.resolve(); }
    setEstado('validando');
    // Un 401 no llega a este .then/.catch: lo resuelve el interceptor
    // (la promesa queda pendiente y el manejador de abajo resetea todo).
    return api('/auth/me')
      .then((r) => {
        if (r?.usuario?.rol) { setUsuario(r.usuario); setEstado('autenticado'); }
        else { setUsuario(null); setEstado('anonimo'); }
      })
      .catch(() => { setUsuario(null); setEstado('error'); });
  }, []);

  useEffect(() => { validar(); }, [validar]);

  // Interceptor global de 401 → reset del contexto y /login con replace.
  useEffect(() => alExpirarSesion(() => {
    setUsuario(null);
    setEstado('anonimo');
    navegar('/login', { replace: true });
  }), [navegar]);

  // Tras un login correcto: el backend acaba de devolver token y usuario.
  const iniciarSesion = useCallback(({ token, usuario: u }) => {
    guardarToken(token);
    setUsuario(u);
    setEstado('autenticado');
  }, []);

  return (
    <AuthContext.Provider value={{ estado, usuario, iniciarSesion, reintentar: validar }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth fuera de <AuthProvider>');
  return ctx;
}
