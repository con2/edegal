#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/12a852c027c65661ecd2ebf4b671cb8d47749991c826b76aa88a2b4676556cb9/contract';
import endContract from '../../snapshots/12a852c027c65661ecd2ebf4b671cb8d47749991c826b76aa88a2b4676556cb9/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/0b742f4bf1deab87276b71a5fdbcebd1b2c27a8d832a7b72a2a03da2a0b7f8c4/contract';
import startContract from '../../snapshots/0b742f4bf1deab87276b71a5fdbcebd1b2c27a8d832a7b72a2a03da2a0b7f8c4/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createNativeEnumType({
        schema: 'public',
        typeName: 'v4_album_layout',
        members: ['simple', 'yearly'],
      }),
      this.addColumn({
        schema: 'public',
        table: 'v4_album',
        column: col('layout', '"v4_album_layout"', {
          notNull: true,
          default: lit('simple'),
          codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'v4_album_layout' } },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
