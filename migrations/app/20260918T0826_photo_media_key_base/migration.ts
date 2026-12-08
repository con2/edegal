#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/7240158be8408d03ad8d2748f7c5282d330350b30ab73c44c75bcc47f66a59b1/contract';
import endContract from '../../snapshots/7240158be8408d03ad8d2748f7c5282d330350b30ab73c44c75bcc47f66a59b1/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/8e925358f145417eb7bd1adeb78f67be0d612528f49e9c84ed4fea318df60cce/contract';
import startContract from '../../snapshots/8e925358f145417eb7bd1adeb78f67be0d612528f49e9c84ed4fea318df60cce/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'v4_photo',
        column: col('media_key_base', 'text', {
          notNull: true,
          default: lit(''),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
