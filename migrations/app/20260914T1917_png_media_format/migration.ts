#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/6fad4a08f55a5e979bb07b37f84d0e9d3c4dd0cf1dc960f4a073fa27218046ab/contract';
import startContract from '../../snapshots/6fad4a08f55a5e979bb07b37f84d0e9d3c4dd0cf1dc960f4a073fa27218046ab/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/8e925358f145417eb7bd1adeb78f67be0d612528f49e9c84ed4fea318df60cce/contract';
import endContract from '../../snapshots/8e925358f145417eb7bd1adeb78f67be0d612528f49e9c84ed4fea318df60cce/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addNativeEnumValue({ schema: 'public', typeName: 'v4_media_format', value: 'png' }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
