#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/444793c862d1ce996b250511035995ac4be7a8ea3048342aee447b014a21ca62/contract';
import startContract from '../../snapshots/444793c862d1ce996b250511035995ac4be7a8ea3048342aee447b014a21ca62/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/12d0269f4651e1ac3b72d08d36d2042f9049028871d176409c7e908abda77b02/contract';
import endContract from '../../snapshots/12d0269f4651e1ac3b72d08d36d2042f9049028871d176409c7e908abda77b02/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createNativeEnumType({
        schema: 'public',
        typeName: 'v4_media_backend',
        members: ['fs', 's3'],
      }),
      this.addColumn({
        schema: 'public',
        table: 'v4_media',
        column: col('backend', '"v4_media_backend"', {
          notNull: true,
          default: lit('fs'),
          codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'v4_media_backend' } },
        }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
