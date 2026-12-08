#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/41478116a207c939fe1dd329505045ed228b3471f6d6c4b02dbc47f8e315de18/contract';
import endContract from '../../snapshots/41478116a207c939fe1dd329505045ed228b3471f6d6c4b02dbc47f8e315de18/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/12d0269f4651e1ac3b72d08d36d2042f9049028871d176409c7e908abda77b02/contract';
import startContract from '../../snapshots/12d0269f4651e1ac3b72d08d36d2042f9049028871d176409c7e908abda77b02/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [];
  }
}

MigrationCLI.run(import.meta.url, M);
