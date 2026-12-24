const { DataTypes } = require('sequelize');
const database = require('../sequelize');

module.exports = database.define('botConfig', {
    key: { type: DataTypes.TEXT, primaryKey: true },
    value: DataTypes.TEXT,
});
