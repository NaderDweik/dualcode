#!/usr/bin/env node
'use strict';
// The `dualcode` terminal command. The compiled binary starts from src/cli/binary.js instead.
require('../src/cli/main').main(process.argv.slice(2)).then(code => process.exit(code), e => { console.error(e?.stack || e); process.exit(1); });
