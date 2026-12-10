# Validación de requisitos no funcionales (Sprint 8)

Cada RNF del anteproyecto (Tablas 9 a 14) con su métrica, cómo se mide aquí y dónde queda la evidencia. Las evidencias van a `docs/validacion/evidencias/` y alimentan la Sección 7.3 del documento (Tabla 27).

| RNF | Métrica comprometida | Cómo se mide | Estado |
|---|---|---|---|
| RNF-01 Seguridad | 0 brechas críticas con OWASP ZAP; RBAC sin accesos indebidos | `validacion/seguridad/zap-baseline.ps1` + `npm run test:rbac` (711/711) | RBAC ✔; ZAP por correr |
| RNF-02 Usabilidad | ≥ 5 evaluadores reales; 1.ª evaluación < 20 min tras inducción de 10 min; < 5 % de errores | Protocolo de abajo + SUS | Por agendar con Tipti |
| RNF-03 Rendimiento | Lista < 2 s; guardado < 1 s; PDF < 5 s; consolidado < 15 s (p95, 25 usuarios) | `validacion/carga/ejecutar-carga.ps1` (k6 en Docker) | Por correr |
| RNF-04 Mantenibilidad | Cobertura ≥ 70 % en módulos críticos | `npm test` (backend 87,6 % de líneas) y `pytest --cov` en CI | ✔ |
| RNF-05 Compatibilidad | Chrome, Firefox y Safari (2 últimas versiones); Excel legible en Excel y Google Sheets | Lista de chequeo de abajo | Por correr |
| RNF-06 Fiabilidad | Persistencia del avance; 99 % de disponibilidad; respaldo diario; recuperación < 1 h | Autoguardado (pruebas F01–F04), `deploy/programar-respaldo.ps1`, UptimeRobot, ensayo `restaurar.ps1` | Respaldo y restauración ensayados; programar y monitorear |

## RNF-01 — OWASP ZAP
1. Con la app arriba (`.\deploy\ejecutar.ps1 status` sano), en PowerShell desde la raíz del repo:
   `.\validacion\seguridad\zap-baseline.ps1` (local) o `-Url https://tipti-evaluacion.com` (pública).
2. Abrir el `zap-*.html` de evidencias. Criterio: **0 alertas High**. Las Medium/Low se listan en el documento con su decisión (corregir o aceptar con motivo).
3. El modo baseline es pasivo: no envía ataques ni modifica datos.

**Resultado del 2026-12-09** (`evidencias/zap-20261209-1849.html`, contra https://tipti-evaluacion.com): **0 FAIL (ninguna alerta High), 10 WARN, 58 PASS**. Todas las advertencias eran cabeceras faltantes en la SPA servida por Nginx (la API ya las tenía con helmet). Se corrigieron en `frontend/nginx.conf`: CSP sin scripts inline y con `frame-ancestors 'none'`, X-Frame-Options, X-Content-Type-Options, HSTS, Referrer-Policy, Permissions-Policy, COOP y caché (`no-cache` el HTML, `immutable` los assets). Prueba: `backend/tests/nginxCabeceras.test.js`. Quedan aceptadas con motivo:
- **Cross-Origin-Embedder-Policy:** `require-corp` rompería el script de Google Identity del modo de acceso con Google.
- **Storable and Cacheable Content** en los assets: es intencional, porque tienen huella en el nombre y son públicos.
- **Timestamp Disclosure** y **Modern Web Application:** son informativas, sin riesgo.

Volver a correr el escaneo después de desplegar para la evidencia final.

**Segundo escaneo (2026-12-09 18:55, `zap-20261209-1855.html`):** otra vez 0 FAIL. La página principal ya sale con todas las cabeceras. Lo que siguió marcando venía de la **caché de Cloudflare** («Retrieved from Cache»): los assets y `robots.txt` se sirvieron con las cabeceras viejas. Se agregó un `robots.txt` real (`Disallow: /`, la app es privada) y el HTML pasa a `no-cache, no-store, must-revalidate`. Antes del escaneo final hay que vaciar la caché en Cloudflare (*Caching → Configuration → Purge Everything*). Se acepta `style-src 'unsafe-inline'`, que React y el botón de Google necesitan.

**Escaneo final de RNF-01 (2026-12-09 19:03, `zap-20261209-1903.html`): 0 FAIL, 61 PASS, 7 WARN. Cumple** el criterio de 0 alertas High. Las 7 advertencias que quedan están aceptadas con motivo:

| Advertencia | Decisión |
|---|---|
| Non-Storable Content, Retrieved from Cache | Intencional: el HTML no se guarda en caché y los assets con huella sí (Cloudflare) |
| CSP: style-src unsafe-inline | La necesitan los estilos de React y el botón de Google; los scripts no admiten inline |
| Cross-Origin-Embedder-Policy | `require-corp` rompería Google Identity |
| Permissions Policy en el JS | Corregida después del escaneo; solo aplica a documentos |
| Timestamp Disclosure, Modern Web Application | Informativas, sin riesgo |

## RNF-03 — Carga con 25 usuarios
1. Entrar como **administrador**, F12 → Consola → `localStorage.getItem('token')` y copiar el valor (dura 8 h; no compartirlo).
2. `.\validacion\carga\ejecutar-carga.ps1 -Token "<token>" -Anio 2026 -Trimestre 1`
   Para medir también el guardado: añadir `-EvalId <id> -EscribirEnEstaBase`, con el id de una evaluación en progreso de **datos de muestra** (`es_muestra`; k6 se niega con cualquier otra). Reenvía sus observaciones sin cambiarlas, pero cada guardado deja una fila en la bitácora.
3. k6 imprime ✓/✗ por umbral. Evidencia: `carga-*.txt` y `carga-*.json`. Anotar p95 de cada operación en la Tabla 27.
4. La meta de analítica (292 colaboradores < 30 s) no se puede medir con la demo de 7 personas: se registra con el volumen disponible y se declara la limitación.

## RNF-05 — Navegadores y exportaciones
Repetir en Chrome, Firefox y Safari (iPad sirve para Safari) y marcar cada casilla:
- [ ] Login por código de correo
- [ ] Panel del evaluador: lista y filtro
- [ ] Definir y confirmar objetivos
- [ ] Formulario: autoguardado ("Todos los cambios guardados") y marcar lista
- [ ] Panel admin: activar período, reabrir con plazo
- [ ] Descargar PDF individual (se abre y coincide con el puntaje)
- [ ] Descargar consolidado y abrirlo en **Excel** y en **Google Sheets** sin errores
- [ ] Tablero analítico: gráfico de tendencia visible
Evidencia: captura por navegador en `evidencias/navegadores-<navegador>.png` y la versión (Ayuda → Acerca de).

## RNF-06 — Respaldo, monitoreo y recuperación
1. Respaldo diario: `.\deploy\programar-respaldo.ps1 -Destino "$env:USERPROFILE\TiptiRespaldos"`; probar con `Start-ScheduledTask -TaskName 'Tipti respaldo diario'` y verificar el `.dump` + `.sha256`.
2. Monitoreo: crear en UptimeRobot (plan gratuito) un monitor HTTP(S) a `https://tipti-evaluacion.com/api/health` cada 5 min. Al final de la ventana de evaluación, exportar el % de uptime como evidencia.
3. Recuperación: cronometrar `.\deploy\restaurar.ps1 -Archivo <dump> -BaseAislada tipti_restore_ensayo` (meta < 1 h) y guardar la salida.

## RNF-02 — Protocolo de usabilidad (≥ 5 evaluadores de Tipti)
**Preparación.** Base demo; una cuenta de evaluador por participante (correo propio que reciba el código); consentimiento verbal de participación y de registro del tiempo; ningún dato real de personas evaluadas.

**Inducción (10 min).** Qué es el sistema, cómo entrar, qué es el autoguardado. Sin mostrar las tareas.

**Tareas cronometradas** (el observador anota inicio, fin y errores; no ayuda salvo bloqueo de más de 2 min, que se anota):
1. Ingresar con el código enviado al correo.
2. Abrir la evaluación asignada y definir y confirmar sus objetivos.
3. Registrar el resultado de cada objetivo y calificar las competencias.
4. Marcar la evaluación como revisada y lista.

**Métricas.**
- Tiempo de la primera evaluación completa (tareas 2–4): meta < 20 min.
- Tasa de error = campos obligatorios completados mal al primer intento / campos obligatorios: meta < 5 %.
- Cuestionario SUS (10 preguntas, escala 1–5) al terminar; puntaje SUS ≥ 68 se considera sobre el promedio.

**Registro** (una fila por participante, sin nombres, en `evidencias/usabilidad.csv`):
`participante;rol;tiempo_min;campos_obligatorios;errores;bloqueos;sus;comentarios`

**Preguntas SUS** (de acuerdo 1–5): 1) Creo que usaría este sistema con frecuencia. 2) Encontré el sistema innecesariamente complejo. 3) El sistema fue fácil de usar. 4) Necesitaría ayuda técnica para usarlo. 5) Las funciones estaban bien integradas. 6) Había demasiada inconsistencia. 7) La mayoría aprendería a usarlo rápido. 8) Fue muy engorroso de usar. 9) Me sentí seguro usándolo. 10) Tuve que aprender mucho antes de poder usarlo.
Cálculo: impares (respuesta − 1), pares (5 − respuesta); suma × 2,5.
