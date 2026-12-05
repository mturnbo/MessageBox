'use strict';
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.addConstraint('messages', {
      fields: ['sender_id'],
      type: 'foreign key',
      name: 'messages_sender_id_fk',
      references: { table: 'users', field: 'id' },
      onDelete: 'RESTRICT',
      onUpdate: 'CASCADE',
    });
    await queryInterface.addConstraint('messages', {
      fields: ['recipient_id'],
      type: 'foreign key',
      name: 'messages_recipient_id_fk',
      references: { table: 'users', field: 'id' },
      onDelete: 'RESTRICT',
      onUpdate: 'CASCADE',
    });
  },
  async down(queryInterface) {
    await queryInterface.removeConstraint('messages', 'messages_recipient_id_fk');
    await queryInterface.removeConstraint('messages', 'messages_sender_id_fk');
  },
};
