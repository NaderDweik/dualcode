'use strict';
// Entry point of the standalone binary (bun build --compile). Marks the process so helpers that would start
// `node <script>` run through this binary instead (see the LM Studio adapter).
process.env.DUALCODE_SELF = '1';
require('./main').main(process.argv.slice(2)).then(code => process.exit(code), e => { console.error(e?.stack || e); process.exit(1); });
