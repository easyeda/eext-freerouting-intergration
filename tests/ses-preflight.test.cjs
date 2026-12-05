const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { join } = require('node:path');

const root = join(__dirname, '..');
const valid = fs.readFileSync(join(__dirname, 'fixtures', 'locked-trace.ses'), 'utf8');
const enc = (s) => Buffer.from(s, 'utf8').toString('base64');

function load(filename, environment, mocks) {
	const converted = ts.transpileModule(fs.readFileSync(join(root, filename), 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	}).outputText;
	const exp = {};
	vm.runInNewContext(
		converted,
		{
			...environment,
			TextEncoder,
			TextDecoder,
			Uint8Array,
			exports: exp,
			require: (name) => {
				if (!(name in mocks)) throw Error(name);
				return mocks[name];
			},
		},
		{ filename },
	);
	return exp;
}

const specctra = load('src/utils/specctra.ts', {}, {});
const base64 = load('src/utils/base64.ts', { atob, btoa, Blob: class {}, File: class {} }, {});

async function run({ final, preview, preserveExistingRouting = true, dsnText = '' }) {
	const actions = [];
	const deletedIds = [];
	let importedText = null;
	let uploadedDsn = null;
	let polls = 0;
	let importCount = 0;

	const primitiveMock = (kind) => ({
		getAllPrimitiveId: async () => (importCount === 0 ? [`old-${kind}`] : [`old-${kind}`, `new-${kind}-${importCount}`]),
		delete: async (ids) => {
			if (ids.length) {
				actions.push('delete');
				deletedIds.push(...ids);
			}
		},
	});

	const doc = {
		startCalculatingRatline: async () => actions.push('ratline'),
		importAutoRouteSesFile: async (file) => {
			actions.push('import');
			importCount++;
			importedText = Buffer.from(file.data, 'base64').toString('utf8');
			return true;
		},
	};
	const env = {
		atob,
		btoa,
		console: { log() {}, error() {}, warn() {} },
		setTimeout,
		clearTimeout,
		Date,
		eda: {
			pcb_Document: doc,
			pcb_PrimitiveLine: primitiveMock('line'),
			pcb_PrimitiveArc: primitiveMock('arc'),
			pcb_PrimitiveVia: primitiveMock('via'),
			pcb_ManufactureData: { getDsnFile: async () => ({ name: 'locked-trace.dsn' }) },
			pcb_Drc: { check: async () => actions.push('drc') },
			sys_LoadingAndProgressBar: { destroyProgressBar() {} },
		},
	};
	const api = {
		createSession: async () => ({ id: '1' }),
		enqueueJob: async () => ({ id: '2' }),
		updateSettings: async () => {},
		submitInput: async (_jobId, _name, data) => {
			uploadedDsn = data ? Buffer.from(data, 'base64').toString('utf8') : '';
		},
		startJob: async () => {},
		getJobStatus: async () => ({ state: preview !== undefined && !polls++ ? 'RUNNING' : 'COMPLETED' }),
		getJobLogs: async () => [],
		getJobOutput: async () => (final === null ? null : { data: final, filename: 'routed.ses' }),
		getJobOutputPartial: async () => ({ data: preview }),
	};
	const importer = load('src/importer/SESImporter.ts', env, {
		'../utils/base64': { ...base64, base64ToFile: (data) => ({ data }) },
		'../utils/specctra': specctra,
	});
	const { FreeRoutingRouter } = load('src/router/FreeRoutingRouter.ts', env, {
		'../api/FreeRoutingAPI': { FreeRoutingAPI: api },
		'../importer/SESImporter': importer,
		'../types': { POLL_INTERVAL: 1, PREVIEW_INTERVAL: 0 },
		'../utils/toast': { t: (x) => x },
		'../utils/base64': { ...base64, fileToBase64: async () => (dsnText ? enc(dsnText) : '') },
		'../utils/specctra': specctra,
	});
	const result = await new FreeRoutingRouter().route({ maxPasses: 10, preserveExistingRouting });
	return { result, actions, deletedIds, importedText, uploadedDsn };
}

for (const [name, buf] of [
	['invalid base64', '%%%'],
	['non-SES', enc('<html/>')],
	['truncated SES', enc(valid.slice(0, valid.lastIndexOf(')')))],
	['not a session token', enc('(sessionish file)')],
	['multiple sessions', enc(valid + valid)],
	['empty', ''],
	['missing response', null],
]) {
	test('final ' + name + ' leaves every primitive untouched', async () => {
		const { result, actions } = await run({ final: buf });
		assert.equal(result.success, false);
		assert.deepEqual(actions, []);
	});
}

test('bad partial is ignored before the successful final result (preserve=true)', async () => {
	const { result, actions, deletedIds, importedText } = await run({ preview: enc('<html/>'), final: enc(valid) });
	assert.equal(result.success, true);
	assert.deepEqual(actions, ['ratline', 'import', 'drc']);
	assert.deepEqual(deletedIds, []);
	assert.equal(importedText.includes('LOCKED'), false);
	assert.equal(importedText.includes('SIGNAL'), true);
});

test('valid partial and final SES: pre-existing preserved, only preview-created routes deleted', async () => {
	const { result, actions, deletedIds } = await run({ preview: enc(valid), final: enc(valid) });
	assert.equal(result.success, true);
	assert.deepEqual(actions, ['import', 'ratline', 'delete', 'delete', 'delete', 'import', 'drc']);
	assert.deepEqual(deletedIds, ['new-line-1', 'new-arc-1', 'new-via-1']);
});

test('preserveExistingRouting=false clears unlocked primitives before DSN export and rewrites protect->fix', async () => {
	const dsn = '(pcb "b" (wiring (wire (path F.Cu 10 0 0 10 10) (net LOCKED) (type protect))))';
	const { result, actions, deletedIds, uploadedDsn } = await run({
		final: enc(valid),
		preserveExistingRouting: false,
		dsnText: dsn,
	});
	assert.equal(result.success, true);
	assert.deepEqual(actions, ['delete', 'delete', 'delete', 'ratline', 'delete', 'delete', 'delete', 'import', 'drc']);
	assert.ok(deletedIds.includes('old-line'));
	assert.match(uploadedDsn, /\(type fix\)/);
});

test('100% protected SES short-circuits as clean no-op without calling importAutoRouteSesFile', async () => {
	const allProtectedSes = `(session "s" (routes (network_out (net LOCKED (wire (path F.Cu 250 0 0 10 10) (type protect))))))`;
	const { result, actions } = await run({ final: enc(allProtectedSes) });
	assert.equal(result.success, true);
	assert.deepEqual(actions, ['ratline', 'drc']);
});
