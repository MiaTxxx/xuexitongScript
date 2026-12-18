import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const execFileAsync = promisify(execFile);

export const ODA_DOWNLOAD_URL = 'https://www.opendesign.com/guestfiles/oda_file_converter';

// ==================== CRC32 + 零依赖 ZIP 读写器 ====================

const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        tbl[i] = c >>> 0;
    }
    return tbl;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function sanitizeZipEntryName(rawName) {
    const cleaned = String(rawName || 'file.txt')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .split('/')
        .filter((seg) => seg && seg !== '.' && seg !== '..')
        .join('/');
    return cleaned || 'file.txt';
}

export function sanitizeAttachmentFilename(rawName, fallbackExt = '.txt') {
    const ext = extname(String(rawName || '')).toLowerCase().replace(/[^.a-z0-9]/g, '');
    const stemRaw = basename(String(rawName || ''), extname(String(rawName || '')))
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .replace(/\s+/g, '_')
        .replace(/^\.+/, '')
        .slice(0, 64);
    const stem = stemRaw || 'exam_answer';
    const finalExt = ext || (fallbackExt.startsWith('.') ? fallbackExt : `.${fallbackExt}`);
    return `${stem}${finalExt}`;
}

/**
 * 纯 Node.js 构建标准 ZIP 归档（支持 UTF-8 文件名与 Deflate 压缩）
 * @param {Array<{ name: string, data: Buffer | string }>} entries
 * @returns {Buffer}
 */
export function createZipBuffer(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    const now = new Date();
    const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

    for (const rawEntry of entries || []) {
        const name = sanitizeZipEntryName(rawEntry?.name);
        const nameBuf = Buffer.from(name, 'utf8');
        const rawData = Buffer.isBuffer(rawEntry?.data)
            ? rawEntry.data
            : Buffer.from(String(rawEntry?.data ?? ''), 'utf8');
        const compressed = deflateRawSync(rawData, { level: 6 });
        const useDeflate = compressed.length < rawData.length;
        const payload = useDeflate ? compressed : rawData;
        const method = useDeflate ? 8 : 0;
        const sum = crc32(rawData);
        const flags = 0x0800; // UTF-8 filename flag

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(flags, 6);
        localHeader.writeUInt16LE(method, 8);
        localHeader.writeUInt16LE(dosTime, 10);
        localHeader.writeUInt16LE(dosDate, 12);
        localHeader.writeUInt32LE(sum, 14);
        localHeader.writeUInt32LE(payload.length, 18);
        localHeader.writeUInt32LE(rawData.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, payload);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(flags, 8);
        centralHeader.writeUInt16LE(method, 10);
        centralHeader.writeUInt16LE(dosTime, 12);
        centralHeader.writeUInt16LE(dosDate, 14);
        centralHeader.writeUInt32LE(sum, 16);
        centralHeader.writeUInt32LE(payload.length, 20);
        centralHeader.writeUInt32LE(rawData.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + payload.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE((entries || []).length, 8);
    eocd.writeUInt16LE((entries || []).length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * 纯 Node.js 解析 ZIP（安全防炸弹：默认限制总解压大小 20MB / 最多 200 文件）
 * @param {Buffer} buf
 * @returns {Map<string, Buffer>}
 */
export function parseZipEntries(buf, { maxTotalBytes = 20 * 1024 * 1024, maxEntries = 200 } = {}) {
    const out = new Map();
    if (!Buffer.isBuffer(buf) || buf.length < 22) return out;

    // 从末尾定位 EOCD (0x06054b50)
    const minPos = Math.max(0, buf.length - 65557);
    let eocdPos = -1;
    for (let i = buf.length - 22; i >= minPos; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocdPos = i;
            break;
        }
    }
    if (eocdPos < 0) return out;

    const totalEntries = Math.min(maxEntries, buf.readUInt16LE(eocdPos + 10));
    const cdSize = buf.readUInt32LE(eocdPos + 12);
    const cdOffset = buf.readUInt32LE(eocdPos + 16);
    if (cdOffset + cdSize > buf.length) return out;

    let pos = cdOffset;
    let totalExtracted = 0;
    for (let i = 0; i < totalEntries && pos + 46 <= cdOffset + cdSize; i++) {
        if (buf.readUInt32LE(pos) !== 0x02014b50) break;
        const method = buf.readUInt16LE(pos + 10);
        const compSize = buf.readUInt32LE(pos + 20);
        const uncompSize = buf.readUInt32LE(pos + 24);
        const nameLen = buf.readUInt16LE(pos + 28);
        const extraLen = buf.readUInt16LE(pos + 30);
        const commentLen = buf.readUInt16LE(pos + 32);
        const localOffset = buf.readUInt32LE(pos + 42);
        const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
        pos += 46 + nameLen + extraLen + commentLen;

        if (!name || name.endsWith('/')) continue;
        if (uncompSize > maxTotalBytes || totalExtracted + uncompSize > maxTotalBytes) continue;
        if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue;

        const lNameLen = buf.readUInt16LE(localOffset + 26);
        const lExtraLen = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        if (dataStart + compSize > buf.length) continue;

        const slice = buf.subarray(dataStart, dataStart + compSize);
        try {
            let data;
            const remainingBudget = Math.max(1, maxTotalBytes - totalExtracted);
            if (method === 0) {
                if (slice.length > remainingBudget) continue;
                data = Buffer.from(slice);
            } else if (method === 8) {
                data = inflateRawSync(slice, { maxOutputLength: remainingBudget });
            } else continue;
            totalExtracted += data.length;
            if (totalExtracted <= maxTotalBytes) {
                out.set(sanitizeZipEntryName(name), data);
            }
        } catch {
            // ignore corrupted or zip-bomb entry
        }
    }
    return out;
}

// ==================== XML / HTML 转义工具 ====================

function xmlEscape(str) {
    return String(str ?? '')
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function xmlUnescape(str) {
    return String(str ?? '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

function htmlEscape(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// ==================== 题干素材文件解析器 ====================

const TEXT_MATERIAL_EXTS = new Set([
    '.txt', '.csv', '.tsv', '.md', '.json', '.xml', '.yaml', '.yml',
    '.py', '.c', '.cpp', '.cc', '.h', '.hpp', '.java', '.js', '.mjs', '.ts',
    '.html', '.htm', '.css', '.sql', '.sh', '.bat', '.ps1', '.r', '.m',
]);

export function inspectMaterialFile(buffer, filename = 'material') {
    const ext = extname(String(filename || '')).toLowerCase();
    const size = Buffer.isBuffer(buffer) ? buffer.length : 0;
    if (!Buffer.isBuffer(buffer) || size === 0) {
        return { filename, ext, size: 0, supported: false, binary: true, summary: '素材文件为空' };
    }

    if (TEXT_MATERIAL_EXTS.has(ext)) {
        const text = buffer.toString('utf8').replace(/\0/g, '').slice(0, 12000);
        return {
            filename,
            ext,
            size,
            supported: true,
            binary: false,
            text,
            summary: `文本/代码素材（${size} 字节）`,
        };
    }

    if (ext === '.docx') {
        const entries = parseZipEntries(buffer);
        const docXml = entries.get('word/document.xml')?.toString('utf8') || '';
        if (!docXml) {
            return { filename, ext, size, supported: false, binary: true, summary: '无法解析 .docx 正文结构' };
        }
        const paragraphs = [];
        for (const m of docXml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
            const texts = Array.from(m[1].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)).map((t) => xmlUnescape(t[1]));
            const line = texts.join('').trim();
            if (line) paragraphs.push(line);
        }
        const text = paragraphs.join('\n').slice(0, 12000);
        return {
            filename,
            ext,
            size,
            supported: true,
            binary: false,
            text,
            summary: `Word 模板（提取 ${paragraphs.length} 段文本）`,
        };
    }

    if (ext === '.xlsx') {
        const entries = parseZipEntries(buffer);
        const ssXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
        const sharedStrings = [];
        for (const si of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
            const parts = Array.from(si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)).map((t) => xmlUnescape(t[1]));
            sharedStrings.push(parts.join(''));
        }

        const wbXml = entries.get('xl/workbook.xml')?.toString('utf8') || '';
        const sheetNames = Array.from(wbXml.matchAll(/<sheet\b[^>]*name="([^"]+)"/g)).map((m) => xmlUnescape(m[1]));

        const sheetFiles = Array.from(entries.keys())
            .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

        if (!sheetFiles.length) {
            return { filename, ext, size, supported: false, binary: true, summary: '无法解析 .xlsx 工作表' };
        }

        const outLines = [];
        for (let sIdx = 0; sIdx < sheetFiles.length; sIdx++) {
            const sName = sheetNames[sIdx] || `Sheet${sIdx + 1}`;
            const xml = entries.get(sheetFiles[sIdx])?.toString('utf8') || '';
            outLines.push(`=== 工作表: ${sName} ===`);
            let rowCount = 0;
            for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
                if (rowCount >= 80) {
                    outLines.push('...(后续行省略)');
                    break;
                }
                const cells = [];
                for (const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
                    const attrs = cm[1];
                    const body = cm[2];
                    const ref = attrs.match(/\br="([^"]+)"/)?.[1] || '';
                    const type = attrs.match(/\bt="([^"]+)"/)?.[1] || '';
                    const formula = body.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)?.[1] || '';
                    const rawVal = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] || '';
                    const inlineText = Array.from(body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)).map((t) => xmlUnescape(t[1])).join('');
                    let display = '';
                    if (type === 's') {
                        display = sharedStrings[Number(rawVal)] ?? rawVal;
                    } else if (type === 'inlineStr') {
                        display = inlineText;
                    } else {
                        display = xmlUnescape(rawVal);
                    }
                    if (formula) {
                        cells.push(`${ref}:=${xmlUnescape(formula)}${display ? ` (${display})` : ''}`);
                    } else if (display !== '') {
                        cells.push(`${ref}:${display}`);
                    }
                }
                if (cells.length) {
                    outLines.push(cells.join(' | '));
                    rowCount++;
                }
            }
        }
        return {
            filename,
            ext,
            size,
            supported: true,
            binary: false,
            text: outLines.join('\n').slice(0, 12000),
            summary: `Excel 模板（${sheetFiles.length} 个工作表）`,
        };
    }

    if (ext === '.zip') {
        const entries = parseZipEntries(buffer);
        const fileList = Array.from(entries.keys());
        const snippets = [`ZIP 文件列表（共 ${fileList.length} 项）：${fileList.slice(0, 30).join(', ')}`];
        let budget = 10000;
        for (const name of fileList.slice(0, 15)) {
            const subExt = extname(name).toLowerCase();
            if (!TEXT_MATERIAL_EXTS.has(subExt) || budget <= 0) continue;
            const text = entries.get(name)?.toString('utf8').replace(/\0/g, '').slice(0, Math.min(2500, budget)) || '';
            if (text.trim()) {
                snippets.push(`\n--- ${name} ---\n${text}`);
                budget -= text.length;
            }
        }
        return {
            filename,
            ext,
            size,
            supported: fileList.length > 0,
            binary: false,
            text: snippets.join('\n').slice(0, 12000),
            summary: `ZIP 压缩包素材（共 ${fileList.length} 个文件）`,
        };
    }

    if (ext === '.dxf') {
        const text = buffer.toString('utf8').slice(0, 12000);
        return {
            filename,
            ext,
            size,
            supported: true,
            binary: false,
            text,
            summary: `DXF 矢量图纸素材（${size} 字节）`,
        };
    }

    return {
        filename,
        ext,
        size,
        supported: false,
        binary: true,
        text: '',
        summary: `复杂二进制素材（${ext || '未知格式'}，${Math.max(1, Math.round(size / 1024))} KB），不支持自动修改，建议人工处理`,
    };
}

// ==================== CAD DXF 生成器 + SVG 预览 + ODA DWG 转换 ====================

const ACI_TO_HEX = {
    1: '#dc2626', // red
    2: '#ca8a04', // yellow/amber (high contrast on white)
    3: '#16a34a', // green
    4: '#0891b2', // cyan
    5: '#2563eb', // blue
    6: '#9333ea', // magenta
    7: '#0f172a', // white/black -> ink dark on white blueprint
    8: '#64748b', // gray
    9: '#94a3b8', // light gray
};

function aciColor(c) {
    const n = Number(c);
    if (Number.isInteger(n) && n >= 1 && n <= 255) return n;
    return 7;
}

function layerColorHex(layerName, entityColor, layerColorMap) {
    if (entityColor && ACI_TO_HEX[entityColor]) return ACI_TO_HEX[entityColor];
    const lc = layerColorMap.get(layerName);
    if (lc && ACI_TO_HEX[lc]) return ACI_TO_HEX[lc];
    if (/dim|标注/i.test(layerName)) return '#2563eb';
    if (/center|中心|轴/i.test(layerName)) return '#dc2626';
    if (/hidden|虚线/i.test(layerName)) return '#64748b';
    if (/text|文字/i.test(layerName)) return '#0f766e';
    return '#0f172a';
}

function sanitizeDxfLayerName(raw, fallback = '0') {
    const cleaned = String(raw || '')
        .trim()
        .replace(/[<>\\\/":;?*|=\s,]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 31);
    return cleaned || fallback;
}

function normalizeDxfLinetype(raw) {
    const up = String(raw || '').trim().toUpperCase();
    if (up === 'CENTER' || up === 'CENTER2' || up === 'CENTERX2' || /CENTER|AXIS/.test(up)) return 'CENTER';
    if (up === 'DASHED' || up === 'HIDDEN' || up === 'HIDDEN2' || up === 'DOT' || up === 'PHANTOM' || up === 'DASHDOT' || /DASH|HIDE|DOT/.test(up)) return 'DASHED';
    return 'CONTINUOUS';
}

function normalizeCadEntities(spec) {
    const rawEntities = Array.isArray(spec?.entities) ? spec.entities : [];
    const normalized = [];
    const layers = new Map([
        ['0', { name: '0', color: 7, linetype: 'CONTINUOUS' }],
        ['OUTLINE', { name: 'OUTLINE', color: 7, linetype: 'CONTINUOUS' }],
        ['CENTER', { name: 'CENTER', color: 1, linetype: 'CENTER' }],
        ['HIDDEN', { name: 'HIDDEN', color: 8, linetype: 'DASHED' }],
        ['DIMENSION', { name: 'DIMENSION', color: 5, linetype: 'CONTINUOUS' }],
        ['TEXT', { name: 'TEXT', color: 4, linetype: 'CONTINUOUS' }],
    ]);

    if (Array.isArray(spec?.layers)) {
        for (const l of spec.layers) {
            const name = sanitizeDxfLayerName(l?.name, '');
            if (!name) continue;
            layers.set(name, {
                name,
                color: aciColor(l?.color ?? 7),
                linetype: normalizeDxfLinetype(l?.linetype),
            });
        }
    }

    const num = (v, fb = 0) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : fb;
    };

    for (const ent of rawEntities) {
        if (!ent || typeof ent !== 'object') continue;
        const type = String(ent.type || '').trim().toLowerCase();
        const layer = sanitizeDxfLayerName(ent.layer || (type === 'dimension' ? 'DIMENSION' : type === 'text' ? 'TEXT' : 'OUTLINE'), '0');
        if (!layers.has(layer)) {
            layers.set(layer, { name: layer, color: aciColor(ent.color ?? 7), linetype: 'CONTINUOUS' });
        }
        const color = ent.color !== undefined ? aciColor(ent.color) : undefined;

        if (type === 'line') {
            normalized.push({
                type: 'line',
                x1: num(ent.x1), y1: num(ent.y1),
                x2: num(ent.x2), y2: num(ent.y2),
                layer, color,
            });
        } else if (type === 'circle') {
            const r = Math.abs(num(ent.r ?? ent.radius));
            if (r > 0) {
                normalized.push({
                    type: 'circle',
                    cx: num(ent.cx ?? ent.x), cy: num(ent.cy ?? ent.y),
                    r, layer, color,
                });
            }
        } else if (type === 'arc') {
            const r = Math.abs(num(ent.r ?? ent.radius));
            if (r > 0) {
                normalized.push({
                    type: 'arc',
                    cx: num(ent.cx ?? ent.x), cy: num(ent.cy ?? ent.y),
                    r,
                    startAngle: num(ent.startAngle ?? ent.start ?? 0),
                    endAngle: num(ent.endAngle ?? ent.end ?? 180),
                    layer, color,
                });
            }
        } else if (type === 'rect' || type === 'rectangle') {
            const x = num(ent.x ?? ent.x1);
            const y = num(ent.y ?? ent.y1);
            const w = num(ent.width ?? ent.w ?? (ent.x2 !== undefined ? num(ent.x2) - x : 0));
            const h = num(ent.height ?? ent.h ?? (ent.y2 !== undefined ? num(ent.y2) - y : 0));
            if (Math.abs(w) > 0 && Math.abs(h) > 0) {
                normalized.push({
                    type: 'polyline',
                    points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
                    closed: true,
                    layer, color,
                });
            }
        } else if (type === 'polyline' || type === 'polygon') {
            const pts = Array.isArray(ent.points)
                ? ent.points
                    .map((p) => (Array.isArray(p) ? [num(p[0]), num(p[1])] : [num(p?.x), num(p?.y)]))
                    .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
                : [];
            if (pts.length >= 2) {
                normalized.push({
                    type: 'polyline',
                    points: pts,
                    closed: type === 'polygon' ? true : Boolean(ent.closed),
                    layer, color,
                });
            }
        } else if (type === 'ellipse') {
            const cx = num(ent.cx ?? ent.x);
            const cy = num(ent.cy ?? ent.y);
            const rx = Math.abs(num(ent.rx ?? ent.majorRadius ?? 10));
            const ry = Math.abs(num(ent.ry ?? ent.minorRadius ?? 5));
            const rot = (num(ent.rotation ?? 0) * Math.PI) / 180;
            if (rx > 0 && ry > 0) {
                const pts = [];
                const segs = 36;
                for (let i = 0; i < segs; i++) {
                    const a = (i / segs) * Math.PI * 2;
                    const px = rx * Math.cos(a);
                    const py = ry * Math.sin(a);
                    pts.push([
                        cx + px * Math.cos(rot) - py * Math.sin(rot),
                        cy + px * Math.sin(rot) + py * Math.cos(rot),
                    ]);
                }
                normalized.push({ type: 'polyline', points: pts, closed: true, layer, color });
            }
        } else if (type === 'text' || type === 'mtext') {
            const txt = String(ent.text ?? ent.value ?? '').trim();
            if (txt) {
                normalized.push({
                    type: 'text',
                    x: num(ent.x), y: num(ent.y),
                    text: txt,
                    height: Math.max(1, num(ent.height ?? 3.5)),
                    rotation: num(ent.rotation ?? 0),
                    layer, color,
                });
            }
        } else if (type === 'dimension' || type === 'dim') {
            const x1 = num(ent.x1);
            const y1 = num(ent.y1);
            const x2 = num(ent.x2);
            const y2 = num(ent.y2);
            const orientation = String(ent.orientation || 'aligned').toLowerCase();
            const offset = num(ent.offset ?? 10);
            const dist = orientation === 'horizontal'
                ? Math.abs(x2 - x1)
                : orientation === 'vertical'
                    ? Math.abs(y2 - y1)
                    : Math.hypot(x2 - x1, y2 - y1);
            const label = String(ent.text || '').trim() || (Math.round(dist * 100) / 100).toString();
            normalized.push({
                type: 'dimension',
                x1, y1, x2, y2,
                orientation,
                offset,
                text: label,
                height: Math.max(1.5, num(ent.height ?? 3.5)),
                layer, color: color ?? 5,
            });
        }
    }

    return { layers, entities: normalized };
}

function expandDimensionPrimitives(dim) {
    const { x1, y1, x2, y2, orientation, offset, text, height, layer, color } = dim;
    let dx1 = x1;
    let dy1 = y1;
    let dx2 = x2;
    let dy2 = y2;
    let tx = (x1 + x2) / 2;
    let ty = (y1 + y2) / 2;
    let rot = 0;

    if (orientation === 'horizontal') {
        const yDim = (offset >= 0 ? Math.max(y1, y2) : Math.min(y1, y2)) + offset;
        dy1 = yDim;
        dy2 = yDim;
        tx = (dx1 + dx2) / 2;
        ty = yDim + (offset >= 0 ? height * 0.45 : -height * 1.15);
    } else if (orientation === 'vertical') {
        const xDim = (offset >= 0 ? Math.max(x1, x2) : Math.min(x1, x2)) + offset;
        dx1 = xDim;
        dx2 = xDim;
        tx = xDim + (offset >= 0 ? height * 0.45 : -height * 1.2);
        ty = (dy1 + dy2) / 2;
        rot = 90;
    } else {
        const len = Math.hypot(x2 - x1, y2 - y1) || 1;
        const nx = -(y2 - y1) / len;
        const ny = (x2 - x1) / len;
        dx1 = x1 + nx * offset;
        dy1 = y1 + ny * offset;
        dx2 = x2 + nx * offset;
        dy2 = y2 + ny * offset;
        tx = (dx1 + dx2) / 2 + nx * (height * 0.5);
        ty = (dy1 + dy2) / 2 + ny * (height * 0.5);
        rot = (Math.atan2(dy2 - dy1, dx2 - dx1) * 180) / Math.PI;
        if (rot > 90 || rot < -90) rot += 180;
    }

    const lines = [
        { type: 'line', x1, y1, x2: dx1, y2: dy1, layer, color },
        { type: 'line', x1: x2, y1: y2, x2: dx2, y2: dy2, layer, color },
        { type: 'line', x1: dx1, y1: dy1, x2: dx2, y2: dy2, layer, color },
    ];
    // 末端 45° 斜线箭头（建筑/工程通用，直观醒目）
    const tick = Math.max(1.2, height * 0.45);
    lines.push({ type: 'line', x1: dx1 - tick * 0.5, y1: dy1 - tick * 0.5, x2: dx1 + tick * 0.5, y2: dy1 + tick * 0.5, layer, color });
    lines.push({ type: 'line', x1: dx2 - tick * 0.5, y1: dy2 - tick * 0.5, x2: dx2 + tick * 0.5, y2: dy2 + tick * 0.5, layer, color });
    const textEnt = { type: 'text', x: tx, y: ty, text, height, rotation: rot, layer, color };
    return { lines, textEnt };
}

function fmtNum(n) {
    return (Math.round(Number(n || 0) * 10000) / 10000).toString();
}

/**
 * 纯 JS 生成标准 AutoCAD R12 ASCII DXF（兼容性最强，AutoCAD / ODA / QCAD / LibreCAD 全支持）
 */
export function generateDxfFromSpec(spec) {
    const { layers, entities } = normalizeCadEntities(spec);
    const out = [];
    const push = (code, val) => {
        out.push(String(code), String(val));
    };

    // HEADER（严格遵循 AutoCAD R12 AC1009 规范：$MEASUREMENT=1 表示公制毫米，不使用 AC1015 才引入的 $INSUNITS）
    push(0, 'SECTION');
    push(2, 'HEADER');
    push(9, '$ACADVER');
    push(1, 'AC1009');
    push(9, '$MEASUREMENT');
    push(70, 1);
    push(0, 'ENDSEC');

    // TABLES (LTYPE + LAYER)
    push(0, 'SECTION');
    push(2, 'TABLES');

    push(0, 'TABLE');
    push(2, 'LTYPE');
    push(70, 3);
    for (const lt of [
        { name: 'CONTINUOUS', desc: 'Solid line', elems: [] },
        { name: 'DASHED', desc: 'Dashed __ __ __', elems: [5.0, -2.5] },
        { name: 'CENTER', desc: 'Center ____ _ ____', elems: [10.0, -2.5, 2.0, -2.5] },
    ]) {
        push(0, 'LTYPE');
        push(2, lt.name);
        push(70, 0);
        push(3, lt.desc);
        push(72, 65);
        push(73, lt.elems.length);
        push(40, fmtNum(lt.elems.reduce((s, v) => s + Math.abs(v), 0)));
        for (const el of lt.elems) push(49, fmtNum(el));
    }
    push(0, 'ENDTAB');

    push(0, 'TABLE');
    push(2, 'LAYER');
    push(70, layers.size);
    for (const l of layers.values()) {
        push(0, 'LAYER');
        push(2, l.name);
        push(70, 0);
        push(62, l.color);
        push(6, l.linetype || 'CONTINUOUS');
    }
    push(0, 'ENDTAB');
    push(0, 'ENDSEC');

    // ENTITIES
    push(0, 'SECTION');
    push(2, 'ENTITIES');

    const emitLine = (e) => {
        push(0, 'LINE');
        push(8, e.layer);
        if (e.color) push(62, e.color);
        push(10, fmtNum(e.x1));
        push(20, fmtNum(e.y1));
        push(30, '0');
        push(11, fmtNum(e.x2));
        push(21, fmtNum(e.y2));
        push(31, '0');
    };

    const emitText = (e) => {
        push(0, 'TEXT');
        push(8, e.layer);
        if (e.color) push(62, e.color);
        push(10, fmtNum(e.x));
        push(20, fmtNum(e.y));
        push(30, '0');
        push(40, fmtNum(e.height || 3.5));
        push(1, String(e.text || '').replace(/[\r\n]+/g, ' '));
        if (e.rotation) push(50, fmtNum(e.rotation));
    };

    for (const e of entities) {
        if (e.type === 'line') {
            emitLine(e);
        } else if (e.type === 'circle') {
            push(0, 'CIRCLE');
            push(8, e.layer);
            if (e.color) push(62, e.color);
            push(10, fmtNum(e.cx));
            push(20, fmtNum(e.cy));
            push(30, '0');
            push(40, fmtNum(e.r));
        } else if (e.type === 'arc') {
            push(0, 'ARC');
            push(8, e.layer);
            if (e.color) push(62, e.color);
            push(10, fmtNum(e.cx));
            push(20, fmtNum(e.cy));
            push(30, '0');
            push(40, fmtNum(e.r));
            push(50, fmtNum(e.startAngle));
            push(51, fmtNum(e.endAngle));
        } else if (e.type === 'polyline') {
            push(0, 'POLYLINE');
            push(8, e.layer);
            if (e.color) push(62, e.color);
            push(66, 1);
            push(70, e.closed ? 1 : 0);
            for (const pt of e.points) {
                push(0, 'VERTEX');
                push(8, e.layer);
                push(10, fmtNum(pt[0]));
                push(20, fmtNum(pt[1]));
                push(30, '0');
            }
            push(0, 'SEQEND');
            push(8, e.layer);
        } else if (e.type === 'text') {
            emitText(e);
        } else if (e.type === 'dimension') {
            const { lines, textEnt } = expandDimensionPrimitives(e);
            for (const ln of lines) emitLine(ln);
            emitText(textEnt);
        }
    }

    push(0, 'ENDSEC');
    push(0, 'EOF');
    return `${out.join('\r\n')}\r\n`;
}

/**
 * 将 CAD Spec 渲染为高对比度工程图纸 SVG（Y 轴自动翻转，适合人眼核对与视觉模型自检）
 */
export function renderDxfSpecToSvg(spec, { width = 960, height = 640 } = {}) {
    const { layers, entities } = normalizeCadEntities(spec);
    const layerColors = new Map();
    for (const [k, v] of layers.entries()) layerColors.set(k, v.color);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const expand = (x, y) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    };

    const drawList = [];
    for (const e of entities) {
        if (e.type === 'dimension') {
            const { lines, textEnt } = expandDimensionPrimitives(e);
            for (const ln of lines) {
                expand(ln.x1, ln.y1);
                expand(ln.x2, ln.y2);
                drawList.push(ln);
            }
            expand(textEnt.x, textEnt.y);
            drawList.push(textEnt);
        } else {
            if (e.type === 'line') {
                expand(e.x1, e.y1);
                expand(e.x2, e.y2);
            } else if (e.type === 'circle' || e.type === 'arc') {
                expand(e.cx - e.r, e.cy - e.r);
                expand(e.cx + e.r, e.cy + e.r);
            } else if (e.type === 'polyline') {
                for (const pt of e.points) expand(pt[0], pt[1]);
            } else if (e.type === 'text') {
                expand(e.x, e.y);
                expand(e.x + (e.text.length * (e.height || 3.5) * 0.6), e.y + (e.height || 3.5));
            }
            drawList.push(e);
        }
    }

    if (!Number.isFinite(minX)) {
        minX = 0; minY = 0; maxX = 100; maxY = 100;
    }
    const spanX = Math.max(10, maxX - minX);
    const spanY = Math.max(10, maxY - minY);
    const padX = spanX * 0.14;
    const padY = spanY * 0.14;
    const bx1 = minX - padX;
    const bx2 = maxX + padX;
    const by1 = minY - padY;
    const by2 = maxY + padY;

    const plotW = width - 48;
    const plotH = height - 76;
    const scale = Math.min(plotW / (bx2 - bx1), plotH / (by2 - by1));
    const offsetX = 24 + (plotW - (bx2 - bx1) * scale) / 2;
    const offsetY = 44 + (plotH - (by2 - by1) * scale) / 2;

    const sx = (x) => (offsetX + (x - bx1) * scale).toFixed(2);
    const sy = (y) => (offsetY + (by2 - y) * scale).toFixed(2);

    const svgParts = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
        `<rect x="0" y="0" width="${width}" height="${height}" fill="#f8fafc"/>`,
        `<rect x="12" y="12" width="${width - 24}" height="${height - 24}" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>`,
        `<text x="26" y="32" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="13" font-weight="600" fill="#0f172a">${htmlEscape(spec?.title || 'CAD 矢量图纸预览')}  (${entities.length} 个图元 · 单位: mm)</text>`,
    ];

    // 轻量参考网格
    const gridSteps = 8;
    for (let i = 0; i <= gridSteps; i++) {
        const gx = 24 + (plotW * i) / gridSteps;
        const gy = 44 + (plotH * i) / gridSteps;
        svgParts.push(`<line x1="${gx.toFixed(1)}" y1="44" x2="${gx.toFixed(1)}" y2="${height - 32}" stroke="#f1f5f9" stroke-width="1"/>`);
        svgParts.push(`<line x1="24" y1="${gy.toFixed(1)}" x2="${width - 24}" y2="${gy.toFixed(1)}" stroke="#f1f5f9" stroke-width="1"/>`);
    }

    for (const e of drawList) {
        const stroke = layerColorHex(e.layer, e.color, layerColors);
        const lt = layers.get(e.layer)?.linetype || 'CONTINUOUS';
        const dash = lt === 'DASHED' ? ' stroke-dasharray="6,4"' : lt === 'CENTER' ? ' stroke-dasharray="10,4,2,4"' : '';
        const sw = /dim|center|hidden/i.test(e.layer) ? '1.3' : '2.1';

        if (e.type === 'line') {
            svgParts.push(`<line x1="${sx(e.x1)}" y1="${sy(e.y1)}" x2="${sx(e.x2)}" y2="${sy(e.y2)}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"${dash}/>`);
        } else if (e.type === 'circle') {
            svgParts.push(`<circle cx="${sx(e.cx)}" cy="${sy(e.cy)}" r="${(e.r * scale).toFixed(2)}" fill="none" stroke="${stroke}" stroke-width="${sw}"${dash}/>`);
        } else if (e.type === 'arc') {
            const a1 = (e.startAngle * Math.PI) / 180;
            const a2 = (e.endAngle * Math.PI) / 180;
            const x1 = e.cx + e.r * Math.cos(a1);
            const y1 = e.cy + e.r * Math.sin(a1);
            const x2 = e.cx + e.r * Math.cos(a2);
            const y2 = e.cy + e.r * Math.sin(a2);
            let sweepDeg = (e.endAngle - e.startAngle) % 360;
            if (sweepDeg <= 0) sweepDeg += 360;
            const largeArc = sweepDeg > 180 ? 1 : 0;
            const rPx = (e.r * scale).toFixed(2);
            // CAD 逆时针在 Y-down SVG 中对应 sweep-flag=0
            svgParts.push(`<path d="M ${sx(x1)} ${sy(y1)} A ${rPx} ${rPx} 0 ${largeArc} 0 ${sx(x2)} ${sy(y2)}" fill="none" stroke="${stroke}" stroke-width="${sw}"${dash}/>`);
        } else if (e.type === 'polyline') {
            const pts = e.points.map((p) => `${sx(p[0])},${sy(p[1])}`).join(' ');
            const tag = e.closed ? 'polygon' : 'polyline';
            svgParts.push(`<${tag} points="${pts}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"${dash}/>`);
        } else if (e.type === 'text') {
            const fontSize = Math.max(10, Math.min(20, (e.height || 3.5) * scale));
            const tx = sx(e.x);
            const ty = sy(e.y);
            const tf = e.rotation ? ` transform="rotate(${(-e.rotation).toFixed(1)} ${tx} ${ty})"` : '';
            svgParts.push(`<text x="${tx}" y="${ty}" font-family="Microsoft YaHei, Consolas, sans-serif" font-size="${fontSize.toFixed(1)}" fill="${stroke}"${tf}>${htmlEscape(e.text)}</text>`);
        }
    }

    svgParts.push(`<text x="26" y="${height - 18}" font-family="Consolas, monospace" font-size="11" fill="#64748b">范围 X:[${fmtNum(minX)}, ${fmtNum(maxX)}]  Y:[${fmtNum(minY)}, ${fmtNum(maxY)}]</text>`);
    svgParts.push('</svg>');
    return svgParts.join('\n');
}

export function detectOdaConverterPath(customPath = '') {
    const manual = String(customPath || '').trim();
    if (manual && existsSync(manual)) {
        try {
            if (statSync(manual).isFile()) {
                if (/odafileconverter/i.test(basename(manual))) return manual;
            } else {
                const exeInDir = join(manual, process.platform === 'win32' ? 'ODAFileConverter.exe' : 'ODAFileConverter');
                if (existsSync(exeInDir)) return exeInDir;
            }
        } catch { /* ignore */ }
    }

    const candidates = [];
    if (process.platform === 'win32') {
        const roots = [
            process.env.ProgramFiles,
            process.env['ProgramFiles(x86)'],
            process.env.LOCALAPPDATA,
            'C:\\Program Files',
            'C:\\Program Files (x86)',
            'D:\\Program Files',
        ].filter(Boolean);
        for (const root of roots) {
            const odaParent = join(root, 'ODA');
            if (existsSync(odaParent)) {
                try {
                    const dirs = readdirSync(odaParent).filter((d) => /ODAFileConverter/i.test(d)).sort().reverse();
                    for (const d of dirs) {
                        candidates.push(join(odaParent, d, 'ODAFileConverter.exe'));
                    }
                } catch { /* ignore */ }
            }
            candidates.push(join(root, 'ODAFileConverter', 'ODAFileConverter.exe'));
        }
    } else if (process.platform === 'darwin') {
        candidates.push('/Applications/ODAFileConverter.app/Contents/MacOS/ODAFileConverter');
    } else {
        candidates.push('/usr/bin/ODAFileConverter', '/usr/local/bin/ODAFileConverter');
    }

    for (const p of candidates) {
        if (existsSync(p)) return p;
    }
    return '';
}

export async function convertDxfToDwg(dxfPath, outDir, customOdaPath = '') {
    const odaBin = detectOdaConverterPath(customOdaPath);
    if (!odaBin) {
        return {
            ok: false,
            odaFound: false,
            dwgPath: '',
            error: '未检测到本机 ODA File Converter（可前往设置页查看免费安装引导，或先下载预览 .dxf 图纸）',
        };
    }

    const absDxf = resolve(dxfPath);
    const inDir = resolve(outDir, '_oda_in');
    const convOut = resolve(outDir, '_oda_out');
    mkdirSync(inDir, { recursive: true });
    mkdirSync(convOut, { recursive: true });

    const base = basename(absDxf);
    const stagedDxf = join(inDir, base);
    writeFileSync(stagedDxf, readFileSync(absDxf));

    const stem = base.replace(/\.dxf$/i, '');
    const expectedDwg = join(convOut, `${stem}.dwg`);
    const finalDwg = join(outDir, `${stem}.dwg`);

    try {
        await execFileAsync(odaBin, [inDir, convOut, 'ACAD2018', 'DWG', '0', '1', '*.dxf'], {
            timeout: 30000,
            windowsHide: true,
        });
        if (existsSync(expectedDwg) && statSync(expectedDwg).size > 64) {
            writeFileSync(finalDwg, readFileSync(expectedDwg));
            return { ok: true, odaFound: true, odaPath: odaBin, dwgPath: finalDwg, error: '' };
        }
        return { ok: false, odaFound: true, odaPath: odaBin, dwgPath: '', error: 'ODA File Converter 运行完成但未产出有效的 .dwg 文件' };
    } catch (err) {
        return { ok: false, odaFound: true, odaPath: odaBin, dwgPath: '', error: `ODA 转换失败：${err?.message || err}` };
    }
}

// ==================== Word (.docx) 生成器 ====================

export function generateDocxBuffer(spec) {
    const title = String(spec?.title || '考试作答文档').trim();
    const sections = Array.isArray(spec?.sections) ? spec.sections : [];
    const bodyXml = [];

    const makePara = (text, opts = {}) => {
        const pProps = [];
        if (opts.align) pProps.push(`<w:jc w:val="${opts.align}"/>`);
        if (opts.spaceAfter !== undefined || opts.spaceBefore !== undefined) {
            pProps.push(`<w:spacing${opts.spaceBefore !== undefined ? ` w:before="${opts.spaceBefore}"` : ''}${opts.spaceAfter !== undefined ? ` w:after="${opts.spaceAfter}"` : ''} w:line="320" w:lineRule="auto"/>`);
        }
        const rProps = ['<w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="Microsoft YaHei"/>'];
        if (opts.bold) rProps.push('<w:b/>');
        if (opts.size) rProps.push(`<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>`);
        if (opts.color) rProps.push(`<w:color w:val="${opts.color}"/>`);
        const lines = String(text ?? '').split(/\r?\n/);
        const runs = lines.map((ln, i) => `${i > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${xmlEscape(ln)}</w:t>`).join('');
        return `<w:p>${pProps.length ? `<w:pPr>${pProps.join('')}</w:pPr>` : ''}<w:r><w:rPr>${rProps.join('')}</w:rPr>${runs}</w:r></w:p>`;
    };

    if (title) {
        bodyXml.push(makePara(title, { bold: true, size: 32, align: 'center', spaceAfter: 200 }));
    }

    if (sections.length === 0 && spec?.content) {
        for (const para of String(spec.content).split(/\n{2,}/)) {
            if (para.trim()) bodyXml.push(makePara(para.trim(), { size: 22, spaceAfter: 120 }));
        }
    }

    for (const sec of sections) {
        if (!sec || typeof sec !== 'object') continue;
        if (sec.heading) {
            const level = Number(sec.level) === 2 ? 24 : 28;
            bodyXml.push(makePara(sec.heading, { bold: true, size: level, spaceBefore: 180, spaceAfter: 100, color: '0F172A' }));
        }
        if (sec.text) {
            for (const p of String(sec.text).split(/\n{2,}/)) {
                if (p.trim()) bodyXml.push(makePara(p.trim(), { size: 22, spaceAfter: 100 }));
            }
        }
        if (Array.isArray(sec.paragraphs)) {
            for (const p of sec.paragraphs) {
                if (String(p || '').trim()) bodyXml.push(makePara(String(p).trim(), { size: 22, spaceAfter: 100 }));
            }
        }
        if (Array.isArray(sec.bullets)) {
            for (const b of sec.bullets) {
                if (String(b || '').trim()) bodyXml.push(makePara(`• ${String(b).trim()}`, { size: 21, spaceAfter: 80 }));
            }
        }
        if (sec.code) {
            bodyXml.push(makePara(String(sec.code), { size: 19, spaceBefore: 80, spaceAfter: 120, color: '1E293B' }));
        }
        if (sec.table && (Array.isArray(sec.table.headers) || Array.isArray(sec.table.rows))) {
            const allRows = [];
            if (Array.isArray(sec.table.headers) && sec.table.headers.length) {
                allRows.push({ isHeader: true, cells: sec.table.headers });
            }
            for (const r of (Array.isArray(sec.table.rows) ? sec.table.rows : [])) {
                if (Array.isArray(r) && r.length > 0) allRows.push({ isHeader: false, cells: r });
            }
            if (allRows.length) {
                const trXml = allRows.map((row) => {
                    const tcXml = row.cells.map((cell) =>
                        `<w:tc><w:tcPr>${row.isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="E2E8F0"/>' : ''}</w:tcPr>${makePara(String(cell ?? ''), { bold: row.isHeader, size: 20, spaceAfter: 40 })}</w:tc>`,
                    ).join('');
                    return `<w:tr>${tcXml}</w:tr>`;
                }).join('');
                bodyXml.push(
                    `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>` +
                    `<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
                    `<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
                    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
                    `<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
                    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
                    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
                    `</w:tblBorders></w:tblPr>${trXml}</w:tbl>`,
                );
            }
        }
    }

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyXml.join('\n    ')}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;

    return createZipBuffer([
        { name: '[Content_Types].xml', data: contentTypes },
        { name: '_rels/.rels', data: rels },
        { name: 'word/document.xml', data: documentXml },
        { name: 'word/_rels/document.xml.rels', data: docRels },
    ]);
}

// ==================== Excel (.xlsx) 生成器（支持多工作表与公式） ====================

function colIndexToLetters(idx) {
    let n = idx + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

export function generateXlsxBuffer(spec) {
    const rawSheets = Array.isArray(spec?.sheets) && spec.sheets.length
        ? spec.sheets
        : [{ name: spec?.sheetName || 'Sheet1', rows: Array.isArray(spec?.rows) ? spec.rows : [] }];

    const seenSheetNames = new Set();
    const sheets = rawSheets.slice(0, 12).map((sh, i) => {
        let baseName = String(sh?.name || `Sheet${i + 1}`)
            .replace(/[\\/?*\[\]:]/g, '_')
            .replace(/^'+|'+$/g, '')
            .trim()
            .slice(0, 28) || `Sheet${i + 1}`;
        let finalName = baseName;
        let suffix = 2;
        while (seenSheetNames.has(finalName.toLowerCase())) {
            finalName = `${baseName.slice(0, 25)}_${suffix++}`;
        }
        seenSheetNames.add(finalName.toLowerCase());
        return {
            name: finalName,
            rows: Array.isArray(sh?.rows) ? sh.rows : [],
        };
    });

    const entries = [];
    const sheetOverrides = [];
    const workbookSheets = [];
    const wbRels = [];

    for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
        const sh = sheets[sIdx];
        const sheetNum = sIdx + 1;
        const rowsXml = [];
        const colWidths = [];

        for (let rIdx = 0; rIdx < sh.rows.length; rIdx++) {
            const row = Array.isArray(sh.rows[rIdx]) ? sh.rows[rIdx] : [sh.rows[rIdx]];
            const cellsXml = [];
            for (let cIdx = 0; cIdx < row.length; cIdx++) {
                const ref = `${colIndexToLetters(cIdx)}${rIdx + 1}`;
                const val = row[cIdx];
                const styleAttr = rIdx === 0 ? ' s="1"' : '';
                const textLen = String(val ?? '').length;
                colWidths[cIdx] = Math.max(colWidths[cIdx] || 10, Math.min(42, textLen + 4));

                if (val === null || val === undefined || val === '') {
                    continue;
                } else if (typeof val === 'number' && Number.isFinite(val)) {
                    cellsXml.push(`<c r="${ref}"${styleAttr}><v>${val}</v></c>`);
                } else if (typeof val === 'string' && val.startsWith('=') && val.length > 1) {
                    cellsXml.push(`<c r="${ref}"${styleAttr}><f>${xmlEscape(val.slice(1))}</f></c>`);
                } else if (typeof val === 'object' && val && typeof val.formula === 'string') {
                    const fText = val.formula.replace(/^=/, '');
                    const hasCachedNum = val.value !== undefined && val.value !== null && val.value !== '' && Number.isFinite(Number(val.value));
                    const cached = hasCachedNum ? `<v>${Number(val.value)}</v>` : '';
                    cellsXml.push(`<c r="${ref}"${styleAttr}><f>${xmlEscape(fText)}</f>${cached}</c>`);
                } else {
                    cellsXml.push(`<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${xmlEscape(String(val))}</t></is></c>`);
                }
            }
            if (cellsXml.length) {
                rowsXml.push(`<row r="${rIdx + 1}">${cellsXml.join('')}</row>`);
            }
        }

        const colsXml = colWidths.length
            ? `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
            : '';

        const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>
    ${rowsXml.join('\n    ')}
  </sheetData>
</worksheet>`;

        entries.push({ name: `xl/worksheets/sheet${sheetNum}.xml`, data: sheetXml });
        sheetOverrides.push(`<Override PartName="/xl/worksheets/sheet${sheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
        workbookSheets.push(`<sheet name="${xmlEscape(sh.name)}" sheetId="${sheetNum}" r:id="rId${sheetNum}"/>`);
        wbRels.push(`<Relationship Id="rId${sheetNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNum}.xml"/>`);
    }

    const stylesRelId = sheets.length + 1;
    wbRels.push(`<Relationship Id="rId${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetOverrides.join('\n  ')}
</Types>`;

    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheets.join('')}</sheets>
</workbook>`;

    const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRels.join('\n  ')}
</Relationships>`;

    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

    return createZipBuffer([
        { name: '[Content_Types].xml', data: contentTypes },
        { name: '_rels/.rels', data: rootRels },
        { name: 'xl/workbook.xml', data: workbookXml },
        { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
        { name: 'xl/styles.xml', data: stylesXml },
        ...entries,
    ]);
}

// ==================== HTML 预览与可打印文档（供 Chromium 渲染 PDF / PNG） ====================

export function buildPrintableHtmlDocument(spec, kind = 'pdf') {
    if (kind === 'image' && typeof spec?.svg === 'string' && /<svg[\s>]/i.test(spec.svg)) {
        return `<!doctype html><html><head><meta charset="utf-8"/><style>
            html,body{margin:0;padding:16px;background:#ffffff;font-family:"Microsoft YaHei","Segoe UI",sans-serif;}
            .wrap{display:flex;flex-direction:column;align-items:center;gap:12px;}
            svg{max-width:100%;height:auto;border:1px solid #e2e8f0;border-radius:8px;background:#fff;}
            .cap{font-size:14px;font-weight:600;color:#0f172a;}
        </style></head><body><div class="wrap">${spec.title ? `<div class="cap">${htmlEscape(spec.title)}</div>` : ''}${spec.svg}</div></body></html>`;
    }

    if (typeof spec?.html === 'string' && spec.html.trim()) {
        return `<!doctype html><html><head><meta charset="utf-8"/><style>
            html,body{margin:0;padding:24px 32px;background:#ffffff;color:#0f172a;font-family:"Microsoft YaHei","Segoe UI",sans-serif;line-height:1.7;font-size:14px;}
            h1,h2,h3{color:#0f172a;margin:14px 0 8px;}
            table{width:100%;border-collapse:collapse;margin:12px 0;}
            th,td{border:1px solid #cbd5e1;padding:6px 10px;text-align:left;font-size:13px;}
            th{background:#f1f5f9;font-weight:600;}
            pre{background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:10px 12px;overflow:auto;font-family:Consolas,monospace;font-size:12.5px;}
        </style></head><body>${spec.html}</body></html>`;
    }

    const parts = [];
    if (spec?.title) parts.push(`<h1 style="text-align:center;font-size:20px;margin-bottom:16px;">${htmlEscape(spec.title)}</h1>`);

    if (kind === 'xlsx') {
        const sheets = Array.isArray(spec?.sheets) && spec.sheets.length ? spec.sheets : [{ name: 'Sheet1', rows: spec?.rows || [] }];
        for (const sh of sheets) {
            parts.push(`<h3>工作表：${htmlEscape(sh.name || 'Sheet1')}</h3><table>`);
            const rows = Array.isArray(sh.rows) ? sh.rows : [];
            rows.slice(0, 40).forEach((row, rIdx) => {
                const cells = Array.isArray(row) ? row : [row];
                const tag = rIdx === 0 ? 'th' : 'td';
                parts.push(`<tr>${cells.map((c) => {
                    const txt = (typeof c === 'object' && c && c.formula) ? `=${c.formula}` : String(c ?? '');
                    return `<${tag}>${htmlEscape(txt)}</${tag}>`;
                }).join('')}</tr>`);
            });
            parts.push('</table>');
        }
    } else if (kind === 'code') {
        const files = Array.isArray(spec?.files) ? spec.files : [];
        for (const f of files.slice(0, 6)) {
            parts.push(`<h3>${htmlEscape(f.name || 'code.txt')}</h3><pre>${htmlEscape(String(f.content || '').slice(0, 4000))}</pre>`);
        }
    } else {
        const sections = Array.isArray(spec?.sections) ? spec.sections : [];
        if (!sections.length && spec?.content) {
            parts.push(`<p style="white-space:pre-wrap;">${htmlEscape(spec.content)}</p>`);
        }
        for (const sec of sections) {
            if (!sec || typeof sec !== 'object') continue;
            if (sec.heading) parts.push(`<h2>${htmlEscape(sec.heading)}</h2>`);
            if (sec.text) parts.push(`<p style="white-space:pre-wrap;">${htmlEscape(sec.text)}</p>`);
            if (Array.isArray(sec.paragraphs)) {
                for (const p of sec.paragraphs) parts.push(`<p>${htmlEscape(p)}</p>`);
            }
            if (Array.isArray(sec.bullets)) {
                parts.push(`<ul>${sec.bullets.map((b) => `<li>${htmlEscape(b)}</li>`).join('')}</ul>`);
            }
            if (sec.code) parts.push(`<pre>${htmlEscape(sec.code)}</pre>`);
            if (sec.table) {
                parts.push('<table>');
                if (Array.isArray(sec.table.headers) && sec.table.headers.length) {
                    parts.push(`<tr>${sec.table.headers.map((h) => `<th>${htmlEscape(h)}</th>`).join('')}</tr>`);
                }
                for (const r of (sec.table.rows || [])) {
                    parts.push(`<tr>${(Array.isArray(r) ? r : [r]).map((c) => `<td>${htmlEscape(c)}</td>`).join('')}</tr>`);
                }
                parts.push('</table>');
            }
        }
    }

    return `<!doctype html><html><head><meta charset="utf-8"/><style>
        html,body{margin:0;padding:22px 28px;background:#ffffff;color:#0f172a;font-family:"Microsoft YaHei","Segoe UI",sans-serif;line-height:1.68;font-size:13.5px;}
        h1,h2,h3{color:#0f172a;margin:14px 0 8px;}
        h2{font-size:16px;border-bottom:1px solid #e2e8f0;padding-bottom:4px;}
        h3{font-size:14px;color:#334155;}
        table{width:100%;border-collapse:collapse;margin:10px 0;}
        th,td{border:1px solid #cbd5e1;padding:6px 9px;text-align:left;font-size:12.5px;}
        th{background:#f1f5f9;font-weight:600;}
        pre{background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:10px 12px;overflow:auto;font-family:Consolas,monospace;font-size:12px;white-space:pre-wrap;word-break:break-word;}
        ul{padding-left:20px;margin:6px 0;}
    </style></head><body>${parts.join('\n')}</body></html>`;
}

// ==================== 统一附件构建入口 ====================

/**
 * 根据 AI 生成的结构化 spec 在工作目录产出真实文件与预览数据
 * @param {object} spec - AI 输出的附件规格
 * @param {object} opts - { outDir, odaConverterPath, renderHtmlToPdf, renderHtmlToPng }
 */
export async function materializeAttachmentSpec(spec, opts = {}) {
    const outDir = resolve(opts.outDir || join(process.cwd(), 'exam-attachments'));
    mkdirSync(outDir, { recursive: true });

    const format = String(spec?.format || spec?.kind || 'docx').trim().toLowerCase().replace(/^\./, '');
    const notes = [];
    let filePath = '';
    let previewDataUrl = '';
    let previewText = '';
    let auxDxfPath = '';
    let odaConverted = false;

    const forceExt = (rawName, targetExt) => {
        const cleanExt = targetExt.startsWith('.') ? targetExt : `.${targetExt}`;
        const safe = sanitizeAttachmentFilename(rawName, cleanExt);
        const curExt = extname(safe);
        return (curExt ? safe.slice(0, -curExt.length) : safe) + cleanExt;
    };

    if (format === 'dxf' || format === 'dwg' || format === 'cad') {
        const dxfName = forceExt(spec?.filename || 'drawing.dxf', '.dxf');
        const dxfContent = generateDxfFromSpec(spec);
        auxDxfPath = join(outDir, dxfName);
        writeFileSync(auxDxfPath, dxfContent, 'utf8');
        filePath = auxDxfPath;

        const svg = renderDxfSpecToSvg(spec);
        const svgPath = join(outDir, dxfName.replace(/\.dxf$/i, '_preview.svg'));
        writeFileSync(svgPath, svg, 'utf8');

        if (typeof opts.renderHtmlToPng === 'function') {
            try {
                const html = `<!doctype html><html><body style="margin:0;background:#f8fafc;display:flex;justify-content:center;align-items:center;">${svg}</body></html>`;
                const pngBuf = await opts.renderHtmlToPng(html, { width: 980, height: 660 });
                if (Buffer.isBuffer(pngBuf) && pngBuf.length > 0) {
                    previewDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
                }
            } catch { /* fallback to svg data url */ }
        }
        if (!previewDataUrl) {
            previewDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
        }

        const wantDwg = format === 'dwg' || /\.dwg$/i.test(String(spec?.filename || ''));
        if (wantDwg) {
            const conv = await convertDxfToDwg(auxDxfPath, outDir, opts.odaConverterPath);
            if (conv.ok && conv.dwgPath) {
                filePath = conv.dwgPath;
                odaConverted = true;
                notes.push('已通过本机 ODA File Converter 自动转为 AutoCAD 2018 .dwg');
            } else {
                notes.push(conv.error || '未检测到 ODA File Converter，当前已生成标准 .dxf 图纸');
            }
        }
        previewText = `CAD 图纸（共 ${Array.isArray(spec?.entities) ? spec.entities.length : 0} 个图元）`;
    } else if (format === 'docx' || format === 'doc') {
        const fname = forceExt(spec?.filename || 'answer.docx', '.docx');
        const buf = generateDocxBuffer(spec);
        filePath = join(outDir, fname);
        writeFileSync(filePath, buf);
        const html = buildPrintableHtmlDocument(spec, 'docx');
        if (typeof opts.renderHtmlToPng === 'function') {
            try {
                const pngBuf = await opts.renderHtmlToPng(html, { width: 820, height: 640 });
                if (Buffer.isBuffer(pngBuf) && pngBuf.length > 0) {
                    previewDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
                }
            } catch { /* ignore */ }
        }
        previewText = String(spec?.summary || spec?.title || fname);
    } else if (format === 'xlsx' || format === 'xls') {
        const fname = forceExt(spec?.filename || 'data.xlsx', '.xlsx');
        const buf = generateXlsxBuffer(spec);
        filePath = join(outDir, fname);
        writeFileSync(filePath, buf);
        const html = buildPrintableHtmlDocument(spec, 'xlsx');
        if (typeof opts.renderHtmlToPng === 'function') {
            try {
                const pngBuf = await opts.renderHtmlToPng(html, { width: 860, height: 560 });
                if (Buffer.isBuffer(pngBuf) && pngBuf.length > 0) {
                    previewDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
                }
            } catch { /* ignore */ }
        }
        previewText = String(spec?.summary || `Excel 工作簿（${(spec?.sheets || []).length || 1} 个工作表）`);
    } else if (format === 'pdf') {
        const fname = forceExt(spec?.filename || 'report.pdf', '.pdf');
        filePath = join(outDir, fname);
        const html = buildPrintableHtmlDocument(spec, 'pdf');
        if (typeof opts.renderHtmlToPdf === 'function') {
            const pdfBuf = await opts.renderHtmlToPdf(html);
            writeFileSync(filePath, pdfBuf);
        } else {
            throw new Error('缺少 PDF 渲染器，无法生成 .pdf 文件');
        }
        if (typeof opts.renderHtmlToPng === 'function') {
            try {
                const pngBuf = await opts.renderHtmlToPng(html, { width: 820, height: 640 });
                if (Buffer.isBuffer(pngBuf) && pngBuf.length > 0) {
                    previewDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
                }
            } catch { /* ignore */ }
        }
        previewText = String(spec?.summary || spec?.title || fname);
    } else if (format === 'png' || format === 'jpg' || format === 'jpeg' || format === 'image') {
        const imgExt = (format === 'jpg' || format === 'jpeg') ? '.jpg' : '.png';
        const fname = forceExt(spec?.filename || `diagram${imgExt}`, imgExt);
        filePath = join(outDir, fname);
        const html = buildPrintableHtmlDocument(spec, 'image');
        if (typeof opts.renderHtmlToPng === 'function') {
            const imgBuf = await opts.renderHtmlToPng(html, {
                width: Number(spec?.width) || 900,
                height: Number(spec?.height) || 620,
                format: imgExt === '.jpg' ? 'jpeg' : 'png',
            });
            writeFileSync(filePath, imgBuf);
            previewDataUrl = `data:image/${imgExt === '.jpg' ? 'jpeg' : 'png'};base64,${imgBuf.toString('base64')}`;
        } else if (typeof spec?.svg === 'string' && /<svg[\s>]/i.test(spec.svg)) {
            const svgName = fname.replace(/\.(png|jpe?g)$/i, '.svg');
            filePath = join(outDir, svgName);
            writeFileSync(filePath, spec.svg, 'utf8');
            previewDataUrl = `data:image/svg+xml;base64,${Buffer.from(spec.svg, 'utf8').toString('base64')}`;
            notes.push('未启用浏览器图片渲染，已回退输出矢量 .svg');
        } else {
            throw new Error('缺少图片渲染器，无法生成图片附件');
        }
        previewText = String(spec?.summary || spec?.title || fname);
    } else if (format === 'zip' || (Array.isArray(spec?.files) && spec.files.length > 1)) {
        const files = Array.isArray(spec?.files) && spec.files.length
            ? spec.files
            : [{ name: sanitizeAttachmentFilename(spec?.filename || 'main.txt', '.txt'), content: String(spec?.content || '') }];
        const fname = sanitizeAttachmentFilename(spec?.filename || 'project.zip', '.zip');
        const zipName = fname.endsWith('.zip') ? fname : `${fname.replace(/\.[^.]+$/, '')}.zip`;
        const zipBuf = createZipBuffer(files.map((f) => ({ name: f.name || 'file.txt', data: String(f.content ?? '') })));
        filePath = join(outDir, zipName);
        writeFileSync(filePath, zipBuf);
        previewText = `压缩包（${files.length} 个文件：${files.map((f) => f.name).slice(0, 6).join(', ')}）`;
        if (typeof opts.renderHtmlToPng === 'function') {
            try {
                const html = buildPrintableHtmlDocument({ title: zipName, files }, 'code');
                const pngBuf = await opts.renderHtmlToPng(html, { width: 840, height: 540 });
                if (Buffer.isBuffer(pngBuf) && pngBuf.length > 0) {
                    previewDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
                }
            } catch { /* ignore */ }
        }
    } else {
        // 单文件代码 / 文本（.py / .c / .java / .html / .js / .txt / .csv 等）
        const singleFile = Array.isArray(spec?.files) && spec.files.length === 1 ? spec.files[0] : null;
        const rawName = singleFile?.name || spec?.filename || `solution.${format || 'txt'}`;
        const fname = sanitizeAttachmentFilename(rawName, `.${format || 'txt'}`);
        const content = String(singleFile?.content ?? spec?.content ?? '');
        filePath = join(outDir, fname);
        writeFileSync(filePath, content, 'utf8');
        previewText = content.slice(0, 600);
        if (typeof opts.renderHtmlToPng === 'function') {
            try {
                const html = buildPrintableHtmlDocument({ title: fname, files: [{ name: fname, content }] }, 'code');
                const pngBuf = await opts.renderHtmlToPng(html, { width: 840, height: 540 });
                if (Buffer.isBuffer(pngBuf) && pngBuf.length > 0) {
                    previewDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
                }
            } catch { /* ignore */ }
        }
    }

    const sizeBytes = existsSync(filePath) ? statSync(filePath).size : 0;
    return {
        filePath,
        fileName: basename(filePath),
        format,
        sizeBytes,
        auxDxfPath,
        odaConverted,
        previewDataUrl,
        previewText: String(previewText || '').slice(0, 1200),
        notes,
    };
}
