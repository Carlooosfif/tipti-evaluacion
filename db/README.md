# Capa de datos — Sistema de Evaluación de Desempeño Tipti

## Contenido

- `schema.sql` — Esquema PostgreSQL 16: 16 tablas, tipos enumerados, triggers y roles.
- `seed/seed.py` — Generador determinista de datos sintéticos de desarrollo (semilla 42).

## Uso local (sin Docker)

```bash
createdb tipti_eval
psql -d tipti_eval -f schema.sql
python3 seed/seed.py        # requiere psycopg2-binary; respeta DATABASE_URL
```

Con Docker Compose (Fase 7) esto se ejecuta automáticamente al inicializar el contenedor `db`.

## Qué genera el seed

| Elemento | Volumen |
|---|---|
| Colaboradores (191 ED-1A2 / 82 ED-3A4 / 13 ED-5A6 / 6 ED-7A8) | 292 |
| Roles: 1 administrador, 16 evaluadores, 275 lectura | 292 |
| Períodos cerrados (2025-Q3 → 2026-Q2) | 4 |
| Evaluaciones cerradas con trayectoria de tendencia impresa | 1 168 |
| Detalles: 2 702 objetivos · 14 016 ítems de competencia | ~17 000 |
| Bitácora de auditoría | 2 336 |
| Catálogo de intervenciones etiquetadas por competencia | 24 |

## Decisiones de diseño (defendibles ante tribunal)

1. **Motor dirigido por metadatos.** `formatos`, `formato_secciones`, `escalas_cumplimiento`
   y los catálogos definen la estructura y pesos de cada formato. Agregar un formato
   o cambiar una ponderación es una operación de datos, no de código (RNF-04).

2. **Ponderaciones versionadas y editables.** Editar un peso = cerrar `vigente_hasta`
   de la fila actual e insertar la nueva. Un `CONSTRAINT TRIGGER` diferido garantiza
   que los pesos vigentes sumen 100% en cada número de período del ciclo (ya no
   "por trimestre": la matriz formato × período × sección lo generalizó a M
   períodos); una edición inválida se rechaza a nivel de motor.

3. **Snapshot por evaluación.** Cada evaluación copia los pesos y datos del colaborador
   al instanciarse. Cambiar la configuración jamás altera resultados históricos
   (verificado: tras editar ED-1A2 a 75/25, las 1 168 evaluaciones conservan 80/20).

4. **Bitácora append-only real.** Triggers `BEFORE UPDATE/DELETE` rechazan cualquier
   modificación; la inmutabilidad es del motor de BD, no una convención (RF-07).

5. **Separación de privilegios.** `app_rw` (backend) y `analytics_ro` (microservicio,
   solo SELECT + escritura exclusiva en sus tablas de salida). El "modo solo lectura"
   de la Alternativa B es un permiso verificable de PostgreSQL.

6. **Ponderaciones sembradas desde los archivos fuente.** ED-1A2 calcula 80/20,
   ED-3A4 `AVERAGE(objetivos, competencias)` (50/50) y ED-5A6/7A8 40/60. Por
   decisión de People & Culture, el modelo usa SOLO objetivos y competencias:
   no existe una sección de "comportamientos" en el sistema (ni tabla, ni
   catálogo, ni columna) — se consideraba redundante con competencias.

7. **Señal de tendencia impresa, no almacenada.** El seed asigna trayectorias
   (15% mejora / 55% estable / 15% declive / 15% volátil) pero NO guarda la etiqueta:
   el microservicio debe redescubrirlas vía features estadísticos, tal como ocurrirá
   con los datos reales de Tipti (weak labeling → Random Forest → HITL).
