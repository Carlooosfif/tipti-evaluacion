// ============================================================================
// services/motor.service.js — MOTOR DE CÁLCULO DIRIGIDO POR METADATOS
// ----------------------------------------------------------------------------
// Replica exactamente la lógica de los archivos fuente de Tipti (RB-08):
//
//  puntaje_objetivos      = promedio ponderado de las escalas de cada KPI,
//                           donde escala = conversión del % de cumplimiento
//                           mediante los rangos de escalas_cumplimiento.
//  puntaje_competencias   = promedio de los promedios por competencia
//                           (fórmula AVERAGE(L61..L96) de los archivos:
//                           media de las 6 medias, NO media de los 24 ítems).
//  puntaje_comportamientos= promedio simple de los ítems.
//  puntaje_final          = Σ (puntaje_sección × peso_sección) / 100
//                           usando los PESOS SNAPSHOT de la evaluación.
//
// Ninguna ponderación ni umbral está codificada aquí: todo llega como datos.
// ============================================================================
const round2 = (v) => Math.round(v * 100) / 100;

// Conversión cumplimiento -> escala 1..5 con los rangos del formato
function escalaDesdeCumplimiento(cumplimiento, rangos) {
  if (cumplimiento === null || cumplimiento === undefined) return null;
  let puntaje = Number(rangos[0].puntaje);
  for (const r of rangos) {
    if (Number(cumplimiento) >= Number(r.limite_inferior)) puntaje = Number(r.puntaje);
  }
  return puntaje;
}

function puntajeObjetivos(objetivos) {
  const conEscala = objetivos.filter((o) => o.escala !== null);
  if (!conEscala.length) return null;
  const sumaPeso = conEscala.reduce((a, o) => a + Number(o.ponderacion_item || 0), 0);
  if (sumaPeso <= 0) return null;
  const suma = conEscala.reduce(
    (a, o) => a + Number(o.escala) * Number(o.ponderacion_item), 0);
  return round2(suma / sumaPeso);
}

function puntajeCompetencias(items) {
  const validos = items.filter((i) => i.puntaje !== null);
  if (!validos.length) return null;
  const porComp = {};
  for (const i of validos) {
    (porComp[i.competencia] = porComp[i.competencia] || []).push(Number(i.puntaje));
  }
  const medias = Object.values(porComp).map((arr) => arr.reduce((a, b) => a + b, 0) / arr.length);
  return round2(medias.reduce((a, b) => a + b, 0) / medias.length);
}

function puntajeComportamientos(items) {
  const validos = items.filter((i) => i.puntaje !== null);
  if (!validos.length) return null;
  return round2(validos.reduce((a, i) => a + Number(i.puntaje), 0) / validos.length);
}

// Cálculo completo de la evaluación con sus pesos snapshot
function calcular(ev, detalles) {
  const pObj = ev.usa_objetivos ? puntajeObjetivos(detalles.objetivos) : null;
  const pComp = ev.usa_competencias ? puntajeCompetencias(detalles.competencias) : null;
  const pCompt = ev.usa_comportamientos ? puntajeComportamientos(detalles.comportamientos) : null;

  let final = null;
  const listo =
    (!ev.usa_objetivos || pObj !== null) &&
    (!ev.usa_competencias || pComp !== null) &&
    (!ev.usa_comportamientos || pCompt !== null);
  if (listo && (pObj !== null || pComp !== null || pCompt !== null)) {
    final = round2(
      ((pObj || 0) * Number(ev.peso_objetivos) +
       (pComp || 0) * Number(ev.peso_competencias) +
       (pCompt || 0) * Number(ev.peso_comportamientos)) / 100);
  }
  return {
    puntaje_objetivos: pObj,
    puntaje_competencias: pComp,
    puntaje_comportamientos: pCompt,
    puntaje_final: final,
  };
}

module.exports = { escalaDesdeCumplimiento, puntajeObjetivos,
                   puntajeCompetencias, puntajeComportamientos, calcular, round2 };
