// Cuentas de administrador — las gestiona el superadministrador (Sistemas).
// Mismo controlador que /usuarios con otra política (usuarios.service.js).
const crearControlador = require('./cuentas.controller');
const { POLITICAS } = require('../services/usuarios.service');

module.exports = crearControlador(POLITICAS.administradores);
