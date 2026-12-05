const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { join } = require('node:path');

const root = join(__dirname, '..');

function loadTs(filename) {
	const code = ts.transpileModule(fs.readFileSync(join(root, filename), 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	}).outputText;
	const exp = {};
	vm.runInNewContext(code, { exports: exp, TextEncoder, TextDecoder, Uint8Array, btoa, atob }, { filename });
	return exp;
}

const { rewriteProtectedWiringToFix, stripProtectedFromSes } = loadTs('src/utils/specctra.ts');
const { base64ToUtf8, utf8ToBase64 } = loadTs('src/utils/base64.ts');

test('rewriteProtectedWiringToFix converts wiring wire/via protect to fix without touching quotes or network', () => {
	const dsn = `(pcb "电源板"
  (network
    (net "foo (type protect)"
      (pins U1-1 R1-1)
      (type protect)
    )
  )
  (wiring
    (wire (path "Top Layer" 10 0 0 100 100)
      (net "foo (type protect)")
      (type
        protect)
    )
    (via "Via_1" 50 50
      (net "电源_3V3")
      (type protect)
    )
    (wire (path "Top Layer" 10 200 200 300 300)
      (net "SIG")
      (type route)
    )
  )
)`;
	const result = rewriteProtectedWiringToFix(dsn);
	assert.match(result, /\(net "foo \(type protect\)"\s+\(pins U1-1 R1-1\)\s+\(type protect\)/);
	assert.match(result, /\(wire \(path "Top Layer" 10 0 0 100 100\)[\s\S]*?\(type\s+fix\)/);
	assert.match(result, /\(via "Via_1" 50 50\s+\(net "电源_3V3"\)\s+\(type fix\)/);
	assert.match(result, /\(type route\)/);
});

test('stripProtectedFromSes strips protected wires/vias and empty nets while keeping normal routes', () => {
	const ses = `(session "board"
  (routes
    (network_out
      (net LOCKED
        (wire (path F.Cu 250 0 0 100 0) (type protect))
        (via "VIA" 100 0 (type protect))
      )
      (net "电源_3V3"
        (wire (path F.Cu 250 0 10 100 10) (type protect))
        (wire (path F.Cu 250 100 10 200 10))
        (via "VIA" 200 10)
      )
    )
  )
)`;
	const { ses: filtered, hasRoutes } = stripProtectedFromSes(ses);
	assert.equal(hasRoutes, true);
	assert.equal(filtered.includes('LOCKED'), false);
	assert.equal(filtered.includes('(type protect)'), false);
	assert.match(filtered, /\(net "电源_3V3"/);
	assert.match(filtered, /\(wire \(path F\.Cu 250 100 10 200 10\)\)/);
	assert.match(filtered, /\(via "VIA" 200 10\)/);
});

test('stripProtectedFromSes returns hasRoutes=false when all routes are protected', () => {
	const ses = `(session "board"
  (routes
    (network_out
      (net LOCKED
        (wire (path F.Cu 250 0 0 100 0) (type protect))
      )
    )
  )
)`;
	const { ses: filtered, hasRoutes } = stripProtectedFromSes(ses);
	assert.equal(hasRoutes, false);
	assert.equal(filtered.includes('LOCKED'), false);
});

test('utf8ToBase64 and base64ToUtf8 round-trip non-ASCII text', () => {
	const sample = '(net "电源_3V3_测试")';
	assert.equal(base64ToUtf8(utf8ToBase64(sample)), sample);
});
