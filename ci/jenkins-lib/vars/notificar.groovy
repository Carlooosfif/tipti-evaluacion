// Paso reutilizable: publica el estado del build en el commit de GitHub
// (check verde/rojo/amarillo) y avisa por Telegram.
// estado: 'pending' | 'success' | 'failure' | 'error'
// Uso: notificar('success', 'Pipeline OK')
def call(String estado, String descripcion) {
  githubEstado(estado, descripcion)
  if (estado != 'pending') {
    telegram(estado, descripcion)
  }
}

def githubEstado(String estado, String descripcion) {
  def repo = env.GITHUB_REPO ?: 'Carlooosfif/tipti-evaluacion'
  withCredentials([usernamePassword(credentialsId: 'github-cred',
                                    usernameVariable: 'GH_USER', passwordVariable: 'GH_TOKEN')]) {
    withEnv(["GH_REPO=${repo}", "GH_SHA=${env.GIT_COMMIT}", "GH_STATE=${estado}",
             "GH_DESC=${descripcion}", "GH_CTX=jenkins/${env.JOB_BASE_NAME}"]) {
      sh '''
        curl -s -o /dev/null -w "GitHub status ${GH_STATE}: HTTP %{http_code}\\n" -X POST \
          -H "Authorization: Bearer ${GH_TOKEN}" -H "Accept: application/vnd.github+json" \
          "https://api.github.com/repos/${GH_REPO}/statuses/${GH_SHA}" \
          -d "{\\"state\\":\\"${GH_STATE}\\",\\"context\\":\\"${GH_CTX}\\",\\"description\\":\\"${GH_DESC}\\",\\"target_url\\":\\"${BUILD_URL}\\"}"
      '''
    }
  }
}

def telegram(String estado, String descripcion) {
  def icono = [success: '✅', failure: '❌', error: '⚠️'][estado] ?: 'ℹ️'
  def duracion = currentBuild.durationString.replace(' and counting', '')
  def mensaje = "${icono} ${descripcion}\nRama: ${env.BRANCH_NAME}\nJob: ${env.JOB_NAME} #${env.BUILD_NUMBER}\nDuración: ${duracion}\n${env.BUILD_URL}"
  withCredentials([string(credentialsId: 'telegram-token', variable: 'TG_TOKEN'),
                   string(credentialsId: 'telegram-chat-id', variable: 'TG_CHAT')]) {
    withEnv(["TG_MSG=${mensaje}"]) {
      sh '''
        curl -s -o /dev/null -w "Telegram HTTP %{http_code}\\n" -X POST \
          "https://api.telegram.org/bot${TG_TOKEN}/sendMessage" \
          --data-urlencode "chat_id=${TG_CHAT}" --data-urlencode "text=${TG_MSG}"
      '''
    }
  }
}
