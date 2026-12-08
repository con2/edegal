#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/444793c862d1ce996b250511035995ac4be7a8ea3048342aee447b014a21ca62/contract';
import endContract from '../../snapshots/444793c862d1ce996b250511035995ac4be7a8ea3048342aee447b014a21ca62/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/1f254b6c95041de4ce953ab616a590d221362d00037702920fcfa315767f0c57/contract';
import startContract from '../../snapshots/1f254b6c95041de4ce953ab616a590d221362d00037702920fcfa315767f0c57/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'v4_periodic_task',
        columns: [
          col('claimed_at', 'timestamptz', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-string@1' },
          }),
          col('last_success_claimed_at', 'timestamptz', {
            codecRef: { codecId: 'pg/timestamptz-string@1' },
          }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['name'])],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
