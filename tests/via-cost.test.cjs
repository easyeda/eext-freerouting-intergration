const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { join } = require('node:path');

const root = join(__dirname, '..');
const html = fs.readFileSync(join(root, 'iframe/routing.html'), 'utf8');

function customOptions(viaCost) {
	const elements = new Map();
	const element = (id) => {
		if (!elements.has(id)) {
			const tag = html.match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'))?.[0] ?? '';
			elements.set(id, {
				value: tag.match(/\bvalue="([^"]*)"/)?.[1] ?? '',
				children: [],
				addEventListener(type, listener) { this[type] = listener; },
				appendChild(child) { this.children.push(child); },
			});
		}
		return elements.get(id);
	};
	const messages = [];
	const eda = { sys_MessageBus: { publish: (_channel, payload) => messages.push(payload) } };
	const document = {
		getElementById: element,
		querySelector: element,
		querySelectorAll: () => [],
		createElement: () => ({}),
	};
	if (viaCost !== undefined) element('viaCosts').value = viaCost;
	element('maxPasses').value = '7';
	vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
		document, eda, window: { eda }, setInterval() {}, setTimeout() {}, clearInterval() {},
	});
	element('btnRoute').click();
	return messages.find(({ type }) => type === 'start-custom').options;
}

async function settingsRequest(options) {
	const actualRequests = [];
	const context = {
		console: { error() {}, warn() {}, log() {} }, setTimeout, clearTimeout,
		eda: {
			pcb_ManufactureData: { getDsnFile: async () => ({ name: 'demo.dsn' }) },
			sys_ClientUrl: {
				async request(url, method, body) {
					if (url.endsWith('/sessions/create')) return { ok: true, json: async () => ({ id: 'session' }) };
					if (url.endsWith('/jobs/enqueue')) return { ok: true, json: async () => ({ id: 'job' }) };
					if (url.endsWith('/jobs/job/settings')) {
						actualRequests.push({ method, body: JSON.parse(body) });
						return { ok: true, status: 204 };
					}
					if (url.endsWith('/jobs/job/input')) return { ok: false, status: 400, text: async () => 'No board required' };
					throw new Error('Unexpected request: ' + url);
				},
			},
		},
	};
	function load(file, dependencies = {}) {
		const exports = {};
		const code = ts.transpileModule(fs.readFileSync(join(root, file), 'utf8'), {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
		}).outputText;
		vm.runInNewContext(code, { ...context, exports, require: (name) => dependencies[name] }, { filename: file });
		return exports;
	}
	const types = load('src/types/index.ts');
	const api = load('src/api/FreeRoutingAPI.ts', { '../types': types });
	const { FreeRoutingRouter } = load('src/router/FreeRoutingRouter.ts', {
		'../api/FreeRoutingAPI': api,
		'../types': types,
		'../importer/SESImporter': {},
		'../utils/base64': { fileToBase64: async () => '' },
		'../utils/toast': { t: (value) => value },
	});
	await assert.rejects(new FreeRoutingRouter().route(options ?? types.QUICK_ROUTE_OPTIONS), /No board required/);
	assert.equal(actualRequests.length, 1);
	assert.equal(actualRequests[0].method, 'POST');
	return actualRequests[0].body;
}

for (const [name, input, expected] of [
	['untouched', undefined, undefined],
	['cleared', '', undefined],
	['explicit 50', '50', 50],
	['explicit 173', '173', 173],
	['zero clamps to 1', '0', 1],
	['below min clamps to 1', '-5', 1],
	['above max clamps to 1000', '1001', 1000],
	['decimal rounds to 51', '50.5', 51],
	['non-numeric inherits', 'abc', undefined],
]) {
	test(`custom Via Cost: ${name}`, async () => {
		const body = await settingsRequest(customOptions(input));
		assert.equal(body.max_passes, 7);
		assert.equal(body.max_threads, 4);
		assert.equal(Object.hasOwn(body, 'via_costs'), false);
		assert.deepEqual(body.scoring, expected === undefined ? undefined : { via_costs: expected });
	});
}

test('quick routing inherits Via Cost', async () => {
	const body = await settingsRequest();
	assert.equal(body.max_passes, 50);
	assert.equal(Object.hasOwn(body, 'via_costs'), false);
	assert.equal(body.scoring, undefined);
});
