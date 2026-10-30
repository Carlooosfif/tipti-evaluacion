function formatoPonderado(valor) {
  return valor == null ? '—' : Number(valor).toLocaleString('es-EC', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
}
module.exports = { formatoPonderado };
