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
const { formatoPonderado } = require('../utils/formatoPonderado.util');
const { AppError } = require('../middleware/error');
const configRepo = require('../repositories/config.repo');
const empresaRepo = require('../repositories/empresa.repo');
const { etiquetaDesdeSnapshot } = require('../utils/periodo.util');

// Valores de respaldo si config_empresa llegara vacía (no debería pasar tras
// el seed) — Fase 1 de generalización: el color y el nombre reales salen de
// la configuración de empresa, nunca fijos en el código.
const NARANJA = '#F26A21';
const GRIS = '#4A4A4A';
const LINEA = '#E6E2DD';

// Ámbar del aviso de corrección posterior al cierre (H8). NO se deriva del
// color de marca a propósito: es una advertencia sobre el documento, no
// decoración, y debe verse igual de distinta con cualquier marca — incluida una
// empresa cuyo color primario fuera naranja o ámbar.
const AMBAR = '#B26A00';
const AMBAR_SUAVE = '#FDF3E3';
const AMBAR_TEXTO = '#8A5200';

// Deriva un tono "suave" (mezcla con blanco) de CUALQUIER color de marca,
// igual que --naranja-suave se deriva de --naranja en el frontend — así el
// PDF se retematiza completo con un solo color_primario, sin paleta fija.
function tonoSuave(hex, factor = 0.88) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const canal = (c) => Math.round(c + (255 - c) * factor).toString(16).padStart(2, '0');
  return `#${canal(r)}${canal(g)}${canal(b)}`;
}

async function datosEvaluacion(id) {
  // La frecuencia sale de config_periodo (SNAPSHOT del período), no de la
  // configuración vigente de la empresa: el reporte de un período viejo debe
  // conservar su propia nomenclatura aunque la empresa haya cambiado de
  // cadencia después. periodo_id es NOT NULL con FK, así que el JOIN siempre
  // resuelve.
  const { rows } = await db.query(
    `SELECT e.*, p.frecuencia, p.periodos_por_anio
       FROM evaluaciones e
       JOIN config_periodo p ON p.id = e.periodo_id
      WHERE e.id=$1`, [id]);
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
function dibujarTabla(doc, { x, columnas, filas, alto = 15, color = NARANJA }) {
  const anchoTotal = columnas.reduce((a, c) => a + c.width, 0);
  let y = doc.y;

  const encabezado = () => {
    doc.rect(x, y, anchoTotal, alto).fill(color);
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

function tituloSeccion(doc, texto, color = NARANJA) {
  doc.moveDown(0.35);
  doc.fillColor(color).font('Helvetica-Bold').fontSize(10.5).text(texto);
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
    const [{ ev, objetivos, competencias, escala_referencia }, empresaCfg] = await Promise.all([
      datosEvaluacion(id), empresaRepo.obtener(),
    ]);
    const nombreEmpresa = empresaCfg?.nombre_empresa || 'Tipti S.A.';
    const nombreSistema = empresaCfg?.nombre_sistema || 'Evaluación de Desempeño';
    const color = empresaCfg?.color_primario || NARANJA;
    const colorSuave = tonoSuave(color);
    // La frecuencia viene SNAPSHOTEADA del período (datosEvaluacion hace el JOIN),
    // no de la configuración vigente: así un PDF de un período viejo conserva
    // su nomenclatura original (Q3, M07, S1...) aunque la empresa haya cambiado
    // de cadencia — patrón snapshot, igual que los pesos de la evaluación.
    const etiquetaPer = etiquetaDesdeSnapshot(ev);

    const doc = new PDFDocument({ size: 'A4', margin: 46 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition',
      `attachment; filename="evaluacion_${etiquetaPer}_${ev.cedula}.pdf"`);
    doc.pipe(res);

    // -- Cabecera compacta ----------------------------------------------------
    // Logo como imagen (Fase 3) si la empresa subió una en Configuración de
    // marca; si no hay imagen (o falla al decodificarse), el título de texto
    // ocupa todo el ancho — mismo fallback que el header y el login.
    doc.rect(0, 0, doc.page.width, 60).fill(color);
    let tituloX = 46;
    if (empresaCfg?.logo_imagen) {
      try {
        const base64 = empresaCfg.logo_imagen.split(',')[1];
        doc.image(Buffer.from(base64, 'base64'), 46, 12, { fit: [80, 36] });
        tituloX = 46 + 80 + 12;
      } catch { /* imagen corrupta: se omite, el título de texto sigue solo */ }
    }
    doc.fillColor('#FFFFFF').fontSize(15).font('Helvetica-Bold')
       .text(`${nombreEmpresa.toUpperCase()} — ${nombreSistema}`, tituloX, 15,
         { width: doc.page.width - tituloX - 46 });
    doc.fontSize(9.5).font('Helvetica')
       .text(`Período ${etiquetaPer}`, tituloX, 36);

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

    // -- H8: aviso de corrección posterior al cierre ---------------------------
    // Va ARRIBA, junto a la ficha y antes de cualquier puntaje, no en una nota
    // al pie. Este PDF se imprime y se firma: quien tenga una copia firmada del
    // resultado original tiene que poder ver de un vistazo que este documento ya
    // no dice lo mismo, sin consultar la bitácora ni el sistema.
    if (ev.corregida_tras_cierre) {
      const fechaCorr = ev.ultima_correccion_en
        ? new Date(ev.ultima_correccion_en).toISOString().slice(0, 10) : '—';
      const alto = 40;
      doc.roundedRect(46, y, doc.page.width - 92, alto, 5)
         .lineWidth(1.2).strokeColor(AMBAR).fillAndStroke(AMBAR_SUAVE, AMBAR);
      doc.fillColor(AMBAR_TEXTO).font('Helvetica-Bold').fontSize(8.5)
         .text(`DOCUMENTO CORREGIDO DESPUÉS DEL CIERRE DEL PERÍODO`, 58, y + 7);
      const veces = Number(ev.correcciones) > 1 ? ` · ${ev.correcciones} correcciones` : '';
      // Flecha ASCII a propósito: Helvetica se codifica en WinAnsi y no tiene
      // glifo para '→' (U+2192) — salía un '!' en el documento impreso.
      doc.font('Helvetica').fontSize(7.8)
         .text(`Puntaje al cierre: ${num(ev.puntaje_al_cierre)}  ->  actual: ${num(ev.puntaje_final)}`
               + `   ·   ${fechaCorr} por ${ev.ultima_correccion_por || '—'}${veces}`,
           58, y + 19, { width: doc.page.width - 116, lineBreak: false, ellipsis: true });
      if (ev.ultima_correccion_motivo) {
        doc.fontSize(7).fillColor(AMBAR_TEXTO)
           .text(`Motivo: ${ev.ultima_correccion_motivo}`, 58, y + 29,
             { width: doc.page.width - 116, lineBreak: false, ellipsis: true });
      }
      y += alto + 8;
      doc.fillColor(GRIS);
    }

    doc.moveTo(46, y).lineTo(doc.page.width - 46, y).strokeColor(LINEA).lineWidth(1).stroke();
    doc.y = y + 8;

    // -- Objetivos: tabla angosta (# · Objetivo · Resultado · Puntaje · Ponderado) --
    if (ev.usa_objetivos) {
      tituloSeccion(doc, `OBJETIVOS  ·  peso ${ev.peso_objetivos}%`, color);
      dibujarTabla(doc, {
        x: 46, color,
        columnas: [
          { label: '#', width: 18, align: 'center' },
          { label: 'Objetivo', width: 255 },
          { label: 'Resultado', width: 65, align: 'right' },
          { label: 'Puntaje', width: 55, align: 'center' },
          { label: 'Ponderado', width: 65, align: 'right' },
        ],
        filas: objetivos.map((o) => ([
          o.orden, o.objetivo, num(o.resultado_alcanzado), o.puntaje ?? '—', formatoPonderado(o.puntaje_ponderado),
        ])),
      });
      doc.font('Helvetica').fontSize(8).fillColor(GRIS)
         .text(`Subtotal objetivos: ${num(ev.puntaje_objetivos)} / 5.0`, 46, doc.y, { continued: false });
      doc.moveDown(0.5);
    }

    // -- Competencias: tabla angosta -------------------------------------------
    if (ev.usa_competencias) {
      asegurarEspacio(doc, 90);
      tituloSeccion(doc, `COMPETENCIAS  ·  peso ${ev.peso_competencias}%`, color);
      dibujarTabla(doc, {
        x: 46, color,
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
        tituloSeccion(doc, 'ESCALA DE REFERENCIA (% pago variable — solo informativo)', color);
        dibujarTabla(doc, {
          x: 46, alto: 13, color,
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
       .lineWidth(1.5).strokeColor(color).fillAndStroke(colorSuave, color);
    doc.fillColor(color).font('Helvetica-Bold').fontSize(9.5)
       .text('PUNTAJE FINAL DE DESEMPEÑO', 60, cajaY + 8);
    doc.fontSize(21).text(`${num(ev.puntaje_final)} / 5.0`, 60, cajaY + 20);
    doc.y = cajaY + 56;

    // -- Cierre: comentarios del evaluador + firmas ------------------------------
    asegurarEspacio(doc, 130);
    doc.moveDown(0.3);
    doc.fillColor(color).font('Helvetica-Bold').fontSize(11).text('CIERRE');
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
       .text(`Documento generado por el ${nombreSistema} · ${new Date().toISOString()}`,
         46, doc.page.height - doc.page.margins.bottom - 14, { width: doc.page.width - 92 });
    doc.end();
  },

  // Consolidado general del período: XLSX real, filtrable (RF-06 + RNF-05)
  consolidadoXLSX: async ({ anio, numero_periodo, area, evaluador, estado }, res) => {
    if (!anio || !numero_periodo) throw new AppError(400, 'anio y numero_periodo son obligatorios');
    const empresaCfg = await empresaRepo.obtener();
    const nombreEmpresa = empresaCfg?.nombre_empresa || 'Tipti S.A.';
    const nombreSistema = empresaCfg?.nombre_sistema || 'Evaluación de Desempeño';
    const colorArgb = `FF${(empresaCfg?.color_primario || NARANJA).replace('#', '').toUpperCase()}`;
    // Frecuencia SNAPSHOTEADA del período, no la vigente de la empresa (mismo
    // motivo que en el PDF). Aquí el período llega por (anio, numero_periodo)
    // en vez de por id, pero config_periodo tiene UNIQUE (anio, numero_periodo),
    // así que la resolución es igual de determinista.
    const { rows: periodoRows } = await db.query(
      `SELECT anio, numero_periodo, frecuencia FROM config_periodo
        WHERE anio=$1 AND numero_periodo=$2`, [anio, numero_periodo]);
    const etiquetaPer = etiquetaDesdeSnapshot(
      periodoRows[0] || { anio, numero_periodo },
      empresaCfg?.frecuencia_evaluacion);
    const cond = ['e.anio=$1', 'e.numero_periodo=$2', 'c.activo_app']; // excluye inactivos (RF-06)
    const params = [anio, numero_periodo];
    if (area)      { params.push(area);      cond.push(`e.area = $${params.length}`); }
    // Filtro por CÉDULA del evaluador (ver schema.sql: identidad vs contacto).
    if (evaluador) { params.push(evaluador); cond.push(`e.cedula_evaluador_actual = $${params.length}`); }
    if (estado)    { params.push(estado);    cond.push(`e.estado = $${params.length}::estado_evaluacion`); }

    const { rows } = await db.query(
      `SELECT e.anio, e.numero_periodo, e.nombre_colaborador, e.cedula, e.cargo, e.area,
              e.nivel, e.formato_codigo, e.jefe_actual AS evaluador, e.estado,
              e.puntaje_objetivos, e.puntaje_competencias,
              e.puntaje_final, e.fecha_lista,
              e.corregida_tras_cierre, e.puntaje_al_cierre, e.correcciones,
              e.ultima_correccion_motivo
         FROM evaluaciones e
         JOIN colaboradores c ON c.cedula = e.cedula
        WHERE ${cond.join(' AND ')}
        ORDER BY e.area, e.nombre_colaborador`, params);

    const wb = new ExcelJS.Workbook();
    wb.creator = `${nombreSistema} ${nombreEmpresa}`;
    wb.created = new Date();
    const ws = wb.addWorksheet(`Consolidado ${etiquetaPer}`, {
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
      // H8: el consolidado es la vista de conjunto de RRHH/dirección. Si un
      // resultado histórico fue corregido después del cierre, tiene que poder
      // verse y FILTRARSE aquí (el autofiltro ya cubre estas columnas), no solo
      // abriendo el PDF de esa persona o rastreando la bitácora.
      { header: 'Corregida tras cierre', key: 'corregida', width: 18 },
      { header: 'Puntaje al cierre', key: 'p_cierre', width: 15 },
      { header: 'Motivo de la corrección', key: 'motivo_corr', width: 40 },
    ];

    const header = ws.getRow(1);
    header.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colorArgb } };
      cell.alignment = { vertical: 'middle' };
    });
    header.height = 20;
    ws.autoFilter = { from: 'A1', to: `${String.fromCharCode(64 + ws.columns.length)}1` };

    // Color por rango — semántica universal (verde alto / ámbar medio /
    // rojo bajo), independiente del color de marca. Referencial, no altera el dato.
    const colorPuntaje = (v) => {
      if (v === null || v === undefined) return null;
      if (v >= 4) return { fill: 'FFE6F4EA', font: 'FF1E8E3E' };
      if (v >= 3) return { fill: 'FFFDF3E3', font: 'FFB26A00' };
      return { fill: 'FFFCE8E6', font: 'FFC5221F' };
    };

    for (const r of rows) {
      const row = ws.addRow({
        // Reutiliza la etiqueta ya resuelta desde el snapshot: el consolidado
        // es de UN solo período (filtra por anio + numero_periodo), así que
        // todas las filas comparten la misma. Antes esto tenía el prefijo
        // '-Q' CABLEADO, que etiquetaba un ciclo mensual como '2025-Q7'.
        periodo: etiquetaPer,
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
        corregida: r.corregida_tras_cierre
          ? (Number(r.correcciones) > 1 ? `Sí (${r.correcciones})` : 'Sí') : '',
        p_cierre: r.corregida_tras_cierre && r.puntaje_al_cierre !== null
          ? Number(r.puntaje_al_cierre) : null,
        motivo_corr: r.corregida_tras_cierre ? (r.ultima_correccion_motivo || '') : '',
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
    res.setHeader('Content-Disposition', `attachment; filename="consolidado_${etiquetaPer}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  },
  // RF-08: exportación del consolidado analítico. Una fila por persona con su
  // clasificación VIGENTE (CH-02/A04): tendencia (la corregida por RRHH manda),
  // atención con su razón y los cursos APROBADOS de su plan. Solo lee: el
  // backend no recalcula nada aquí.
  analiticaXLSX: async (res) => {
    const empresaCfg = await empresaRepo.obtener();
    const nombreEmpresa = empresaCfg?.nombre_empresa || 'Tipti S.A.';
    const nombreSistema = empresaCfg?.nombre_sistema || 'Evaluación de Desempeño';
    const colorArgb = `FF${(empresaCfg?.color_primario || NARANJA).replace('#', '').toUpperCase()}`;
    const { rows } = await db.query(
      `SELECT c.nombre_completo, c.cedula, c.area, c.nivel, c.cargo,
              COALESCE(ct.etiqueta_corregida::text, ct.etiqueta_modelo::text) AS tendencia,
              ct.etiqueta_corregida IS NOT NULL AS corregida, ct.probabilidad,
              ct.atencion::text AS atencion, ct.razon_atencion, ct.hasta_periodo, ct.generado_en,
              (SELECT string_agg(ci.nombre, '; ' ORDER BY ci.nombre)
                 FROM ia_plan p JOIN catalogo_intervenciones ci ON ci.id = p.curso_id
                WHERE p.cedula = c.cedula) AS cursos
         FROM clasificaciones_tendencia ct
         JOIN colaboradores c ON c.cedula = ct.cedula
        WHERE ct.vigente AND c.activo_app
        ORDER BY CASE ct.atencion::text WHEN 'atencion_prioritaria' THEN 0 WHEN 'monitoreo' THEN 1 ELSE 2 END,
                 c.area, c.nombre_completo`);
    const wb = new ExcelJS.Workbook();
    wb.creator = `${nombreSistema} ${nombreEmpresa}`;
    wb.created = new Date();
    const ws = wb.addWorksheet('Analítica', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'Colaborador', key: 'colaborador', width: 32 },
      { header: 'Cédula', key: 'cedula', width: 14 },
      { header: 'Área', key: 'area', width: 20 },
      { header: 'Nivel', key: 'nivel', width: 16 },
      { header: 'Cargo', key: 'cargo', width: 26 },
      { header: 'Tendencia', key: 'tendencia', width: 18 },
      { header: 'Corregida por RRHH', key: 'corregida', width: 18 },
      { header: 'Confianza del modelo', key: 'prob', width: 18 },
      { header: 'Atención', key: 'atencion', width: 20 },
      { header: 'Razón', key: 'razon', width: 40 },
      { header: 'Analizado hasta', key: 'hasta', width: 15 },
      { header: 'Cursos aprobados del plan', key: 'cursos', width: 50 },
      { header: 'Fecha del análisis', key: 'fecha', width: 17 },
    ];
    const header = ws.getRow(1);
    header.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colorArgb } };
    });
    ws.autoFilter = { from: 'A1', to: `${String.fromCharCode(64 + ws.columns.length)}1` };
    const legible = (t) => (t ? String(t).replace(/_/g, ' ') : '');
    const colorAtencion = { atencion_prioritaria: ['FFFCE8E6', 'FFC5221F'], monitoreo: ['FFFDF3E3', 'FFB26A00'] };
    for (const r of rows) {
      const row = ws.addRow({
        colaborador: r.nombre_completo, cedula: String(r.cedula), area: r.area, nivel: r.nivel, cargo: r.cargo,
        tendencia: legible(r.tendencia), corregida: r.corregida ? 'Sí' : '',
        prob: r.probabilidad === null ? null : Number(r.probabilidad),
        atencion: legible(r.atencion), razon: r.razon_atencion || '', hasta: r.hasta_periodo,
        cursos: r.cursos || '', fecha: r.generado_en ? new Date(r.generado_en).toISOString().slice(0, 10) : '',
      });
      row.getCell('cedula').numFmt = '@';
      row.getCell('prob').numFmt = '0%';
      const c = colorAtencion[r.atencion];
      if (c) {
        const cell = row.getCell('atencion');
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c[0] } };
        cell.font = { color: { argb: c[1] }, bold: true };
      }
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="analitica_${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  },
};
