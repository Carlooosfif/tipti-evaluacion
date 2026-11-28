# Taller Argo Rollouts — Canary y Blue-Green

Despliegue progresivo del **frontend de la tesis** (Sistema de Evaluación de
Desempeño Tipti) en Kubernetes con Argo Rollouts. Las dos estrategias van
**separadas**: cada una tiene su carpeta, su namespace, su `Rollout` y sus
servicios.

```
k8s/argo-rollouts/
├── kind-config.yaml          cluster local (kind) con los NodePort expuestos
├── imagen/                   Dockerfile + nginx.conf de las versiones v1, v2, v3-falla
├── scripts/
│   ├── 01-preparar-entorno.sh   kind, kubectl y el plugin kubectl-argo-rollouts
│   ├── 02-crear-cluster.sh      cluster + controlador de Argo Rollouts
│   ├── 03-construir-imagenes.sh construye y carga las 3 imágenes
│   └── trafico.sh               reparto de tráfico medido dentro del cluster
├── canary/rollout.yaml       namespace rollouts-canary
└── blue-green/rollout.yaml   namespace rollouts-bluegreen
```

## Versiones de la aplicación

| Imagen | Franja en pantalla | `/version.json` | Uso |
|---|---|---|---|
| `tipti-frontend:v1` | azul | `{"version":"v1"}` | versión estable inicial |
| `tipti-frontend:v2` | verde | `{"version":"v2"}` | versión nueva y sana |
| `tipti-frontend:v3-falla` | roja | **HTTP 500** | falla simulada para el rollback |

Las tres se construyen desde el mismo código de `frontend/`. Solo cambia la
marca de versión que se agrega encima del build, así que la app no se modifica.

## Cumplimiento de las condiciones

| Condición | Dónde |
|---|---|
| `Rollout` en lugar de `Deployment` | `kind: Rollout` en los dos manifiestos |
| Canary con incrementos de 20% | `setWeight: 20/40/60/80` (5 réplicas = 1 pod por cada 20%) |
| Pausas entre etapas | un `pause` después de cada `setWeight` |
| Pausa que permite validar manualmente | `pause: {}` en 20% y 80% (indefinida), `pause: {duration: 2m}` en 40% y 60% |
| Imágenes distintas para v1 y v2 | `tipti-frontend:v1` y `tipti-frontend:v2` |
| Promoción manual | `kubectl argo rollouts promote` (Canary) y `autoPromotionEnabled: false` (Blue-Green) |
| Rollback | `v3-falla` → se detecta el error → `abort` + `undo` en las dos estrategias |

---

## 0. Preparación (una sola vez, en Codespaces)

```bash
cd k8s/argo-rollouts
chmod +x scripts/*.sh
./scripts/01-preparar-entorno.sh
export PATH="$HOME/.local/bin:$PATH"
./scripts/02-crear-cluster.sh
./scripts/03-construir-imagenes.sh
```

📸 **Captura 1:** `kubectl -n argo-rollouts get pods` (controlador corriendo)
y `docker images tipti-frontend` (las 3 imágenes).

En otra terminal, deja abierto el dashboard de Argo Rollouts (Codespaces
reenvía el puerto 3100):

```bash
kubectl argo rollouts dashboard
```

---

## 1. Estrategia Canary (`rollouts-canary`)

Atajos para esta sección:

```bash
NS=rollouts-canary
alias r="kubectl argo rollouts -n $NS"
```

### 1.1 Despliegue inicial (v1)

```bash
kubectl apply -f canary/rollout.yaml
r get rollout tipti-frontend --watch     # Ctrl+C cuando esté Healthy
./scripts/trafico.sh $NS tipti-frontend
```

📸 **Captura 2:** rollout `Healthy` con 5 pods v1, y tráfico 100% `v1`.
Opcional: abrir el puerto 30080 en el navegador (franja azul).

### 1.2 Nueva versión v2, de 20% en 20%

```bash
r set image tipti-frontend frontend=tipti-frontend:v2
r get rollout tipti-frontend             # Paused, SetWeight 20
./scripts/trafico.sh $NS tipti-frontend  # ≈20% v2 / 80% v1
```

📸 **Captura 3:** el rollout en *Paused* al 20% y el tráfico ≈20/80.

Aquí el despliegue **queda detenido hasta que yo lo valide**. Promoción manual:

```bash
r promote tipti-frontend                 # pasa a 40% y espera 2 min
./scripts/trafico.sh $NS tipti-frontend  # ≈40% v2
```

Pasa solo a 60% al terminar los 2 minutos (o antes con otro `promote`) y se
detiene otra vez en **80%** hasta la siguiente promoción manual:

```bash
r get rollout tipti-frontend --watch     # esperar al 80% Paused
./scripts/trafico.sh $NS tipti-frontend  # ≈80% v2
r promote tipti-frontend                 # 100%: v2 pasa a ser la estable
```

📸 **Captura 4:** al menos una etapa intermedia (40%, 60% u 80%) con su
reparto, y el estado final `Healthy` con 100% `v2` (franja verde).

### 1.3 Falla simulada y rollback

```bash
r set image tipti-frontend frontend=tipti-frontend:v3-falla
./scripts/trafico.sh $NS tipti-frontend  # ≈20% ERROR-500
```

📸 **Captura 5:** la canary al 20% devolviendo `ERROR-500`. Con esa evidencia
no se promueve:

```bash
r abort tipti-frontend                   # todo el tráfico vuelve a v2
./scripts/trafico.sh $NS tipti-frontend  # 100% v2, 0 errores
r undo tipti-frontend                    # el spec vuelve a v2 → Healthy
r get rollout tipti-frontend
```

📸 **Captura 6:** el estado `Degraded` después del `abort` (canary en 0) y
luego `Healthy` en v2 después del `undo`, con el historial de revisiones.

---

## 2. Estrategia Blue-Green (`rollouts-bluegreen`)

```bash
NS=rollouts-bluegreen
alias r="kubectl argo rollouts -n $NS"
```

### 2.1 Despliegue inicial (v1 = blue)

```bash
kubectl apply -f blue-green/rollout.yaml
r get rollout tipti-frontend --watch
./scripts/trafico.sh $NS tipti-frontend-activo
```

📸 **Captura 7:** `Healthy`, servicio activo 100% `v1` (puerto 30081, azul).

### 2.2 Nueva versión v2 (green) en preview

```bash
r set image tipti-frontend frontend=tipti-frontend:v2
r get rollout tipti-frontend                     # Paused: espera promoción
./scripts/trafico.sh $NS tipti-frontend-activo   # sigue 100% v1
./scripts/trafico.sh $NS tipti-frontend-preview  # 100% v2
```

📸 **Captura 8:** los dos entornos vivos a la vez: activo en v1 y preview en
v2 (puertos 30081 azul y 30082 verde en el navegador).

Validada la versión green, promoción manual:

```bash
r promote tipti-frontend
./scripts/trafico.sh $NS tipti-frontend-activo   # 100% v2
```

📸 **Captura 9:** el activo en v2. Los pods v1 se mantienen 2 minutos
(`scaleDownDelaySeconds`) antes de eliminarse.

### 2.3 Falla simulada y rollback

```bash
r set image tipti-frontend frontend=tipti-frontend:v3-falla
./scripts/trafico.sh $NS tipti-frontend-preview  # 100% ERROR-500
./scripts/trafico.sh $NS tipti-frontend-activo   # 100% v2: los usuarios no lo ven
```

📸 **Captura 10:** el preview fallando mientras el activo sigue sano.

```bash
r abort tipti-frontend          # se descarta la versión green
r undo tipti-frontend           # el spec vuelve a v2 → Healthy
r get rollout tipti-frontend
```

📸 **Captura 11:** después del rollback, el activo sigue en v2 y ningún
usuario recibió la versión con falla.

---

## Limpieza

```bash
kind delete cluster --name rollouts
```
