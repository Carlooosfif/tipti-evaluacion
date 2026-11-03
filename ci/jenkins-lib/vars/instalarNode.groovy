// Paso reutilizable: instala las dependencias de un proyecto Node usando la
// caché persistente de npm (npm_config_cache, fuera del workspace).
// Uso: instalarNode('backend')
def call(String carpeta) {
  dir(carpeta) {
    sh 'npm ci --prefer-offline --no-audit --no-fund'
  }
}
