const validacion = require('../utils/evaluacionValidacion.util');
const configRepo = require('../repositories/config.repo');
const { AppError } = require('../middleware/error');
const { validarCatalogo } = require('../utils/catalogoCompetencias.util');

const CODIGO_VALIDO = /^[A-Z0-9-]{2,10}$/;

module.exports = {
  // ?incluirInactivos=1: la pantalla de gestión de formatos (admin) necesita
  // ver también los desactivados, para poder reactivarlos.
  listar: async (req, res, next) => {
    try {
      res.json(await configRepo.listarFormatos({ incluirInactivos: req.query.incluirInactivos === '1' }));
    } catch (e) { next(e); }
  },
  historial: async (req, res, next) => {
    try { res.json(await configRepo.historialPonderaciones(req.params.codigo)); }
    catch (e) { next(e); }
  },

  // POST /formatos — el admin CREA el formato (Fase 3: ya no vienen los 4 de
  // Tipti precargados). Solo nombre/código son obligatorios; la matriz de
  // secciones×período y el catálogo de competencias se definen después, con
  // los editores ya existentes (reemplazarPonderaciones/reemplazarCompetencias).
  crear: async (req, res, next) => {
    try {
      const { codigo, nombre, descripcion, niveles, etiqueta_objetivos, etiqueta_competencias } = req.body;
      if (!codigo || !CODIGO_VALIDO.test(codigo.trim().toUpperCase())) {
        throw new AppError(400, 'El código es obligatorio: mayúsculas, números y guiones, máx. 10 caracteres (ej. ED-1A2)');
      }
      if (!nombre || !nombre.trim()) throw new AppError(400, 'El nombre del formato es obligatorio');
      const creado = await configRepo.crearFormato({
        codigo: codigo.trim().toUpperCase(), nombre: nombre.trim(),
        descripcion: descripcion || null, niveles: niveles || null,
        etiqueta_objetivos: etiqueta_objetivos || null, etiqueta_competencias: etiqueta_competencias || null,
      }, req.user.correo);
      res.status(201).json(creado);
    } catch (e) {
      if (e.code === '23505') return next(new AppError(409, `Ya existe un formato con el código ${req.body.codigo}`));
      next(e);
    }
  },

  // PUT /formatos/:codigo — edita nombre/descripción/niveles/etiquetas de
  // sección. Si ADEMÁS se envía `matriz`, también reemplaza la matriz de
  // secciones×período (mismo endpoint versionado de siempre) en la misma
  // llamada — así el formulario de edición puede guardarlo todo de una vez.
  actualizar: async (req, res, next) => {
    try {
      const { nombre, descripcion, niveles, etiqueta_objetivos, etiqueta_competencias, matriz } = req.body;
      const cambios = {};
      if (nombre !== undefined) {
        if (!nombre.trim()) throw new AppError(400, 'El nombre del formato es obligatorio');
        cambios.nombre = nombre.trim();
      }
      if (descripcion !== undefined) cambios.descripcion = descripcion || null;
      if (niveles !== undefined) cambios.niveles = niveles || null;
      if (etiqueta_objetivos !== undefined) cambios.etiqueta_objetivos = etiqueta_objetivos || null;
      if (etiqueta_competencias !== undefined) cambios.etiqueta_competencias = etiqueta_competencias || null;

      if (Array.isArray(matriz)) for (const m of matriz) validacion.booleano(m?.aplica);
      const actualizado = await configRepo.actualizarFormato(req.params.codigo, cambios, req.user.correo);
      if (!actualizado) throw new AppError(404, `Formato ${req.params.codigo} no existe`);

      if (Array.isArray(matriz) && matriz.length) {
        await configRepo.reemplazarPonderaciones(req.params.codigo, matriz, req.user.correo);
      }
      res.json(actualizado);
    } catch (e) {
      if (e.message && e.message.includes('deben sumar 100')) {
        return next(new AppError(422, 'Ponderaciones inválidas', e.message));
      }
      next(e);
    }
  },

  // PATCH /formatos/:codigo/estado — activar/desactivar (soft delete: nunca
  // se borra un formato físicamente, mismo patrón que usuarios/colaboradores).
  cambiarEstado: async (req, res, next) => {
    try {
      const { activo } = req.body;
      const actualizado = await configRepo.cambiarEstadoFormato(req.params.codigo, validacion.booleano(activo), req.user.correo);
      if (!actualizado) throw new AppError(404, `Formato ${req.params.codigo} no existe`);
      res.json(actualizado);
    } catch (e) { next(e); }
  },
  // PUT /formatos/:codigo/ponderaciones — edición versionada de la matriz
  // sección × número de período (requerimiento del administrador). La
  // validación suma=100 (por cada número de período) la hace el CONSTRAINT
  // TRIGGER de la BD; aquí se traduce su error a una respuesta 422 legible.
  editarPonderaciones: async (req, res, next) => {
    try {
      const { matriz } = req.body;
      if (!Array.isArray(matriz) || !matriz.length) {
        throw new AppError(400, 'Debe enviar la matriz de secciones por período');
      }
      const ok = await configRepo.reemplazarPonderaciones(
        req.params.codigo, matriz, req.user.correo);
      if (!ok) throw new AppError(404, `Formato ${req.params.codigo} no existe`);
      res.json({ formato: req.params.codigo, matriz });
    } catch (e) {
      if (e.message && e.message.includes('deben sumar 100')) {
        return next(new AppError(422, 'Ponderaciones inválidas', e.message));
      }
      next(e);
    }
  },

  // --- Catálogo de competencias por formato (edición del administrador) ---
  // GET agrupa por competencia -> { competencia, items: [descripcion,...] }
  // para que el frontend edite listas, no filas sueltas.
  competencias: async (req, res, next) => {
    try {
      const rows = await configRepo.catalogoCompetencias(req.params.codigo);
      const agrupado = [];
      const indice = new Map();
      for (const r of rows) {
        if (!indice.has(r.competencia)) {
          const nueva = { competencia: r.competencia, items: [] };
          indice.set(r.competencia, nueva);
          agrupado.push(nueva);
        }
        indice.get(r.competencia).items.push(r.descripcion);
      }
      res.json(agrupado);
    } catch (e) { next(e); }
  },
  // Reemplazo completo, de todo o nada. La regla está en
  // utils/catalogoCompetencias.util.js: textos recortados, y 400 con el campo
  // exacto (índice, campo, ítem) para vacío, duplicado sin distinguir
  // mayúsculas o nombre de más de 80 caracteres. La base impone lo mismo; si
  // aun así rechazara la escritura (p. ej. una carrera con otro guardado), se
  // traduce a 400, nunca a un 500.
  editarCompetencias: async (req, res, next) => {
    try {
      const { catalogo, error } = validarCatalogo(req.body?.competencias);
      if (error) throw new AppError(400, error.mensaje, error.detalle);
      let ok;
      try {
        ok = await configRepo.reemplazarCompetencias(req.params.codigo, catalogo, req.user.correo);
      } catch (e) {
        // 22021: texto que PostgreSQL no puede almacenar (p. ej. NUL); el
        // validador ya lo rechaza, esto es la red de seguridad (C3).
        if (['23505', '23514', '22001', '22021'].includes(e.code)) {
          throw new AppError(400, 'La base rechazó el catálogo: revisa que no haya nombres repetidos, ' +
            'vacíos o demasiado largos', { motivo: 'rechazo_base', codigo: e.code });
        }
        throw e;
      }
      if (!ok) throw new AppError(404, `Formato ${req.params.codigo} no existe`);
      res.json({ formato: req.params.codigo, competencias: catalogo });
    } catch (e) { next(e); }
  },
};
