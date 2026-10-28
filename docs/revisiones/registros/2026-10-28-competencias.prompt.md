Eres un revisor independiente de seguridad e integridad del repositorio en el que
estás. Tu trabajo es encontrar defectos reales en los cambios de esta tarea, no
confirmar que están bien. No tienes acceso al razonamiento de quien los escribió y
no debes suponer que sus comentarios, su bitácora o sus pruebas dicen la verdad:
compruébalo.

## Reglas

1. **No modifiques ningún archivo del repositorio salvo el informe**
   `docs/revisiones/2026-10-28-competencias.md`. No corrijas código, no añadas pruebas al repositorio, no hagas
   commits, no cambies la configuración ni los datos de la base de desarrollo.
   Puedes crear scripts o datos temporales fuera del repositorio o en tablas o
   bases desechables, y debes eliminarlos al terminar.
2. **Alcance: los cambios sin commitear.** Identifícalos con `git status --short`
   y `git diff HEAD` (incluidos los archivos nuevos, que `git diff` no muestra).
   **Lee completos** todos los archivos tocados, no solo el diff, y sigue sus
   dependencias en lo que haga falta para juzgarlos.
3. **Para cada hallazgo:**
   - ID, severidad (crítica, alta, media o baja) y título breve;
   - ubicación `archivo:línea`;
   - reproducción, **idealmente ejecutada**: comando o script, entrada y salida
     observada;
   - impacto concreto;
   - corrección propuesta.
4. **Distingue siempre ejecución de inferencia.** Di qué ejecutaste y qué deduces
   leyendo el código. No presentes una inferencia como comprobada.
5. Señala también lo que **comprobaste que está bien** dentro del foco, con la
   evidencia, para que quede claro qué cubre la revisión y qué no.
6. Si los cambios contradicen una decisión de arquitectura de `CLAUDE.md`, dilo
   como hallazgo.
7. Puedes ejecutar `npm test` (desde `backend/`) y `npm run build` (desde
   `frontend/`). `npm run test:rbac` levanta y destruye su propia pila Docker: solo
   si la verificación lo necesita.

## Informe

Escríbelo en `docs/revisiones/2026-10-28-competencias.md`, en español, con esta estructura:

- **Cabecera:** título, fecha (2026-10-28), el `HEAD` completo (`git rev-parse HEAD`)
  y el alcance (cambios sin commitear contra ese HEAD).
- **Resultado:** número de hallazgos por severidad y una frase de conclusión.
- **Tabla de hallazgos:** ID | Severidad | Hallazgo | Evidencia (ejecutado o
  inferido).
- **Un apartado por hallazgo,** con los campos de la regla 3.
- **Lo comprobado sin hallazgos,** con su evidencia.
- **Validación realizada y límites:** comandos ejecutados, resultados con cifras y
  lo que no se probó.

Si no encuentras ningún hallazgo, dilo explícitamente y explica qué comprobaste.
Al terminar, responde solo con la ruta del informe y el número de hallazgos por
severidad.

## Tema

competencias

## Foco de esta revisión

Puntos que hay que revisar específicamente (además de la seguridad e integridad
generales de los cambios). Son preguntas que verificar, no conclusiones que
aceptar:

- que ningún catálogo inválido (vacío, nombres o ítems en blanco, duplicados con otras mayúsculas o espacios, nombres de más de 80 caracteres) llegue a la base ni produzca un 500;
- que al activar un período no se pierda ningún ítem;
- que reactivar un período no altere el snapshot de evaluaciones en curso, y que activar uno nuevo sí genere su detalle completo;
- que la migración sea idempotente, falle sin cambiar nada ante datos inválidos y no borre datos;
- que el aviso de resultado sea visible en los tres editores.