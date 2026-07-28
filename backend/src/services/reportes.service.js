// ============================================================================
// services/reportes.service.js — RF-06: PDF individual y consolidado general
// ----------------------------------------------------------------------------
//  * PDF individual con identidad visual Tipti (#F26A21), fiel a la estructura
//    del formato: cabecera, objetivos, competencias, comportamientos, puntajes.
//  * Consolidado CSV (UTF-8 con BOM: legible sin errores en Excel y Google
//    Sheets, RNF-05) con las columnas definidas en el RF-06.
// ============================================================================
const PDFDocument = require('pdfkit');
const db = require('../config/db');
const { AppError } = require('../middleware/error');

const NARANJA = '#F26A21';
const GRIS = '#4A4A4A';

async function datosEvaluacion(id) {
  const { rows } = await db.query('SELECT * FROM evaluaciones WHERE id=$1', [id]);
  if (!rows.length) throw new AppError(404, 'Evaluación no encontrada');
  const ev = rows[0];
  const [o, c, ct] = await Promise.all([
    db.query('SELECT * FROM detalle_objetivos WHERE evaluacion_id=$1 ORDER BY orden', [id]),
    db.query(`SELECT competencia, ROUND(AVG(puntaje),2) AS promedio, COUNT(*) AS items
                FROM detalle_competencias WHERE evaluacion_id=$1
               GROUP BY competencia ORDER BY competencia`, [id]),
    db.query('SELECT * FROM detalle_comportamientos WHERE evaluacion_id=$1 ORDER BY orden', [id]),
  ]);
  return { ev, objetivos: o.rows, competencias: c.rows, comportamientos: ct.rows };
}

module.exports = {
  // Genera el PDF en memoria y lo entrega como stream al response
  pdfIndividual: async (id, res) => {
    const { ev, objetivos, competencias, comportamientos } = await datosEvaluacion(id);
    const doc = new PDFDocument({ size: 'A4', margin: 46 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition',
      `attachment; filename="evaluacion_${ev.anio}Q${ev.trimestre}_${ev.cedula}.pdf"`);
    doc.pipe(res);

    // Cabecera institucional
    doc.rect(0, 0, doc.page.width, 86).fill(NARANJA);
    doc.fill('#FFFFFF').fontSize(17).font('Helvetica-Bold')
       .text('TIPTI S.A. — Evaluación de Desempeño', 46, 26);
    doc.fontSize(10).font('Helvetica')
       .text(`Formato ${ev.formato_codigo}  ·  Período ${ev.anio} - Q${ev.trimestre}`, 46, 52);

    // Datos del colaborador
    doc.fill(GRIS).moveDown(3).fontSize(10);
    const fila = (k, v) => doc.font('Helvetica-Bold').text(`${k}: `, { continued: true })
                              .font('Helvetica').text(v ?? '—');
    fila('Colaborador', `${ev.nombre_colaborador} (${ev.cedula})`);
    fila('Cargo / Área', `${ev.cargo} · ${ev.area} · Nivel ${ev.nivel}`);
    fila('Evaluador', `${ev.jefe_actual || ''} <${ev.correo_evaluador_actual}>`);
    fila('Estado', ev.estado + (ev.fecha_lista ? `  (cerrada ${new Date(ev.fecha_lista).toISOString().slice(0, 10)})` : ''));

    const seccion = (titulo) => {
      doc.moveDown(0.8).fontSize(12).fill(NARANJA)
         .font('Helvetica-Bold').text(titulo).fill(GRIS).fontSize(9.5);
    };

    if (ev.usa_objetivos) {
      seccion(`Objetivos e indicadores  (peso ${ev.peso_objetivos}%)`);
      for (const o of objetivos) {
        doc.font('Helvetica-Bold').text(
          `${o.orden}. ${o.nombre_objetivo}  [${o.ponderacion_item}%]`, { continued: true })
           .font('Helvetica').text(
          `   cumplimiento: ${o.cumplimiento !== null ? Math.round(o.cumplimiento * 100) + '%' : '—'}  ·  escala: ${o.escala ?? '—'}`);
      }
      doc.font('Helvetica-Bold').text(`Puntaje de objetivos: ${ev.puntaje_objetivos ?? '—'}`);
    }
    if (ev.usa_competencias) {
      seccion(`Competencias organizacionales  (peso ${ev.peso_competencias}%)`);
      for (const c of competencias) {
        doc.font('Helvetica').text(`${c.competencia}: ${c.promedio ?? '—'}  (${c.items} ítems)`);
      }
      doc.font('Helvetica-Bold').text(`Puntaje de competencias: ${ev.puntaje_competencias ?? '—'}`);
    }
    if (ev.usa_comportamientos) {
      seccion(`Comportamientos  (peso ${ev.peso_comportamientos}%)`);
      for (const c of comportamientos) {
        doc.font('Helvetica').text(`${c.comportamiento}: ${c.puntaje ?? '—'}`);
      }
      doc.font('Helvetica-Bold').text(`Puntaje de comportamientos: ${ev.puntaje_comportamientos ?? '—'}`);
    }

    doc.moveDown(1).rect(46, doc.y, doc.page.width - 92, 34).fill('#FDEBDD');
    doc.fill(NARANJA).fontSize(13).font('Helvetica-Bold')
       .text(`PUNTAJE FINAL: ${ev.puntaje_final ?? 'pendiente'}`, 56, doc.y - 26);
    if (ev.observaciones) {
      doc.fill(GRIS).fontSize(9.5).moveDown(1.4)
         .font('Helvetica-Bold').text('Observaciones: ', { continued: true })
         .font('Helvetica').text(ev.observaciones);
    }
    doc.fill('#999999').fontSize(7.5).moveDown(1)
       .text(`Documento generado por el Sistema de Evaluación de Desempeño · ${new Date().toISOString()}`);
    doc.end();
  },

  // Consolidado general del período: CSV con BOM UTF-8 (RF-06)
  consolidadoCSV: async ({ anio, trimestre }, res) => {
    if (!anio || !trimestre) throw new AppError(400, 'anio y trimestre son obligatorios');
    const { rows } = await db.query(
      `SELECT e.anio, e.trimestre, e.nombre_colaborador, e.cedula, e.cargo, e.area,
              e.nivel, e.formato_codigo, e.jefe_actual AS evaluador, e.estado,
              e.puntaje_objetivos, e.puntaje_competencias, e.puntaje_comportamientos,
              e.puntaje_final, e.fecha_lista
         FROM evaluaciones e
         JOIN colaboradores c ON c.cedula = e.cedula
        WHERE e.anio=$1 AND e.trimestre=$2 AND c.activo_app  -- excluye inactivos (RF-06)
        ORDER BY e.area, e.nombre_colaborador`, [anio, trimestre]);

    const cab = ['anio','trimestre','colaborador','cedula','cargo','area','nivel','formato',
      'evaluador','estado','puntaje_objetivos','puntaje_competencias',
      'puntaje_comportamientos','puntaje_final','fecha_cierre'];
    const esc = (v) => v === null || v === undefined ? ''
      : /[",;\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
    const lineas = rows.map((r) => [r.anio, r.trimestre, r.nombre_colaborador, r.cedula,
      r.cargo, r.area, r.nivel, r.formato_codigo, r.evaluador, r.estado,
      r.puntaje_objetivos, r.puntaje_competencias, r.puntaje_comportamientos,
      r.puntaje_final, r.fecha_lista ? new Date(r.fecha_lista).toISOString().slice(0, 10) : '']
      .map(esc).join(','));

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',
      `attachment; filename="consolidado_${anio}_Q${trimestre}.csv"`);
    res.send('\uFEFF' + [cab.join(','), ...lineas].join('\n'));
  },
};
