#!/usr/bin/env node
import { main } from '../src/cli.js';

main().catch((e) => {
  console.error(`autogtm: ${e.message}`);
  process.exit(1);
});
