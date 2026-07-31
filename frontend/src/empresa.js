// ============================================================================
// empresa.js — Configuración de empresa (marca del cliente), Fase 1 de
// generalización del producto: Tipti es el primer cliente, no algo fijo en
// el código. GET /config-empresa es público (el login lo necesita antes de
// que exista una sesión), así que se puede llamar en cualquier momento con
// el mismo cliente api.js.
// ============================================================================
import { api } from './api.js';

function mezclar(hex, objetivo, factor) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const canal = (c) => Math.round(c + (objetivo - c) * factor).toString(16).padStart(2, '0');
  return `#${canal(r)}${canal(g)}${canal(b)}`;
}

// El color primario define TODA la paleta naranja actual: --naranja-suave y
// --naranja-oscuro se derivan por mezcla (con blanco / con negro), igual que
// el PDF en el backend. Así theme.css se retematiza completo sin tocar sus
// ~30 usos de var(--naranja*).
export function aplicarColorPrimario(hex) {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return;
  const root = document.documentElement.style;
  root.setProperty('--naranja', hex);
  root.setProperty('--naranja-suave', mezclar(hex, 255, 0.88));
  root.setProperty('--naranja-oscuro', mezclar(hex, 0, 0.18));
}

export const configEmpresa = () => JSON.parse(localStorage.getItem('config_empresa') || 'null');

// Se llama una vez al montar App (y desde el editor tras guardar cambios).
// Se cachea en localStorage para pintar el login instantáneo en visitas
// siguientes, incluso si la petición aún no responde.
export async function cargarConfigEmpresa() {
  try {
    const cfg = await api('/config-empresa');
    localStorage.setItem('config_empresa', JSON.stringify(cfg));
    aplicarColorPrimario(cfg.color_primario);
    if (cfg.nombre_sistema) document.title = `${cfg.nombre_empresa} · ${cfg.nombre_sistema}`;
    return cfg;
  } catch {
    const cache = configEmpresa();
    if (cache) aplicarColorPrimario(cache.color_primario);
    return cache;
  }
}
