/**
 * SES 文件导入器
 * 将 FreeRouting 布线结果导入到 PCB
 */

import { base64ToFile, base64ToUtf8, utf8ToBase64 } from '../utils/base64';
import { stripProtectedFromSes } from '../utils/specctra';

export interface PreparedSesData {
	sesBase64: string;
	hasRoutes: boolean;
}

/**
 * SES 文件导入器类
 */
export class SESImporter {
	/**
	 * 导入 SES 文件到当前 PCB
	 * @param sesBase64 - Base64 编码的 SES 文件内容
	 * @param filename - SES 文件名
	 * @returns 导入是否成功
	 */
	static async import(sesBase64: string, filename: string): Promise<boolean> {
		try {
			console.log('[FreeRouting] 正在导入 SES 文件:', filename);

			// 将 Base64 转换为 File 对象
			const sesFile = base64ToFile(sesBase64, filename);

			// 调用 EDA API 导入 SES 文件
			// 注意：根据用户提供的 API，使用 importAutoRouteSesFile
			// 但实际 API 可能是 importAutoRouteJsonFile，需要根据实际情况调整
			const result = await (eda.pcb_Document as any).importAutoRouteSesFile(sesFile);

			if (result) {
				console.log('[FreeRouting] SES 文件导入成功');
				return true;
			} else {
				console.error('[FreeRouting] SES 文件导入失败: API 返回 false');
				return false;
			}
		} catch (error) {
			console.error('[FreeRouting] SES 文件导入错误:', error);
			throw error;
		}
	}

	/**
	 * 校验并过滤 SES 数据：剔除 (type protect) 已有走线与过孔，避免导入时重复添加
	 */
	public static prepareSesForImport(sesBase64: unknown): PreparedSesData | null {
		if (!SESImporter.isValidSesData(sesBase64)) {
			return null;
		}
		const decoded = base64ToUtf8(sesBase64);
		const { ses, hasRoutes } = stripProtectedFromSes(decoded);
		return {
			sesBase64: ses === decoded ? sesBase64 : utf8ToBase64(ses),
			hasRoutes,
		};
	}

	/**
	 * 验证 Base64 SES 数据是否有效
	 * @param sesBase64 - Base64 编码的 SES 文件内容
	 * @returns 数据是否有效
	 */
	static isValidSesData(sesBase64: unknown): sesBase64 is string {
		if (!sesBase64 || typeof sesBase64 !== 'string') {
			return false;
		}

		try {
			// 尝试解码 Base64
			const decoded = atob(sesBase64);
			// SES 文件应该以 (session 开头
			const ses = decoded.trim();
			if (!/^\(session\s/.test(ses)) return false;

			// Reject a truncated or concatenated session before it can replace any routes.
			// Parentheses in quoted identifiers are data, not expression delimiters.
			let depth = 0;
			let quoted = false;
			let escaped = false;
			for (let i = 0; i < ses.length; i++) {
				const ch = ses[i];
				if (quoted) {
					if (escaped) escaped = false;
					else if (ch === '\\') escaped = true;
					else if (ch === '"') quoted = false;
				} else if (ch === '"') {
					quoted = true;
				} else if (ch === '(') {
					depth++;
				} else if (ch === ')' && --depth === 0) {
					return i === ses.length - 1;
				}
			}
			return false;
		} catch {
			return false;
		}
	}
}
