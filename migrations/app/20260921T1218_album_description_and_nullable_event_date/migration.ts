#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/7240158be8408d03ad8d2748f7c5282d330350b30ab73c44c75bcc47f66a59b1/contract';
import startContract from '../../snapshots/7240158be8408d03ad8d2748f7c5282d330350b30ab73c44c75bcc47f66a59b1/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/81a1bcc6d6fb768a9d9d11230a89311bda60569f5a3dfd301e6c8354a13da814/contract';
import endContract from '../../snapshots/81a1bcc6d6fb768a9d9d11230a89311bda60569f5a3dfd301e6c8354a13da814/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'v4_album',
        column: col('description', 'text', {
          notNull: true,
          default: lit(''),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.dropNotNull({ schema: 'public', table: 'v4_album', column: 'event_date' }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
