#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/55af8bcf902bbc52daf4605e50f11ac8953a15730e7df116261cae51eef38575/contract';
import startContract from '../../snapshots/55af8bcf902bbc52daf4605e50f11ac8953a15730e7df116261cae51eef38575/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/0b742f4bf1deab87276b71a5fdbcebd1b2c27a8d832a7b72a2a03da2a0b7f8c4/contract';
import endContract from '../../snapshots/0b742f4bf1deab87276b71a5fdbcebd1b2c27a8d832a7b72a2a03da2a0b7f8c4/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'v4_photographer',
        column: col('cover_photo_id', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
      }),
      this.createIndex({
        schema: 'public',
        table: 'v4_photographer',
        index: 'v4_photographer_cover_photo_id_idx_caa9ddb0',
        columns: ['cover_photo_id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'v4_photographer',
        foreignKey: {
          name: 'v4_photographer_cover_photo_id_fkey',
          columns: ['cover_photo_id'],
          references: { schema: 'public', table: 'v4_photo', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
