// =====================================================================
// TAREA 1 - Automatización de tareas en pipeline CI (Jenkins) - Individual
// Proyecto: tipti-evaluacion (React/Vite + Node/Express + FastAPI)
// Etapas: 1) Integración repo privado  2) Compilación y test  3) Notificación
// =====================================================================
pipeline {
  agent any

  tools {
    nodejs 'node22'   // Manage Jenkins > Tools > NodeJS installations (nombre exacto)
  }

  environment {
    REPO_URL = 'https://github.com/Carlooosfif/tipti-evaluacion.git'
    BRANCH   = 'main'
  }

  options {
    timestamps()
    timeout(time: 20, unit: 'MINUTES')
  }

  stages {

    stage('1. Integración repo privado') {
      steps {
        // 'github-cred' = Username/Password (usuario GitHub + Personal Access Token)
        git url: env.REPO_URL, branch: env.BRANCH, credentialsId: 'github-cred'
        sh 'git log -1 --pretty="Último commit: %h - %an: %s"'
      }
    }

    stage('2. Compilación y test automatizados') {
      steps {
        dir('backend') {
          sh 'npm ci --no-audit --no-fund'
          sh 'npx jest --ci'          // 45 suites / 1421 tests
        }
        dir('frontend') {
          sh 'npm ci --no-audit --no-fund'
          sh 'npm run build'          // compilación de producción (Vite)
        }
      }
    }
  }

  // 3. Notificación de ejecución exitosa o fallida
  post {
    success { notificarTelegram('✅ ÉXITO') }
    failure { notificarTelegram('❌ FALLÓ') }
    aborted { notificarTelegram('⚠️ ABORTADO') }
  }
}

def notificarTelegram(String estado) {
  def duracion = currentBuild.durationString.replace(' and counting', '')
  def mensaje  = "${estado}\nJob: ${env.JOB_NAME} #${env.BUILD_NUMBER}\nDuración: ${duracion}\n${env.BUILD_URL}"

  withCredentials([
    string(credentialsId: 'telegram-token',   variable: 'TG_TOKEN'),
    string(credentialsId: 'telegram-chat-id', variable: 'TG_CHAT')
  ]) {
    withEnv(["TG_MSG=${mensaje}"]) {
      sh '''
        curl -s -o /dev/null -w "Telegram HTTP %{http_code}\\n" -X POST \
          "https://api.telegram.org/bot${TG_TOKEN}/sendMessage" \
          --data-urlencode "chat_id=${TG_CHAT}" \
          --data-urlencode "text=${TG_MSG}"
      '''
    }
  }
}
