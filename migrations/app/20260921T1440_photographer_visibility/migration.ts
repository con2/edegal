#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/1f254b6c95041de4ce953ab616a590d221362d00037702920fcfa315767f0c57/contract';
import endContract from '../../snapshots/1f254b6c95041de4ce953ab616a590d221362d00037702920fcfa315767f0c57/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/81a1bcc6d6fb768a9d9d11230a89311bda60569f5a3dfd301e6c8354a13da814/contract';
import startContract from '../../snapshots/81a1bcc6d6fb768a9d9d11230a89311bda60569f5a3dfd301e6c8354a13da814/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'v4_photographer',
        column: col('visibility', '"v4_album_visibility"', {
          notNull: true,
          default: lit('public'),
          codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'v4_album_visibility' } },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
