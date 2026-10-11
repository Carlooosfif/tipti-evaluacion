// Cuentas de evaluador y de lectura — las gestiona el administrador (RRHH).
// Mismo controlador que /administradores con otra política (usuarios.service.js).
const crearControlador = require('./cuentas.controller');
const { POLITICAS } = require('../services/usuarios.service');

module.exports = crearControlador(POLITICAS.usuarios);
