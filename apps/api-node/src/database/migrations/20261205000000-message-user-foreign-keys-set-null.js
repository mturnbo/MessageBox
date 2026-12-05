'use strict';
const { DataTypes } = require('sequelize');

// Deleting a user keeps their messages for the other party, with sender_id or recipient_id set to NULL
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.changeColumn('messages', 'sender_id', { type: DataTypes.INTEGER, allowNull: true });
    await queryInterface.changeColumn('messages', 'recipient_id', { type: DataTypes.INTEGER, allowNull: true });
    await queryInterface.addConstraint('messages', {
      fields: ['sender_id'],
      type: 'foreign key',
      name: 'messages_sender_id_fk',
      references: { table: 'users', field: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    });
    await queryInterface.addConstraint('messages', {
      fields: ['recipient_id'],
      type: 'foreign key',
      name: 'messages_recipient_id_fk',
      references: { table: 'users', field: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    });
  },
  async down(queryInterface) {
    await queryInterface.removeConstraint('messages', 'messages_recipient_id_fk');
    await queryInterface.removeConstraint('messages', 'messages_sender_id_fk');
    await queryInterface.changeColumn('messages', 'recipient_id', { type: DataTypes.INTEGER, allowNull: false });
    await queryInterface.changeColumn('messages', 'sender_id', { type: DataTypes.INTEGER, allowNull: false });
  },
};
