// ============================================================================
// services/reportes.service.js — RF-06: PDF individual y consolidado general
// ----------------------------------------------------------------------------
//  * PDF individual: documento OFICIAL imprimible y firmable — VERTICAL (A4
//    retrato) y compacto: cabecera, ficha del colaborador, objetivos y
//    competencias en tablas angostas, escala de referencia, resultado final
//    y cierre con firmas. Pensado para 1 página (2 como máximo).
//  * Consolidado en XLSX real (exceljs): encabezados en español, cédula como
//    TEXTO (nunca notación científica), colores por rango de puntaje, fila
//    congelada y autofiltro — abre limpio en Excel y Google Sheets (RNF-05).
// ============================================================================
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const db = require('../config/db');
const { AppError } = require('../middleware/error');
const configRepo = require('../repositories/config.repo');

const NARANJA = '#F26A21';
const NARANJA_SUAVE = '#FDEBDD';
const GRIS = '#4A4A4A';
const LINEA = '#E6E2DD';

async function datosEvaluacion(id) {
  const { rows } = await db.query('SELECT * FROM evaluaciones WHERE id=$1', [id]);
  if (!rows.length) throw new AppError(404, 'Evaluación no encontrada');
  const ev = rows[0];
  const [o, c, escala_referencia] = await Promise.all([
    db.query('SELECT * FROM detalle_objetivos WHERE evaluacion_id=$1 ORDER BY orden', [id]),
    db.query(`SELECT competencia, ROUND(AVG(puntaje),2) AS promedio, COUNT(*) AS items
                FROM detalle_competencias WHERE evaluacion_id=$1
               GROUP BY competencia ORDER BY competencia`, [id]),
    configRepo.escala(ev.formato_codigo),
  ]);
  return { ev, objetivos: o.rows, competencias: c.rows, escala_referencia };
}

const num = (v, dec = 2) => (v === null || v === undefined ? '—'
  : Number(v).toLocaleString('es-EC', { maximumFractionDigits: dec, minimumFractionDigits: 0 }));

// ----------------------------------------------------------------------------
// Tabla genérica dibujada a mano (pdfkit no trae tablas nativas): encabezado
// naranja, filas alternadas, angosta para caber cómoda en A4 vertical. Salto
// de página seguro repitiendo el encabezado si el contenido no alcanza.
// ----------------------------------------------------------------------------
function dibujarTabla(doc, { x, columnas, filas, alto = 15 }) {
  const anchoTotal = columnas.reduce((a, c) => a + c.width, 0);
  let y = doc.y;

  const encabezado = () => {
    doc.rect(x, y, anchoTotal, alto).fill(NARANJA);
    let cx = x;
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.3);
    for (const c of columnas) {
      doc.text(c.label, cx + 3, y + 3, { width: c.width - 6, align: c.align || 'left', lineBreak: false, ellipsis: true });
      cx += c.width;
    }
    y += alto;
  };

  encabezado();
  filas.forEach((fila, i) => {
    if (y + alto > doc.page.height - doc.page.margins.bottom) {
      doc.addPage({ size: 'A4', margin: 46 });
      y = doc.page.margins.top;
      encabezado();
    }
    if (i % 2 === 1) doc.rect(x, y, anchoTotal, alto).fill('#FAF8F5');
    doc.fillColor(GRIS).font('Helvetica').fontSize(7.5);
    let cx = x;
    for (let ci = 0; ci < columnas.length; ci += 1) {
      doc.text(String(fila[ci] ?? '—'), cx + 3, y + 3,
        { width: columnas[ci].width - 6, align: columnas[ci].align || 'left', lineBreak: false, ellipsis: true });
      cx += columnas[ci].width;
    }
    y += alto;
  });
  doc.y = y + 7;
}

function tituloSeccion(doc, texto) {
  doc.moveDown(0.35);
  doc.fillColor(NARANJA).font('Helvetica-Bold').fontSize(10.5).text(texto);
  doc.fillColor(GRIS).moveDown(0.15);
}

function asegurarEspacio(doc, minimo) {
  if (doc.y + minimo > doc.page.height - doc.page.margins.bottom) {
    doc.addPage({ size: 'A4', margin: 46 });
  }
}

module.exports = {
  // Genera el PDF en memoria y lo entrega como stream al response. Documento
  // VERTICAL (A4 retrato) y compacto — pensado para imprimirse y firmarse.
  pdfIndividual: async (id, res) => {
    const { ev, objetivos, competencias, escala_referencia } = await datosEvaluacion(id);
    const doc = new PDFDocument({ size: 'A4', margin: 46 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition',
      `attachment; filename="evaluacion_${ev.anio}Q${ev.trimestre}_${ev.cedula}.pdf"`);
    doc.pipe(res);

    // -- Cabecera compacta ----------------------------------------------------
    doc.rect(0, 0, doc.page.width, 60).fill(NARANJA);
    doc.fillColor('#FFFFFF').fontSize(15).font('Helvetica-Bold')
       .text('TIPTI S.A. — Evaluación de Desempeño', 46, 15);
    doc.fontSize(9.5).font('Helvetica')
       .text(`Período Q${ev.trimestre} ${ev.anio}`, 46, 36);

    // -- Ficha del colaborador: bloque ordenado de 3 filas x 2 columnas ------
    doc.fillColor(GRIS);
    let y = 74;
    const c1 = 46, c2 = 308;
    const campo = (x, yy, label, valor) => {
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#8A8A8A').text(label, x, yy);
      doc.font('Helvetica').fontSize(10).fillColor(GRIS)
         .text(String(valor ?? '—'), x, yy + 10, { width: 240, lineBreak: false, ellipsis: true });
    };
    campo(c1, y, 'COLABORADOR', ev.nombre_colaborador); campo(c2, y, 'CÉDULA', ev.cedula);
    y += 26;
    campo(c1, y, 'CARGO', ev.cargo); campo(c2, y, 'ÁREA', ev.area);
    y += 26;
    campo(c1, y, 'FORMATO', ev.formato_codigo); campo(c2, y, 'EVALUADOR', ev.jefe_actual || ev.correo_evaluador_actual);
    y += 22;
    doc.moveTo(46, y).lineTo(doc.page.width - 46, y).strokeColor(LINEA).lineWidth(1).stroke();
    doc.y = y + 8;

    // -- Objetivos: tabla angosta (# · Objetivo · Resultado · Puntaje · Ponderado) --
    if (ev.usa_objetivos) {
      tituloSeccion(doc, `OBJETIVOS  ·  peso ${ev.peso_objetivos}%`);
      dibujarTabla(doc, {
        x: 46,
        columnas: [
          { label: '#', width: 18, align: 'center' },
          { label: 'Objetivo', width: 255 },
          { label: 'Resultado', width: 65, align: 'right' },
          { label: 'Puntaje', width: 55, align: 'center' },
          { label: 'Ponderado', width: 65, align: 'right' },
        ],
        filas: objetivos.map((o) => ([
          o.orden, o.objetivo, num(o.resultado_alcanzado), o.puntaje ?? '—', num(o.puntaje_ponderado),
        ])),
      });
      doc.font('Helvetica').fontSize(8).fillColor(GRIS)
         .text(`Subtotal objetivos: ${num(ev.puntaje_objetivos)} / 5.0`, 46, doc.y, { continued: false });
      doc.moveDown(0.5);
    }

    // -- Competencias: tabla angosta -------------------------------------------
    if (ev.usa_competencias) {
      asegurarEspacio(doc, 90);
      tituloSeccion(doc, `COMPETENCIAS  ·  peso ${ev.peso_competencias}%`);
      dibujarTabla(doc, {
        x: 46,
        columnas: [
          { label: 'Competencia', width: 260 },
          { label: 'Promedio', width: 100, align: 'right' },
          { label: 'Ítems', width: 98, align: 'right' },
        ],
        filas: competencias.map((c) => ([c.competencia, num(c.promedio), c.items])),
      });
      doc.font('Helvetica').fontSize(8).fillColor(GRIS)
         .text(`Subtotal competencias: ${num(ev.puntaje_competencias)} / 5.0`, 46, doc.y);
      doc.moveDown(0.5);
    }

    // -- Escala de referencia (0-5 -> % pago variable): OPCIONAL — se omite
    // si no cabe sin forzar una página nueva; no es contenido esencial del
    // documento firmable, así que nunca empuja al resto a una 2ª hoja.
    if (escala_referencia && escala_referencia.length) {
      const altoTabla = 13 + escala_referencia.length * 13; // encabezado + filas
      const altoBloque = 18 + altoTabla + 7; // + título + cierre de tabla
      if (doc.y + altoBloque < doc.page.height - doc.page.margins.bottom) {
        tituloSeccion(doc, 'ESCALA DE REFERENCIA (% pago variable — solo informativo)');
        dibujarTabla(doc, {
          x: 46, alto: 13,
          columnas: [
            { label: 'Punt.', width: 34, align: 'center' },
            { label: 'Descripción', width: 320 },
            { label: '% pago var.', width: 104, align: 'right' },
          ],
          filas: escala_referencia.map((e) => ([num(e.puntaje, 1), e.descripcion, `${num(e.pct_pago_variable, 1)}%`])),
        });
      }
    }

    // -- Resultado final --------------------------------------------------------
    asegurarEspacio(doc, 66);
    doc.moveDown(0.3);
    const cajaY = doc.y;
    doc.roundedRect(46, cajaY, doc.page.width - 92, 46, 7)
       .lineWidth(1.5).strokeColor(NARANJA).fillAndStroke(NARANJA_SUAVE, NARANJA);
    doc.fillColor(NARANJA).font('Helvetica-Bold').fontSize(9.5)
       .text('PUNTAJE FINAL DE DESEMPEÑO', 60, cajaY + 8);
    doc.fontSize(21).text(`${num(ev.puntaje_final)} / 5.0`, 60, cajaY + 20);
    doc.y = cajaY + 56;

    // -- Cierre: comentarios del evaluador + firmas ------------------------------
    asegurarEspacio(doc, 130);
    doc.moveDown(0.3);
    doc.fillColor(NARANJA).font('Helvetica-Bold').fontSize(11).text('CIERRE');
    doc.fillColor(GRIS).font('Helvetica-Bold').fontSize(8.5).moveDown(0.2).text('Comentarios del evaluador');
    doc.font('Helvetica').fontSize(9)
       .text(ev.observaciones || 'Sin comentarios registrados.', { width: doc.page.width - 92 });

    asegurarEspacio(doc, 80);
    doc.moveDown(2.2);
    const firmaY = doc.y;
    const anchoFirma = 220;
    doc.strokeColor(GRIS).lineWidth(1)
       .moveTo(46, firmaY).lineTo(46 + anchoFirma, firmaY).stroke()
       .moveTo(doc.page.width - 46 - anchoFirma, firmaY).lineTo(doc.page.width - 46, firmaY).stroke();
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(GRIS)
       .text('FIRMA LÍDER EVALUADOR', 46, firmaY + 5, { width: anchoFirma, align: 'center' })
       .text('FIRMA COLABORADOR', doc.page.width - 46 - anchoFirma, firmaY + 5, { width: anchoFirma, align: 'center' });

    // Pie de página: DENTRO del margen imprimible (page.height - margins.bottom
    // es el límite real que usa pdfkit para decidir si agrega página nueva; un
    // y fuera de ese límite dispara un salto de página solo para esta línea).
    doc.fillColor('#999999').fontSize(7)
       .text(`Documento generado por el Sistema de Evaluación de Desempeño · ${new Date().toISOString()}`,
         46, doc.page.height - doc.page.margins.bottom - 14, { width: doc.page.width - 92 });
    doc.end();
  },

  // Consolidado general del período: XLSX real, filtrable (RF-06 + RNF-05)
  consolidadoXLSX: async ({ anio, trimestre, area, evaluador, estado }, res) => {
    if (!anio || !trimestre) throw new AppError(400, 'anio y trimestre son obligatorios');
    const cond = ['e.anio=$1', 'e.trimestre=$2', 'c.activo_app']; // excluye inactivos (RF-06)
    const params = [anio, trimestre];
    if (area)      { params.push(area);      cond.push(`e.area = $${params.length}`); }
    if (evaluador) { params.push(evaluador); cond.push(`lower(e.correo_evaluador_actual) = lower($${params.length})`); }
    if (estado)    { params.push(estado);    cond.push(`e.estado = $${params.length}::estado_evaluacion`); }

    const { rows } = await db.query(
      `SELECT e.anio, e.trimestre, e.nombre_colaborador, e.cedula, e.cargo, e.area,
              e.nivel, e.formato_codigo, e.jefe_actual AS evaluador, e.estado,
              e.puntaje_objetivos, e.puntaje_competencias,
              e.puntaje_final, e.fecha_lista
         FROM evaluaciones e
         JOIN colaboradores c ON c.cedula = e.cedula
        WHERE ${cond.join(' AND ')}
        ORDER BY e.area, e.nombre_colaborador`, params);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Sistema de Evaluación de Desempeño Tipti S.A.';
    wb.created = new Date();
    const ws = wb.addWorksheet(`Consolidado Q${trimestre} ${anio}`, {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    ws.columns = [
      { header: 'Período', key: 'periodo', width: 11 },
      { header: 'Colaborador', key: 'colaborador', width: 32 },
      { header: 'Cédula', key: 'cedula', width: 14 },
      { header: 'Cargo', key: 'cargo', width: 28 },
      { header: 'Área', key: 'area', width: 20 },
      { header: 'Nivel', key: 'nivel', width: 14 },
      { header: 'Formato', key: 'formato', width: 10 },
      { header: 'Evaluador', key: 'evaluador', width: 28 },
      { header: 'Estado', key: 'estado', width: 13 },
      { header: 'Puntaje objetivos', key: 'p_obj', width: 16 },
      { header: 'Puntaje competencias', key: 'p_comp', width: 18 },
      { header: 'Puntaje final', key: 'p_final', width: 13 },
      { header: 'Fecha de cierre', key: 'cierre', width: 15 },
    ];

    const header = ws.getRow(1);
    header.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF26A21' } };
      cell.alignment = { vertical: 'middle' };
    });
    header.height = 20;
    ws.autoFilter = { from: 'A1', to: `${String.fromCharCode(64 + ws.columns.length)}1` };

    // Color por rango — mismos umbrales semánticos que la identidad Tipti
    // (verde alto / ámbar medio / rojo bajo). Referencial, no altera el dato.
    const colorPuntaje = (v) => {
      if (v === null || v === undefined) return null;
      if (v >= 4) return { fill: 'FFE6F4EA', font: 'FF1E8E3E' };
      if (v >= 3) return { fill: 'FFFDF3E3', font: 'FFB26A00' };
      return { fill: 'FFFCE8E6', font: 'FFC5221F' };
    };

    for (const r of rows) {
      const row = ws.addRow({
        periodo: `${r.anio}-Q${r.trimestre}`,
        colaborador: r.nombre_colaborador,
        cedula: r.cedula,
        cargo: r.cargo,
        area: r.area,
        nivel: r.nivel,
        formato: r.formato_codigo,
        evaluador: r.evaluador,
        estado: r.estado,
        p_obj: r.puntaje_objetivos !== null ? Number(r.puntaje_objetivos) : null,
        p_comp: r.puntaje_competencias !== null ? Number(r.puntaje_competencias) : null,
        p_final: r.puntaje_final !== null ? Number(r.puntaje_final) : null,
        cierre: r.fecha_lista ? new Date(r.fecha_lista).toISOString().slice(0, 10) : '',
      });

      // Cédula SIEMPRE como texto: nunca notación científica en Excel/Sheets.
      const cedulaCell = row.getCell('cedula');
      cedulaCell.value = String(r.cedula);
      cedulaCell.numFmt = '@';

      for (const key of ['p_obj', 'p_comp', 'p_final']) {
        const cell = row.getCell(key);
        cell.numFmt = '0.00';
        const c = colorPuntaje(cell.value);
        if (c) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.fill } };
          cell.font = { color: { argb: c.font }, bold: key === 'p_final' };
        }
      }
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="consolidado_${anio}_Q${trimestre}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  },
};
