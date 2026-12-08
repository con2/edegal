#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/5655814c7cfd20574aa69a157f409a79b4e992092d4f6b3a47cbccaacbc9ce92/contract';
import startContract from '../../snapshots/5655814c7cfd20574aa69a157f409a79b4e992092d4f6b3a47cbccaacbc9ce92/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/55af8bcf902bbc52daf4605e50f11ac8953a15730e7df116261cae51eef38575/contract';
import endContract from '../../snapshots/55af8bcf902bbc52daf4605e50f11ac8953a15730e7df116261cae51eef38575/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropConstraint({
        schema: 'public',
        table: 'v4_user',
        constraint: 'v4_user_username_key',
      }),
      this.dropColumn({ schema: 'public', table: 'v4_user', column: 'username' }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
