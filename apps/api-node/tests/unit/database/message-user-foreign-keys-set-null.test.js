import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Migrations are CommonJS files in an ESM package, so evaluate the source the way sequelize-cli loads it
const loadMigration = () => {
  const path = new URL('../../../src/database/migrations/20261205000000-message-user-foreign-keys-set-null.js', import.meta.url);
  const module = { exports: {} };
  new Function('module', 'require', readFileSync(path, 'utf8'))(module, createRequire(import.meta.url));
  return module.exports;
};

describe('message user foreign keys migration', () => {
  let migration, queryInterface;

  beforeEach(() => {
    migration = loadMigration();
    queryInterface = {
      getForeignKeyReferencesForTable: jest.fn().mockResolvedValue([]),
      removeConstraint: jest.fn().mockResolvedValue(),
      changeColumn: jest.fn().mockResolvedValue(),
      addConstraint: jest.fn().mockResolvedValue(),
    };
  });

  it('drops foreign keys a create_all schema already has on sender_id and recipient_id', async () => {
    queryInterface.getForeignKeyReferencesForTable.mockResolvedValue([
      { constraintName: 'messages_ibfk_1', columnName: 'sender_id', referencedTableName: 'users' },
      { constraintName: 'messages_ibfk_2', columnName: 'recipient_id', referencedTableName: 'users' },
    ]);

    await migration.up(queryInterface);

    expect(queryInterface.removeConstraint.mock.calls).toEqual([
      ['messages', 'messages_ibfk_1'],
      ['messages', 'messages_ibfk_2'],
    ]);
    const firstAdd = queryInterface.addConstraint.mock.invocationCallOrder[0];
    expect(Math.max(...queryInterface.removeConstraint.mock.invocationCallOrder)).toBeLessThan(firstAdd);
  });

  it('leaves unrelated foreign keys alone', async () => {
    queryInterface.getForeignKeyReferencesForTable.mockResolvedValue([
      { constraintName: 'messages_thread_fk', columnName: 'thread_id', referencedTableName: 'threads' },
      { constraintName: 'messages_other_fk', columnName: 'sender_id', referencedTableName: 'accounts' },
    ]);

    await migration.up(queryInterface);

    expect(queryInterface.removeConstraint).not.toHaveBeenCalled();
  });

  it('makes both columns nullable and adds SET NULL foreign keys to users', async () => {
    await migration.up(queryInterface);

    expect(queryInterface.changeColumn.mock.calls.map(([, column, spec]) => [column, spec.allowNull])).toEqual([
      ['sender_id', true],
      ['recipient_id', true],
    ]);
    expect(queryInterface.addConstraint.mock.calls.map(([, spec]) => [spec.name, spec.fields, spec.onDelete])).toEqual([
      ['messages_sender_id_fk', ['sender_id'], 'SET NULL'],
      ['messages_recipient_id_fk', ['recipient_id'], 'SET NULL'],
    ]);
  });
});
