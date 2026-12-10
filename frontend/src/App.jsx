import React, { useEffect, useState } from 'react';
import { Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom';
import { sesion } from './api.js';
import { cargarConfigEmpresa, configEmpresa } from './empresa.js';
import Login from './pages/Login.jsx';
import Inicio from './pages/Inicio.jsx';
import PanelEvaluador from './pages/PanelEvaluador.jsx';
import FormularioEvaluacion from './pages/FormularioEvaluacion.jsx';
import DefinicionObjetivos from './pages/DefinicionObjetivos.jsx';
import ObjetivosEvaluacion from './pages/ObjetivosEvaluacion.jsx';
import Colaboradores from './pages/Colaboradores.jsx';
import Asignaciones from './pages/Asignaciones.jsx';
import Usuarios from './pages/Usuarios.jsx';
import PanelAdmin from './pages/PanelAdmin.jsx';
import Dashboard from './pages/Dashboard.jsx';
import PlantillasObjetivos from './pages/PlantillasObjetivos.jsx';
import CatalogoCursos from './pages/CatalogoCursos.jsx';
import Reportes from './pages/Reportes.jsx';
import Auditoria from './pages/Auditoria.jsx';
import ConfiguracionNegocio from './pages/ConfiguracionNegocio.jsx';
import Administradores from './pages/Administradores.jsx';
import { SUPERADMIN, ADMIN, EVALUADOR, LECTURA, inicioPara, etiquetaRol } from './roles.js';

// Guard de sesión + rol: las rutas declaran qué roles las ven; el backend
// vuelve a verificar todo (la UI solo evita pantallas sin sentido). Quien no
// tiene la pantalla va a SU inicio, no a una ruta fija que podría darle 403.
function Protegida({ roles, children }) {
  const u = sesion.usuario();
  if (!u) return <Navigate to="/" replace />;
  if (roles && !roles.includes(u.rol)) return <Navigate to={inicioPara(u.rol)} replace />;
  return children;
}

// Navegación declarada una sola vez: cada ítem sabe a qué roles se muestra.
// SEPARACIÓN DE FUNCIONES: el superadministrador (Sistemas) solo ve la
// configuración de la instalación y las cuentas de administrador; el
// administrador (RRHH) ve todo lo operativo y nada de lo anterior.
const NAV = [
  { to: '/configuracion', label: 'Configuración del negocio', roles: [SUPERADMIN] },
  { to: '/administradores', label: 'Cuentas de RRHH', roles: [SUPERADMIN] },
  { to: '/inicio', label: 'Inicio', roles: [ADMIN] },
  { to: '/objetivos', label: 'Objetivos', roles: [ADMIN, EVALUADOR] },
  { to: '/plantillas-objetivos', label: 'Objetivos de mi equipo', roles: [EVALUADOR] },
  { to: '/evaluaciones', label: 'Evaluaciones', roles: [ADMIN, EVALUADOR, LECTURA] },
  { to: '/colaboradores', label: 'Colaboradores', roles: [ADMIN] },
  { to: '/asignaciones', label: 'Asignaciones', roles: [ADMIN] },
  { to: '/usuarios', label: 'Usuarios', roles: [ADMIN] },
  { to: '/admin', label: 'Períodos', roles: [ADMIN] },
  { to: '/analitica', label: 'Analítica', roles: [ADMIN, LECTURA] },
  { to: '/cursos', label: 'Cursos', roles: [ADMIN] },
  { to: '/reportes', label: 'Reportes', roles: [ADMIN] },
  { to: '/auditoria', label: 'Auditoría', roles: [ADMIN] },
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
  // Marca de empresa (Fase 1 de generalización): se carga una vez al montar
  // (GET /config-empresa es público) y aplica --naranja* dinámicamente; el
  // logo/nombre se leen del cache local mientras tanto para no parpadear.
  const [empresa, setEmpresa] = useState(configEmpresa());
  useEffect(() => { cargarConfigEmpresa().then((cfg) => cfg && setEmpresa(cfg)); }, []);

  return (
    <div className="shell">
      {u && (
        <aside className="sidebar">
          <div className="logo">
            {empresa?.logo_imagen
              ? <img src={empresa.logo_imagen} alt="logo" style={{ maxHeight: 32, maxWidth: 120, objectFit: 'contain' }} />
              : (empresa?.logo_texto || 'tipti')}
          </div>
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
              <div className="nombre">{u.nombre}<span><span className="badge-rol">{etiquetaRol(u.rol)}</span></span></div>
              <div className="avatar" aria-hidden="true">{iniciales(u.nombre)}</div>
            </div>
          </header>
        )}
        <main className="contenido">
          <Routes>
            <Route path="/" element={<Login />} />
            <Route path="/configuracion" element={<Protegida roles={[SUPERADMIN]}><ConfiguracionNegocio /></Protegida>} />
            <Route path="/administradores" element={<Protegida roles={[SUPERADMIN]}><Administradores /></Protegida>} />
            <Route path="/inicio" element={<Protegida roles={[ADMIN]}><Inicio /></Protegida>} />
            <Route path="/evaluaciones" element={<Protegida roles={[ADMIN, EVALUADOR, LECTURA]}><PanelEvaluador /></Protegida>} />
            <Route path="/evaluaciones/:id" element={<Protegida roles={[ADMIN, EVALUADOR, LECTURA]}><FormularioEvaluacion /></Protegida>} />
            <Route path="/objetivos" element={<Protegida roles={[ADMIN, EVALUADOR]}><DefinicionObjetivos /></Protegida>} />
            <Route path="/evaluaciones/:id/objetivos" element={<Protegida roles={[ADMIN, EVALUADOR]}><ObjetivosEvaluacion /></Protegida>} />
            <Route path="/colaboradores" element={<Protegida roles={[ADMIN]}><Colaboradores /></Protegida>} />
            <Route path="/asignaciones" element={<Protegida roles={[ADMIN]}><Asignaciones /></Protegida>} />
            <Route path="/usuarios" element={<Protegida roles={[ADMIN]}><Usuarios /></Protegida>} />
            <Route path="/admin" element={<Protegida roles={[ADMIN]}><PanelAdmin /></Protegida>} />
            <Route path="/analitica" element={<Protegida roles={[ADMIN, LECTURA]}><Dashboard /></Protegida>} />
            <Route path="/plantillas-objetivos" element={<Protegida roles={[EVALUADOR]}><PlantillasObjetivos /></Protegida>} />
            <Route path="/cursos" element={<Protegida roles={[ADMIN]}><CatalogoCursos /></Protegida>} />
            <Route path="/reportes" element={<Protegida roles={[ADMIN]}><Reportes /></Protegida>} />
            <Route path="/auditoria" element={<Protegida roles={[ADMIN]}><Auditoria /></Protegida>} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
