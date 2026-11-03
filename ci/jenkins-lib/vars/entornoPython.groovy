// Paso reutilizable: entorno virtual de Python CACHEADO por el hash de
// requirements.txt. Si el hash no cambió, reutiliza el venv de la ejecución
// anterior (no reinstala pandas, scikit-learn, etc.).
// Uso: def py = entornoPython('analytics')   ->   sh "${py}/bin/pytest"
def call(String carpeta, String extras = 'pytest pytest-cov flake8') {
  def hash = sh(script: "sha256sum ${carpeta}/requirements.txt | cut -c1-16", returnStdout: true).trim()
  def venv = "${env.JENKINS_HOME}/.cache/venvs/${carpeta}-${hash}"
  sh """
    if [ -x "${venv}/bin/python" ]; then
      echo "CACHE HIT: reutilizando ${venv}"
    else
      echo "CACHE MISS: creando ${venv}"
      python3 -m venv "${venv}"
      "${venv}/bin/pip" install -q -r ${carpeta}/requirements.txt ${extras}
    fi
  """
  return venv
}
