/**
 * Specctra DSN / SES S-表达式轻量级扫描与转换工具
 * 单遍线性扫描，正确处理引号字符串与转义字符，避免正则误伤网络名
 */

interface Span {
	start: number;
	end: number;
}

interface ChildScope {
	name: string;
	start: number;
	end: number;
}

function isWhitespace(ch: string): boolean {
	return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function skipWhitespace(text: string, pos: number, limit: number): number {
	while (pos < limit && isWhitespace(text[pos])) {
		pos++;
	}
	return pos;
}

function skipQuotedString(text: string, quotePos: number, limit: number): number {
	let pos = quotePos + 1;
	while (pos < limit) {
		const ch = text[pos];
		if (ch === '\\') {
			pos += 2;
		} else if (ch === '"') {
			return pos + 1;
		} else {
			pos++;
		}
	}
	return limit;
}

function readAtom(text: string, pos: number, limit: number): { value: string; nextPos: number } {
	const start = pos;
	while (pos < limit && !isWhitespace(text[pos]) && text[pos] !== '(' && text[pos] !== ')') {
		pos++;
	}
	return { value: text.slice(start, pos), nextPos: pos };
}

function findScopeEnd(text: string, openParenPos: number, limit: number): number {
	let depth = 0;
	let pos = openParenPos;
	while (pos < limit) {
		const ch = text[pos];
		if (ch === '"') {
			pos = skipQuotedString(text, pos, limit);
			continue;
		}
		if (ch === '(') {
			depth++;
		} else if (ch === ')') {
			depth--;
			if (depth === 0) {
				return pos + 1;
			}
		}
		pos++;
	}
	return -1;
}

function findDirectChildScopes(text: string, parentStart: number, parentEnd: number): ChildScope[] {
	const scopes: ChildScope[] = [];
	let pos = skipWhitespace(text, parentStart + 1, parentEnd - 1);
	// 跳过父节点自身名称
	if (pos < parentEnd - 1 && text[pos] !== '(') {
		if (text[pos] === '"') {
			pos = skipQuotedString(text, pos, parentEnd - 1);
		} else {
			pos = readAtom(text, pos, parentEnd - 1).nextPos;
		}
	}

	while (pos < parentEnd - 1) {
		pos = skipWhitespace(text, pos, parentEnd - 1);
		if (pos >= parentEnd - 1) break;
		const ch = text[pos];
		if (ch === '"') {
			pos = skipQuotedString(text, pos, parentEnd - 1);
		} else if (ch === '(') {
			const end = findScopeEnd(text, pos, parentEnd);
			if (end === -1) break;
			const nameStart = skipWhitespace(text, pos + 1, end - 1);
			const { value: name } = readAtom(text, nameStart, end - 1);
			scopes.push({ name, start: pos, end });
			pos = end;
		} else {
			pos = readAtom(text, pos, parentEnd - 1).nextPos;
		}
	}
	return scopes;
}

function findProtectedTypeTokenSpan(text: string, scopeStart: number, scopeEnd: number): Span | null {
	const children = findDirectChildScopes(text, scopeStart, scopeEnd);
	for (const child of children) {
		if (child.name !== 'type') continue;
		const nameEnd = skipWhitespace(text, child.start + 1, child.end - 1) + 4;
		const valStart = skipWhitespace(text, nameEnd, child.end - 1);
		const { value, nextPos } = readAtom(text, valStart, child.end - 1);
		if (value === 'protect') {
			const afterVal = skipWhitespace(text, nextPos, child.end - 1);
			if (afterVal === child.end - 1) {
				return { start: valStart, end: nextPos };
			}
		}
	}
	return null;
}

function removeSpans(text: string, spans: Span[]): string {
	if (spans.length === 0) return text;
	const parts: string[] = [];
	let cursor = 0;
	for (const span of spans) {
		if (span.start > cursor) {
			parts.push(text.slice(cursor, span.start));
		}
		cursor = span.end;
	}
	if (cursor < text.length) {
		parts.push(text.slice(cursor));
	}
	return parts.join('');
}

/**
 * 将 DSN (wiring ...) 中 wire/via 的 (type protect) 改写为 (type fix)，
 * 让 FreeRouting 保留既有铜皮且不在输出 SES 中重复写回。
 */
export function rewriteProtectedWiringToFix(dsnText: string): string {
	const rootStart = dsnText.indexOf('(');
	if (rootStart === -1) return dsnText;
	const rootEnd = findScopeEnd(dsnText, rootStart, dsnText.length);
	if (rootEnd === -1) return dsnText;

	const rootChildren = findDirectChildScopes(dsnText, rootStart, rootEnd);
	const wiringScope = rootChildren.find((s) => s.name === 'wiring');
	if (!wiringScope) return dsnText;

	const replacements: Span[] = [];
	const wiringItems = findDirectChildScopes(dsnText, wiringScope.start, wiringScope.end);
	for (const item of wiringItems) {
		if (item.name !== 'wire' && item.name !== 'via') continue;
		const protectSpan = findProtectedTypeTokenSpan(dsnText, item.start, item.end);
		if (protectSpan) {
			replacements.push(protectSpan);
		}
	}

	if (replacements.length === 0) return dsnText;

	const parts: string[] = [];
	let cursor = 0;
	for (const span of replacements) {
		parts.push(dsnText.slice(cursor, span.start), 'fix');
		cursor = span.end;
	}
	parts.push(dsnText.slice(cursor));
	return parts.join('');
}

export interface SesFilterResult {
	ses: string;
	hasRoutes: boolean;
}

/**
 * 从 SES 的 (network_out ...) 中剔除携带 (type protect) 的 wire/via 及空 net，
 * 防止 EDA 导入时重复添加已锁定或已保留的铜皮。
 */
export function stripProtectedFromSes(sesText: string): SesFilterResult {
	const rootStart = sesText.indexOf('(');
	if (rootStart === -1) return { ses: sesText, hasRoutes: false };
	const rootEnd = findScopeEnd(sesText, rootStart, sesText.length);
	if (rootEnd === -1) return { ses: sesText, hasRoutes: false };

	const routesScope = findDirectChildScopes(sesText, rootStart, rootEnd).find((s) => s.name === 'routes');
	if (!routesScope) return { ses: sesText, hasRoutes: false };

	const networkOutScope = findDirectChildScopes(sesText, routesScope.start, routesScope.end).find((s) => s.name === 'network_out');
	if (!networkOutScope) return { ses: sesText, hasRoutes: false };

	const removals: Span[] = [];
	let hasRoutes = false;

	const nets = findDirectChildScopes(sesText, networkOutScope.start, networkOutScope.end);
	for (const net of nets) {
		if (net.name !== 'net') continue;
		const netItems = findDirectChildScopes(sesText, net.start, net.end);
		const itemRemovals: Span[] = [];
		let netRemainingCount = 0;

		for (const item of netItems) {
			if (item.name !== 'wire' && item.name !== 'via') continue;
			if (findProtectedTypeTokenSpan(sesText, item.start, item.end)) {
				itemRemovals.push({ start: item.start, end: item.end });
			} else {
				netRemainingCount++;
				hasRoutes = true;
			}
		}

		if (netRemainingCount === 0) {
			removals.push({ start: net.start, end: net.end });
		} else if (itemRemovals.length > 0) {
			removals.push(...itemRemovals);
		}
	}

	return {
		ses: removeSpans(sesText, removals),
		hasRoutes,
	};
}
