import React from 'react';
import { Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom';
import { sesion } from './api.js';
import Login from './pages/Login.jsx';
import Inicio from './pages/Inicio.jsx';
import PanelEvaluador from './pages/PanelEvaluador.jsx';
import FormularioEvaluacion from './pages/FormularioEvaluacion.jsx';
import Colaboradores from './pages/Colaboradores.jsx';
import Usuarios from './pages/Usuarios.jsx';
import PanelAdmin from './pages/PanelAdmin.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Reportes from './pages/Reportes.jsx';
import Auditoria from './pages/Auditoria.jsx';

// Guard de sesión + rol: las rutas declaran qué roles las ven; el backend
// vuelve a verificar todo (la UI solo evita pantallas sin sentido).
function Protegida({ roles, children }) {
  const u = sesion.usuario();
  if (!u) return <Navigate to="/" replace />;
  if (roles && !roles.includes(u.rol)) return <Navigate to="/evaluaciones" replace />;
  return children;
}

// Navegación declarada una sola vez: cada ítem sabe a qué roles se muestra.
// El backend vuelve a validar todo — esto solo evita mostrar pantallas sin sentido.
const NAV = [
  { to: '/inicio', label: 'Inicio', roles: ['administrador'] },
  { to: '/evaluaciones', label: 'Evaluaciones', roles: ['administrador', 'evaluador', 'lectura'] },
  { to: '/colaboradores', label: 'Colaboradores', roles: ['administrador'] },
  { to: '/usuarios', label: 'Usuarios', roles: ['administrador'] },
  { to: '/admin', label: 'Períodos', roles: ['administrador'] },
  { to: '/analitica', label: 'Analítica', roles: ['administrador'] },
  { to: '/reportes', label: 'Reportes', roles: ['administrador'] },
  { to: '/auditoria', label: 'Auditoría', roles: ['administrador'] },
];

function iniciales(nombre) {
  return (nombre || '')
    .split(' ').filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
}

export default function App() {
  // App no tiene estado propio de sesión: sesion.usuario() lee localStorage en
  // cada render. useLocation() nos suscribe a los cambios de ruta del router,
  // así que al hacer login (que navega a otra ruta) App SÍ vuelve a
  // renderizarse y el sidebar aparece sin necesidad de recargar la página.
  useLocation();
  const u = sesion.usuario();
  return (
    <div className="shell">
      {u && (
        <aside className="sidebar">
          <div className="logo">tipti</div>
          <nav>
            {NAV.filter((item) => item.roles.includes(u.rol)).map((item) => (
              <NavLink key={item.to} to={item.to}
                className={({ isActive }) => isActive ? 'activo' : ''}>{item.label}</NavLink>
            ))}
          </nav>
          <div className="cerrar-sesion">
            <a href="#" onClick={(e) => { e.preventDefault(); sesion.cerrar(); }}>Cerrar sesión</a>
          </div>
        </aside>
      )}
      <div className="main-col">
        {u && (
          <header className="header-bar">
            <div className="usuario">
              <div className="nombre">{u.nombre}<span><span className="badge-rol">{u.rol}</span></span></div>
              <div className="avatar" aria-hidden="true">{iniciales(u.nombre)}</div>
            </div>
          </header>
        )}
        <main className="contenido">
          <Routes>
            <Route path="/" element={<Login />} />
            <Route path="/inicio" element={<Protegida roles={['administrador']}><Inicio /></Protegida>} />
            <Route path="/evaluaciones" element={<Protegida><PanelEvaluador /></Protegida>} />
            <Route path="/evaluaciones/:id" element={<Protegida><FormularioEvaluacion /></Protegida>} />
            <Route path="/colaboradores" element={<Protegida roles={['administrador']}><Colaboradores /></Protegida>} />
            <Route path="/usuarios" element={<Protegida roles={['administrador']}><Usuarios /></Protegida>} />
            <Route path="/admin" element={<Protegida roles={['administrador']}><PanelAdmin /></Protegida>} />
            <Route path="/analitica" element={<Protegida roles={['administrador']}><Dashboard /></Protegida>} />
            <Route path="/reportes" element={<Protegida roles={['administrador']}><Reportes /></Protegida>} />
            <Route path="/auditoria" element={<Protegida roles={['administrador']}><Auditoria /></Protegida>} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
