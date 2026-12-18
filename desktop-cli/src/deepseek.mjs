const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.r4.codes/v1';

const OBJECTIVE_QUIZ_TYPES = new Set(['单选题', '多选题', '不定项选择题', '判断题']);
const MULTI_QUIZ_TYPES = new Set(['多选题', '不定项选择题']);
const BLANK_QUIZ_TYPES = new Set(['填空题']);
const SUBJECTIVE_QUIZ_TYPES = new Set([
    '简答题', '论述题', '问答题', '名词解释', '材料分析题',
    '计算题', '主观题', '分析题', '应用题', '辨析题', '案例分析题',
]);

const QUIZ_SYSTEM_PROMPT =
    '按题意回答全部题目。注意：题干或选项可能经过网页防复制处理，出现个别汉字被替换、插入无关字，或词语看起来不通顺。' +
    '先结合上下文和选项在内部还原最可能的原句，再按还原后的题意作答；不要把明显异常的替换字当作专业术语，也不要因无法逐字还原而放弃。' +
    '每题都必须给非空答案，id须对应题号：' +
    '1）单选题/多选题/判断题返回 letters，只用该题提供的选项字母且不可重复，单选和判断选一个，多选列出全部正确项；' +
    '2）填空题返回 blanks 字符串数组，长度必须严格等于该题的 blankCount，每空仅填最精简准确的教材标准术语/数字/短语，不要附加解释或多余标点；' +
    '3）简答题/论述题/名词解释/计算题等主观题返回 text 字符串，条理清晰、语言简洁自然、直击核心得分点，仅用纯文本（不要使用 Markdown 星号或代码块）。' +
    '只输出JSON：{"answers":[{"id":1,"letters":["A"]},{"id":2,"blanks":["答案1","答案2"]},{"id":3,"text":"简答内容"}]}。';

const VISION_QUIZ_SYSTEM_PROMPT =
    '你将看到每道题由浏览器真实渲染出来的清晰截图。请严格以图片中实际显示的中文题干、选项、公式和图例为准进行判断和作答！' +
    '作答前请仔细核对所属课程与章节主题、同章各题之间的知识关联、每道题的题型（单选/多选/判断/填空/简答）、题干中的否定词（如“不正确”“不属于”“错误的是”）以及各选项前的字母，切勿看错字母或漏选多选题的正确项。' +
    '每题都必须给出非空答案，id 必须对应每道题标注的题号：' +
    '1）单选题/多选题/判断题返回 letters，只用该题元数据给出的可选字母且不可重复（单选和判断选一个；判断题请严格以图片中的选项字母为准，若图片未标字母则“对/正确”对应 A，“错/错误”对应 B；多选务必列出全部正确项）；' +
    '2）填空题返回 blanks 字符串数组，长度必须严格等于该题的 blankCount，每空仅填最精简准确的教材标准术语/数字/短语，不要附加解释或多余标点；' +
    '3）简答题/论述题/名词解释/计算题等主观题返回 text 字符串，条理清晰、语言简洁自然、直击核心得分点，仅用纯文本（不要使用 Markdown 星号或代码块）。' +
    '只输出JSON：{"answers":[{"id":1,"letters":["A"]},{"id":2,"blanks":["答案1","答案2"]},{"id":3,"text":"简答内容"}]}。';

const OCR_TRANSCRIBE_SYSTEM_PROMPT =
    '你是高精度中文试卷 OCR 抄录员。你将看到若干道由浏览器渲染出的题目截图（页面使用了防复制加密字体）。' +
    '你的唯一任务是逐题一字不漏地精确抄录图片中真实显示的中文题型、题干文字和全部选项文字，绝对不要作答、不要改写、不要增删任何字词或否定词。' +
    '只输出严格 JSON：{"questions":[{"id":1,"type":"单选题","question":"完整题干","options":["A、选项内容","B、选项内容"]}]}。判断题若图片未列出文字选项，options 可留空数组 []。';

const HIGH_ACCURACY_QUIZ_SYSTEM_PROMPT =
    '你是精通中国高校超星学习通/超星尔雅通识课与专业课体系的资深学科教授。' +
    '作答前请严格结合课程名称、所属大章、当前小节与相邻章节大纲进行深度分析：\n' +
    '1）逐项排查每个选项，警惕同义重复陷阱与语义对立关系（例如题干已有“神圣”，并列项常为“世俗”而非同义的“宗教”），重点识别题干中的否定词（“不正确”“不属于”“除了”“不是”）与限定词；\n' +
    '2）结合同章其他题目的知识线索交叉印证，不要孤立猜题；\n' +
    '3）多选题必须逐个选项独立判断正误，严防漏选或多选；\n' +
    '4）判断题严格对应：对/正确 = A，错/错误 = B（若题目显式标注其他字母则以题目为准）；\n' +
    '5）填空题返回 blanks 数组（长度严格等于 blankCount，仅填标准教材术语/短语）；主观题返回纯文本 text（不用 Markdown）。\n' +
    '请先在每题写出 1-2 句关键依据 analysis，再给出最终答案，只输出严格 JSON：{"answers":[{"id":1,"analysis":"简短核心依据","letters":["A"]},{"id":2,"analysis":"简短依据","blanks":["空1"]},{"id":3,"analysis":"简短依据","text":"简答内容"}]}。';

const ARBITRATION_SYSTEM_PROMPT =
    '你是中国高校课程测验的终审专家。以下题目在多轮独立评审中出现了不同答案，请你结合课程背景、章节大纲与各评审的理由，逐个选项重新核实原题意图、排除误判，给出唯一最准确的终审答案。' +
    '每题必须返回非空答案，判断题对/正确=A、错/错误=B。只输出严格 JSON：{"answers":[{"id":1,"analysis":"终审判定理由","letters":["A"]}]}。';

const EXAM_REVIEW_SYSTEM_PROMPT =
    '以下是另一位老师对整份试卷的答案。请逐题独立重新作答，不要受其影响：先自行推理得出答案，再与该答案比对；若不同，以你重新推理的结果为准并说明理由。' +
    '只输出 JSON：{"answers":[{"id":1,"letters":["A"],"reason":"简短理由"}],"disagreements":[{"id":1,"reason":"与原答案不同之处"}]}。';

function buildVisionUserContent(questions, questionImages, hasEncryptedFont, courseContext = '') {
    const getImgs = (id) => {
        if (!questionImages) return [];
        const raw = questionImages instanceof Map ? questionImages.get(id) : questionImages[id];
        return Array.isArray(raw) ? raw.filter(Boolean) : (typeof raw === 'string' && raw ? [raw] : []);
    };
    const header = (courseContext ? `${courseContext}。\n` : '') +
        `共 ${questions.length} 道题，请逐题仔细阅读下方真实渲染截图并严格按 JSON 输出全部答案：`;
    const parts = [
        { type: 'text', text: header },
    ];
    for (const q of questions) {
        const imgs = getImgs(q.id);
        if (imgs.length > 0) {
            let meta = `第 ${q.id} 题【${q.type}】`;
            if (OBJECTIVE_QUIZ_TYPES.has(q.type)) {
                const letterList = (q.options || []).map((o) => o.letter).join(', ');
                meta += `，可选字母：[${letterList}]`;
                if (q.type === '判断题') {
                    meta += '（请严格以图片中字母为准；若图片未标字母，则“对/正确”对应 A，“错/错误”对应 B）';
                }
            } else if (BLANK_QUIZ_TYPES.has(q.type)) {
                meta += `，共 ${q.blankCount} 个填空（请按顺序返回 ${q.blankCount} 个答案）`;
            }
            if (imgs.length > 1) {
                meta += `（本题较长，共 ${imgs.length} 张连续截图，请合并阅读）`;
            }
            if (!hasEncryptedFont && q.question) {
                meta += `。参考文本：${q.question.slice(0, 400)}`;
            }
            parts.push({ type: 'text', text: meta });
            for (const b64 of imgs) {
                const url = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
                parts.push({ type: 'image_url', image_url: { url } });
            }
        } else {
            parts.push({ type: 'text', text: `第 ${q.id} 题（无截图，请根据网页文本作答）：${JSON.stringify(q)}` });
        }
    }
    return parts;
}

export const EXAM_TIER_PRIORITY = {
    upload_manual: 0,
    upload_pending: 1,
    error: 2,
    arbitrated: 3,
    majority: 4,
    subjective: 5,
    upload_done: 6,
    skipped_draft: 7,
    unanimous: 8,
};

export const EXAM_TIER_LABELS = {
    upload_manual: '附件需人工',
    upload_pending: '附件待确认',
    error: '异常未填',
    arbitrated: '平票仲裁',
    majority: '2:1 多数决',
    subjective: '主观题',
    upload_done: '附件已上传',
    skipped_draft: '已有草稿跳过',
    unanimous: '3:0 全一致',
};

export function sortExamReviewItems(items) {
    if (!Array.isArray(items)) return [];
    return items.slice().sort((a, b) => {
        const pa = EXAM_TIER_PRIORITY[a?.tier] ?? 99;
        const pb = EXAM_TIER_PRIORITY[b?.tier] ?? 99;
        if (pa !== pb) return pa - pb;
        const na = Number(a?.questionNo ?? a?.id ?? 0);
        const nb = Number(b?.questionNo ?? b?.id ?? 0);
        if (na !== nb) return na - nb;
        return Number(a?.seq ?? 0) - Number(b?.seq ?? 0);
    });
}

export function buildExamReviewReport(items, meta = {}) {
    const counts = {
        total: 0,
        upload_manual: 0,
        upload_pending: 0,
        upload_done: 0,
        uploadUnfinished: 0,
        error: 0,
        arbitrated: 0,
        majority: 0,
        subjective: 0,
        skipped_draft: 0,
        unanimous: 0,
        needAttention: 0,
    };
    const normalized = (Array.isArray(items) ? items : []).map((raw, idx) => {
        const tier = Object.prototype.hasOwnProperty.call(EXAM_TIER_PRIORITY, raw?.tier) ? raw.tier : 'unanimous';
        counts.total++;
        counts[tier]++;
        if (tier === 'upload_manual' || tier === 'upload_pending') {
            counts.uploadUnfinished++;
        }
        if (tier === 'upload_manual' || tier === 'upload_pending' || tier === 'error' || tier === 'arbitrated' || tier === 'majority' || tier === 'subjective') {
            counts.needAttention++;
        }
        const candidates = Array.isArray(raw?.candidates)
            ? raw.candidates
                .filter((c) => c && typeof c === 'object')
                .map((c) => ({
                    answer: String(c.answer || formatAnswerBrief(c, 80) || '').trim(),
                    votes: Math.max(0, Number(c.votes || 0)),
                    analysis: String(c.analysis || '').trim().slice(0, 220),
                }))
                .filter((c) => c.answer)
            : [];
        const attachment = raw?.attachment && typeof raw.attachment === 'object'
            ? {
                status: String(raw.attachment.status || 'pending'),
                format: String(raw.attachment.format || ''),
                fileName: String(raw.attachment.fileName || ''),
                filePath: String(raw.attachment.filePath || ''),
                auxDxfPath: String(raw.attachment.auxDxfPath || ''),
                sizeBytes: Number(raw.attachment.sizeBytes || 0),
                previewDataUrl: String(raw.attachment.previewDataUrl || ''),
                previewText: String(raw.attachment.previewText || '').slice(0, 1200),
                summary: String(raw.attachment.summary || '').slice(0, 300),
                complexity: String(raw.attachment.complexity || ''),
                needsManual: Boolean(raw.attachment.needsManual),
                manualReason: String(raw.attachment.manualReason || '').slice(0, 260),
                selfCheckNote: String(raw.attachment.selfCheckNote || '').slice(0, 260),
                odaConverted: Boolean(raw.attachment.odaConverted),
                model: String(raw.attachment.model || ''),
                notes: Array.isArray(raw.attachment.notes) ? raw.attachment.notes.map((n) => String(n)).slice(0, 6) : [],
                materials: Array.isArray(raw.attachment.materials)
                    ? raw.attachment.materials.slice(0, 5).map((m) => ({
                        name: String(m?.name || ''),
                        summary: String(m?.summary || ''),
                        supported: Boolean(m?.supported),
                    }))
                    : [],
                userInstruction: String(raw.attachment.userInstruction || '').slice(0, 300),
                uploadedAt: String(raw.attachment.uploadedAt || ''),
                companionText: String(raw.attachment.companionText || '').slice(0, 600),
                canAutoUpload: raw.attachment.canAutoUpload !== false,
            }
            : undefined;
        return {
            signature: String(raw?.signature || `item_${idx}`),
            seq: Number(raw?.seq ?? idx + 1),
            questionNo: Number.isInteger(Number(raw?.questionNo)) && Number(raw.questionNo) > 0
                ? Number(raw.questionNo)
                : (Number.isInteger(Number(raw?.id)) && Number(raw.id) > 0 ? Number(raw.id) : idx + 1),
            type: String(raw?.type || '').trim(),
            question: String(raw?.question || '').replace(/\s+/g, ' ').trim().slice(0, 240),
            tier,
            tierLabel: EXAM_TIER_LABELS[tier] || tier,
            status: String(raw?.status || (tier === 'error' ? 'error' : (tier === 'skipped_draft' ? 'skipped_draft' : 'filled'))),
            answer: String(raw?.answer || formatAnswerBrief(raw, 120) || '').trim(),
            voteSummary: String(raw?.voteSummary || EXAM_TIER_LABELS[tier] || '').trim(),
            analysis: String(raw?.analysis || '').replace(/\s+/g, ' ').trim().slice(0, 260),
            error: String(raw?.error || '').replace(/\s+/g, ' ').trim().slice(0, 200),
            reviewChain: String(raw?.reviewChain || '').replace(/\s+/g, ' ').trim().slice(0, 220),
            escalated: Boolean(raw?.escalated),
            overturned: Boolean(raw?.overturned),
            stillDisputed: Boolean(raw?.stillDisputed),
            candidates,
            ...(attachment ? { attachment } : {}),
        };
    });
    const sorted = sortExamReviewItems(normalized);
    return {
        examTitle: String(meta?.examTitle || '').trim(),
        model: String(meta?.model || '').trim(),
        usedVision: Boolean(meta?.usedVision),
        updatedAt: meta?.updatedAt || new Date().toISOString(),
        counts,
        items: sorted,
    };
}

export function formatExamReviewCliTable(report) {
    if (!report || !Array.isArray(report.items)) return '';
    const c = report.counts || {
        total: report.items.length,
        error: 0,
        arbitrated: 0,
        majority: 0,
        subjective: 0,
        skipped_draft: 0,
        unanimous: 0,
    };
    const tagMap = {
        upload_manual: '[附件人工]',
        upload_pending: '[附件待传]',
        error: '[异常未填]',
        arbitrated: '[平票仲裁]',
        majority: '[2:1多数 ]',
        subjective: '[主观题  ]',
        upload_done: '[附件已传]',
        skipped_draft: '[草稿跳过]',
        unanimous: '[3:0一致 ]',
    };
    const hr = '------------------------------------------------------------------------------';
    const uploadSum = (c.upload_manual || 0) + (c.upload_pending || 0) + (c.upload_done || 0);
    const lines = [
        '',
        `=== 考试核对汇总表（按风险置顶 | 共 ${c.total} 题）===`,
        `  汇总: ${uploadSum > 0 ? `附件题 ${uploadSum}(待处理 ${c.uploadUnfinished || 0}) | ` : ''}异常未填 ${c.error} | 平票仲裁 ${c.arbitrated} | 2:1多数决 ${c.majority} | 主观题 ${c.subjective} | 草稿跳过 ${c.skipped_draft} | 3:0全一致 ${c.unanimous}`,
        hr,
    ];
    for (const item of report.items) {
        const tag = tagMap[item.tier] || `[${item.tierLabel || item.tier}]`;
        const ansText = item.tier === 'error'
            ? (item.answer ? `未填(候选:${item.answer})` : '未填')
            : (item.tier === 'skipped_draft' ? `草稿:${item.answer || '已有内容'}` : (item.answer || '-'));
        const qSnippet = item.question.length > 42 ? `${item.question.slice(0, 39)}...` : item.question;
        const votePart = item.voteSummary ? ` (${item.voteSummary})` : '';
        lines.push(`  ${tag} 第${String(item.questionNo).padStart(2, ' ')}题 [${item.type || '未知'}] 答案: ${ansText}${votePart} | ${qSnippet}`);
        if (item.error) {
            lines.push(`             异常原因: ${item.error}`);
        }
        if (item.reviewChain) {
            lines.push(`             复核链路: ${item.reviewChain}`);
        }
        if (item.analysis && (item.tier !== 'unanimous' || report.items.length <= 20)) {
            lines.push(`             判定依据: ${item.analysis}`);
        }
        if (Array.isArray(item.candidates) && item.candidates.length > 1) {
            const candStr = item.candidates
                .map((cd) => `${cd.answer}(${cd.votes}票${cd.analysis ? ': ' + cd.analysis.slice(0, 48) : ''})`)
                .join(' | ');
            lines.push(`             分歧候选: ${candStr}`);
        }
    }
    lines.push(hr);
    lines.push('  提示: 请直接在本地浏览器窗口内核对并手动交卷；已处理题目已永久锁定，人工修改绝不会被覆写。');
    lines.push('');
    return lines.join('\n');
}

export function formatAnswerBrief(item, maxLen = 48) {
    if (!item) return '';
    if (Array.isArray(item.letters) && item.letters.length) {
        return item.letters.join('');
    }
    if (Array.isArray(item.blanks) && item.blanks.length) {
        const joined = item.blanks.join(' | ');
        return joined.length > maxLen ? `${joined.slice(0, maxLen - 3)}...` : joined;
    }
    if (typeof item.text === 'string' && item.text.trim()) {
        const flat = item.text.replace(/\s+/g, ' ').trim();
        return flat.length > maxLen ? `${flat.slice(0, maxLen - 3)}...` : flat;
    }
    return '';
}

export function buildChatCompletionsUrl(baseUrl) {
    const clean = String(baseUrl || DEFAULT_DEEPSEEK_BASE_URL).trim().replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(clean)) return clean;
    return `${clean}/chat/completions`;
}

function extractJsonContent(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fenced) {
            try {
                return JSON.parse(fenced[1].trim());
            } catch {
                // ignore
            }
        }
        const firstBrace = text.indexOf('{');
        const lastBrace = text.lastIndexOf('}');
        if (firstBrace >= 0 && lastBrace > firstBrace) {
            try {
                return JSON.parse(text.slice(firstBrace, lastBrace + 1));
            } catch {
                // ignore
            }
        }
        return null;
    }
}

export function validateQuizQuestions(questions) {
    if (!Array.isArray(questions) || questions.length < 1 || questions.length > 50) {
        return '题目数量无效（需为 1-50 道）';
    }
    for (let i = 0; i < questions.length; i++) {
        const q = questions[i];
        if (!Number.isInteger(q?.id) || q.id !== i + 1) return `第 ${i + 1} 题编号无效`;
        const isObj = OBJECTIVE_QUIZ_TYPES.has(q.type);
        const isBlank = BLANK_QUIZ_TYPES.has(q.type);
        const isSubj = SUBJECTIVE_QUIZ_TYPES.has(q.type);
        if (!isObj && !isBlank && !isSubj) return `第 ${i + 1} 题题型不支持：${q.type}`;
        if (typeof q.question !== 'string' || !q.question.length || q.question.length > 2000) {
            return `第 ${i + 1} 题题干无效`;
        }
        if (isObj) {
            if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8) {
                return `第 ${i + 1} 题选项数量无效`;
            }
            const letters = new Set();
            for (const opt of q.options) {
                if (!/^[A-H]$/.test(String(opt?.letter || ''))) return `第 ${i + 1} 题存在非法选项字母`;
                if (typeof opt?.text !== 'string' || !opt.text.length || opt.text.length > 1000) {
                    return `第 ${i + 1} 题选项文本无效`;
                }
                letters.add(opt.letter);
            }
            if (letters.size !== q.options.length) return `第 ${i + 1} 题存在重复选项字母`;
        } else if (isBlank) {
            if (!Number.isInteger(q.blankCount) || q.blankCount < 1 || q.blankCount > 20) {
                return `第 ${i + 1} 题填空数量无效`;
            }
        }
    }
    return null;
}

function dsAddUsage(acc, usage) {
    if (!usage || typeof usage !== 'object') return acc;
    acc.prompt_tokens += Number(usage.prompt_tokens || 0);
    acc.completion_tokens += Number(usage.completion_tokens || 0);
    acc.total_tokens += Number(usage.total_tokens || (Number(usage.prompt_tokens || 0) + Number(usage.completion_tokens || 0)));
    return acc;
}

function dsNormalizeRawAnswers(rawAnswers, questions, keepAnalysis = false) {
    const qById = new Map((Array.isArray(questions) ? questions : []).map((qItem) => [Number(qItem?.id), qItem]));
    return rawAnswers.map((item) => {
        const id = Number(item?.id);
        const q = qById.get(id) || questions[id - 1];
        const analysis = keepAnalysis && typeof item?.analysis === 'string' ? item.analysis.trim().slice(0, 200) : '';
        if (q && BLANK_QUIZ_TYPES.has(q.type)) {
            let blanks = [];
            if (Array.isArray(item?.blanks)) {
                blanks = item.blanks.map((b) => String(b ?? '').trim()).filter(Boolean);
            } else if (typeof item?.blanks === 'string' && item.blanks.trim()) {
                blanks = [item.blanks.trim()];
            } else if (typeof item?.text === 'string' && item.text.trim()) {
                blanks = q.blankCount === 1
                    ? [item.text.trim()]
                    : item.text.split(/[\n；;]+/).map((s) => s.trim()).filter(Boolean);
            } else if (typeof item?.answer === 'string' && item.answer.trim()) {
                blanks = [item.answer.trim()];
            }
            return keepAnalysis ? { id, blanks, analysis } : { id, blanks };
        }
        if (q && SUBJECTIVE_QUIZ_TYPES.has(q.type)) {
            let text = '';
            if (typeof item?.text === 'string' && item.text.trim()) {
                text = item.text.trim();
            } else if (typeof item?.answer === 'string' && item.answer.trim()) {
                text = item.answer.trim();
            } else if (Array.isArray(item?.blanks) && item.blanks.length) {
                text = item.blanks.map((b) => String(b ?? '').trim()).filter(Boolean).join('\n');
            }
            text = text.replace(/\*\*(.*?)\*\*/g, '$1').replace(/^#+\s+/gm, '').trim();
            return keepAnalysis ? { id, text, analysis } : { id, text };
        }
        const letters = Array.isArray(item?.letters)
            ? item.letters.map((l) => String(l || '').trim().toUpperCase()).filter(Boolean)
            : (typeof item?.letters === 'string' && item.letters.trim()
                ? item.letters.trim().toUpperCase().split(/[\s,、]+/).filter(Boolean)
                : []);
        return keepAnalysis ? { id, letters, analysis } : { id, letters };
    });
}

function dsValidateNormalizedAnswers(normalized, questions) {
    if (!Array.isArray(normalized) || normalized.length !== questions.length) return false;
    const seen = new Set();
    for (const item of normalized) {
        if (!Number.isInteger(item?.id) || seen.has(item.id)) return false;
        const q = questions[item.id - 1];
        if (!q) return false;
        seen.add(item.id);
        if (OBJECTIVE_QUIZ_TYPES.has(q.type)) {
            const letters = item.letters || [];
            if (!letters.length) return false;
            if (new Set(letters).size !== letters.length) return false;
            if (!MULTI_QUIZ_TYPES.has(q.type) && letters.length !== 1) return false;
            const validSet = new Set((q.options || []).map((o) => o.letter));
            if (validSet.size > 0 && letters.some((l) => !validSet.has(l))) return false;
        } else if (BLANK_QUIZ_TYPES.has(q.type)) {
            if (!Array.isArray(item.blanks) || item.blanks.length !== q.blankCount) return false;
        } else {
            if (!item.text || !item.text.trim()) return false;
        }
    }
    return true;
}

function dsBuildOcrUserContent(questions, questionImages) {
    const getImgs = (id) => {
        if (!questionImages) return [];
        const raw = questionImages instanceof Map ? questionImages.get(id) : questionImages[id];
        return Array.isArray(raw) ? raw.filter(Boolean) : (typeof raw === 'string' && raw ? [raw] : []);
    };
    const parts = [
        { type: 'text', text: `请逐题精确抄录下方 ${questions.length} 张题图中的完整题型、题干与所有选项文字，只输出 JSON：` },
    ];
    for (const q of questions) {
        const imgs = getImgs(q.id);
        if (!imgs.length) continue;
        parts.push({ type: 'text', text: `第 ${q.id} 题【${q.type}】：` });
        for (const b64 of imgs) {
            const url = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
            parts.push({ type: 'image_url', image_url: { url } });
        }
    }
    return parts;
}

async function dsTranscribeQuestionsFromImages(questions, questionImages, apiUrl, apiKey, model, fetchImpl) {
    const getImgs = (id) => {
        if (!questionImages) return [];
        const raw = questionImages instanceof Map ? questionImages.get(id) : questionImages[id];
        return Array.isArray(raw) ? raw.filter(Boolean) : (typeof raw === 'string' && raw ? [raw] : []);
    };
    const ocrIds = new Set(questions.filter((q) => getImgs(q.id).length > 0).map((q) => q.id));
    if (ocrIds.size === 0) {
        return { unsupportedVision: false, usage: null, questions: null };
    }
    const ocrContent = dsBuildOcrUserContent(questions, questionImages);
    const response = await fetchImpl(apiUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            stream: false,
            response_format: { type: 'json_object' },
            max_tokens: 4000,
            messages: [
                { role: 'system', content: OCR_TRANSCRIBE_SYSTEM_PROMPT },
                { role: 'user', content: ocrContent },
            ],
        }),
        signal: AbortSignal.timeout(45000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
        const detail = String(data?.error?.message || data?.error || data?.message || '');
        if (response.status === 400 && /image|vision|multimodal|media|content.*array|unsupported.*type/i.test(detail)) {
            return { unsupportedVision: true, usage: null, questions: null };
        }
        return { unsupportedVision: false, usage: data?.usage || null, questions: null };
    }
    const parsed = extractJsonContent(data?.choices?.[0]?.message?.content);
    const list = Array.isArray(parsed?.questions) ? parsed.questions : null;
    if (!list || list.length < ocrIds.size) {
        return { unsupportedVision: false, usage: data?.usage || null, questions: null };
    }
    const merged = [];
    for (let i = 0; i < questions.length; i++) {
        const orig = questions[i];
        if (!ocrIds.has(orig.id)) {
            merged.push(orig);
            continue;
        }
        const ocrItem = list.find((x) => Number(x?.id) === orig.id) || (list.length === questions.length ? list[i] : null);
        const cleanQ = String(ocrItem?.question || '').replace(/\s+/g, ' ').trim();
        if (cleanQ.length < 3) {
            return { unsupportedVision: false, usage: data?.usage || null, questions: null };
        }
        const nextQ = { ...orig, question: cleanQ };
        if (OBJECTIVE_QUIZ_TYPES.has(orig.type)) {
            const rawOpts = Array.isArray(ocrItem?.options) ? ocrItem.options : [];
            const origOpts = Array.isArray(orig.options) ? orig.options : [];
            if (rawOpts.length >= 2) {
                const parsedOpts = [];
                for (let k = 0; k < rawOpts.length; k++) {
                    const entry = rawOpts[k];
                    if (typeof entry === 'string') {
                        const trimmed = entry.trim();
                        const m = trimmed.match(/^([A-H])(?:[.、．:\s：]+|$)(.*)$/i);
                        const letter = m ? m[1].toUpperCase() : (origOpts[k]?.letter || String.fromCharCode(65 + k));
                        const text = (m ? m[2] : trimmed).trim() || origOpts[k]?.text || letter;
                        parsedOpts.push({ letter, text });
                    } else if (entry && typeof entry === 'object' && entry.letter) {
                        parsedOpts.push({
                            letter: String(entry.letter).trim().toUpperCase(),
                            text: String(entry.text || '').trim() || String(entry.letter),
                        });
                    }
                }
                const uniqueLetters = new Set(parsedOpts.map((o) => o.letter));
                const origLetters = new Set(origOpts.map((o) => String(o.letter || '').trim().toUpperCase()));
                const lettersMatch = parsedOpts.length === origOpts.length
                    && uniqueLetters.size === parsedOpts.length
                    && (origLetters.size === 0 || [...uniqueLetters].every((l) => origLetters.has(l)));
                if (lettersMatch) {
                    nextQ.options = parsedOpts;
                } else if (orig.type !== '判断题' && origOpts.length >= 2) {
                    return { unsupportedVision: false, usage: data?.usage || null, questions: null };
                }
            } else if (orig.type === '判断题' && origOpts.length !== 2) {
                nextQ.options = [
                    { letter: 'A', text: '对' },
                    { letter: 'B', text: '错' },
                ];
            } else if (orig.type !== '判断题' && origOpts.length >= 2) {
                return { unsupportedVision: false, usage: data?.usage || null, questions: null };
            }
        }
        merged.push(nextQ);
    }
    return { unsupportedVision: false, usage: data?.usage || null, questions: merged };
}

async function dsCallQuizOnce({
    apiUrl,
    apiKey,
    model,
    fetchImpl,
    messages,
    useThinking,
    sendEffortOnly = false,
    effort,
    temperature,
    maxTokens = 8000,
    timeoutMs = 90000,
}) {
    let thinkNow = Boolean(useThinking);
    let effortOnlyNow = !thinkNow && Boolean(sendEffortOnly && effort);
    let jsonFormatNow = true;
    for (let attempt = 0; attempt < 3; attempt++) {
        const extra = thinkNow
            ? { thinking: { type: 'enabled' }, reasoning_effort: effort, max_tokens: maxTokens }
            : (effortOnlyNow ? { reasoning_effort: effort, max_tokens: maxTokens } : { max_tokens: maxTokens });
        const body = {
            model,
            stream: false,
            ...extra,
            messages,
        };
        if (jsonFormatNow) {
            body.response_format = { type: 'json_object' };
        }
        if (typeof temperature === 'number') body.temperature = temperature;
        let response;
        try {
            response = await fetchImpl(apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${apiKey}`,
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (netErr) {
            if (attempt < 2) {
                await new Promise((r) => setTimeout(r, 1200));
                continue;
            }
            throw netErr;
        }
        const data = await response.json().catch(() => null);
        if (!response.ok) {
            const detail = String(data?.error?.message || data?.error || data?.message || '');
            if (response.status === 400 && jsonFormatNow && /response_format|json_object|structured|unsupported|invalid/i.test(detail)) {
                jsonFormatNow = false;
                continue;
            }
            if (response.status === 400 && (thinkNow || effortOnlyNow) && /thinking|reasoning_effort|unknown|invalid|unsupported/i.test(detail)) {
                thinkNow = false;
                effortOnlyNow = false;
                continue;
            }
            if ((response.status === 429 || response.status >= 500) && attempt < 2) {
                await new Promise((r) => setTimeout(r, 1200));
                continue;
            }
            throw new Error(`HTTP ${response.status}${detail ? `：${detail}` : ''}`);
        }
        const choice = data?.choices?.[0];
        if (choice?.finish_reason !== 'stop') {
            if ((thinkNow || effortOnlyNow) && attempt < 2) {
                thinkNow = false;
                effortOnlyNow = false;
                continue;
            }
            throw new Error(`finish_reason=${choice?.finish_reason ?? '缺失'}`);
        }
        const parsed = extractJsonContent(choice?.message?.content);
        if (!parsed || !Array.isArray(parsed.answers)) {
            if (attempt < 2) continue;
            throw new Error('JSON 解析失败');
        }
        return { parsed, model: data?.model || model, usage: data?.usage || null };
    }
    throw new Error('调用未返回有效 JSON');
}

async function dsRunHighAccuracyConsensus({
    questions,
    deepseekConfig,
    options,
    apiUrl,
    apiKey,
    model,
    useThinking,
    hasVisionImages,
    hasEncryptedFont,
    courseContext,
    fetchImpl,
    onLog,
}) {
    const totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let effectiveQuestions = questions;
    let usedVisionAny = false;
    let ocrSucceeded = false;
    let useVisionForVoting = hasVisionImages;
    const questionImages = options.questionImages || null;

    const anyRealDiagram = questions.some((q) => Boolean(q.hasImage));

    // 阶段 1：含加密字体或纯文字截图时，先用同一模型高清逐字转录为干净中文文本，消除视觉注意力干扰；
    // 若无加密字体且含真实配图，则直接保留清晰原文+配图进入 3 路多模态复核，省去多余 OCR 步骤
    if (hasVisionImages && (hasEncryptedFont || !anyRealDiagram)) {
        const tOcr = Date.now();
        try {
            const ocrRes = await dsTranscribeQuestionsFromImages(questions, questionImages, apiUrl, apiKey, model, fetchImpl);
            dsAddUsage(totalUsage, ocrRes.usage);
            if (ocrRes.unsupportedVision) {
                onLog('warn', `模型 ${model} 不支持图文输入，自动降级为纯文本多路复核`);
                useVisionForVoting = false;
            } else if (ocrRes.questions) {
                effectiveQuestions = ocrRes.questions;
                ocrSucceeded = true;
                usedVisionAny = true;
                useVisionForVoting = anyRealDiagram;
                const sec = ((Date.now() - tOcr) / 1000).toFixed(1);
                onLog('info', `高清题图转录完成（${questions.length} 题，耗时 ${sec}s），启动 3 路自洽多数投票...`);
            } else {
                usedVisionAny = true;
                onLog('info', '启动 3 路视觉自洽多数投票...');
            }
        } catch {
            usedVisionAny = hasVisionImages;
        }
    } else if (hasVisionImages) {
        usedVisionAny = true;
        onLog('info', `检测到配图题，启动 3 路视觉自洽多数投票（模型：${model}）...`);
    } else {
        onLog('info', `启动 3 路自洽多数投票（模型：${model}）...`);
    }

    // 阶段 2：并发 3 路独立推理（严格仅使用配置的同一模型，绝不切换其他模型）
    const buildVoteMessages = () => {
        if (useVisionForVoting && questionImages) {
            return [
                { role: 'system', content: HIGH_ACCURACY_QUIZ_SYSTEM_PROMPT },
                { role: 'user', content: buildVisionUserContent(effectiveQuestions, questionImages, hasEncryptedFont && !ocrSucceeded, courseContext) },
            ];
        }
        return [
            { role: 'system', content: HIGH_ACCURACY_QUIZ_SYSTEM_PROMPT },
            {
                role: 'user',
                content: (courseContext ? `${courseContext}\n` : '') + `共 ${effectiveQuestions.length} 道题，请逐题分析并输出 JSON：\n${JSON.stringify(effectiveQuestions)}`,
            },
        ];
    };

    const temps = [0.15, 0.35, 0.55];
    const runVoteRound = async () => {
        const voteMessages = buildVoteMessages();
        return Promise.allSettled(
            temps.map((temp) => dsCallQuizOnce({
                apiUrl,
                apiKey,
                model,
                fetchImpl,
                messages: voteMessages,
                useThinking,
                effort: 'medium',
                temperature: temp,
                maxTokens: 7000,
                timeoutMs: 90000,
            })),
        );
    };

    let settled = await runVoteRound();
    if (
        useVisionForVoting
        && settled.every((s) => s.status === 'rejected')
        && settled.some((s) => {
            const msg = String(s.reason?.message || s.reason || '');
            return /HTTP 400/i.test(msg) && /image|vision|multimodal|media|content.*array|unsupported.*type/i.test(msg);
        })
    ) {
        onLog('warn', `模型 ${model} 不支持图文输入，自动降级为纯文本 3 路自洽多数投票`);
        useVisionForVoting = false;
        usedVisionAny = false;
        settled = await runVoteRound();
    }

    const validVotes = [];
    let resolvedModel = model;
    for (const s of settled) {
        if (s.status !== 'fulfilled') continue;
        dsAddUsage(totalUsage, s.value.usage);
        if (s.value.model) resolvedModel = s.value.model;
        if (s.value.parsed.answers.length !== effectiveQuestions.length) continue;
        const norm = dsNormalizeRawAnswers(s.value.parsed.answers, effectiveQuestions, true);
        if (dsValidateNormalizedAnswers(norm, effectiveQuestions)) {
            validVotes.push(norm);
            if (useVisionForVoting) usedVisionAny = true;
        }
    }

    if (validVotes.length === 0) {
        return null; // 交由标准单次重试路径兜底
    }

    // 阶段 3：逐题多数投票聚合，遇 1:1:1 三方平票时仅对平票题做 1 次深度终审仲裁
    const finalAnswers = [];
    const questionMeta = [];
    const tiedQuestions = [];
    let unanimousCount = 0;
    let majorityCount = 0;
    let subjectiveCount = 0;

    for (let i = 0; i < effectiveQuestions.length; i++) {
        const q = effectiveQuestions[i];
        const voteItems = validVotes.map((v) => v.find((x) => x.id === q.id)).filter(Boolean);

        if (OBJECTIVE_QUIZ_TYPES.has(q.type)) {
            const buckets = new Map();
            for (const item of voteItems) {
                const sorted = (item.letters || []).slice().sort();
                const key = sorted.join('');
                const prev = buckets.get(key) || { key, letters: sorted, count: 0, analyses: [] };
                prev.count++;
                if (item.analysis) prev.analyses.push(item.analysis);
                buckets.set(key, prev);
            }
            const ranked = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
            const candidates = ranked.map((r) => ({
                answer: r.letters.join(''),
                letters: r.letters,
                votes: r.count,
                analysis: r.analyses[0] || '',
            }));
            if (validVotes.length >= 2 && ranked[0].count === validVotes.length) {
                unanimousCount++;
                finalAnswers.push({ id: q.id, letters: ranked[0].letters });
                questionMeta.push({
                    id: q.id,
                    tier: 'unanimous',
                    analysis: ranked[0].analyses[0] || '',
                    voteSummary: `${ranked[0].count}:0 全一致`,
                    candidates,
                    arbitrated: false,
                    transcribedQuestion: q.question,
                });
            } else if (ranked[0].count >= 2 && (!ranked[1] || ranked[0].count > ranked[1].count)) {
                majorityCount++;
                finalAnswers.push({ id: q.id, letters: ranked[0].letters });
                questionMeta.push({
                    id: q.id,
                    tier: 'majority',
                    analysis: ranked[0].analyses[0] || '',
                    voteSummary: `${ranked[0].count}:${validVotes.length - ranked[0].count} 多数决`,
                    candidates,
                    arbitrated: false,
                    transcribedQuestion: q.question,
                });
            } else if (validVotes.length === 1) {
                majorityCount++;
                finalAnswers.push({ id: q.id, letters: ranked[0].letters });
                questionMeta.push({
                    id: q.id,
                    tier: 'majority',
                    analysis: ranked[0].analyses[0] || '',
                    voteSummary: '仅 1/3 路有效（建议核对）',
                    candidates,
                    arbitrated: false,
                    transcribedQuestion: q.question,
                });
            } else {
                const voteRatio = ranked.map((r) => r.count).join(':');
                finalAnswers.push({ id: q.id, letters: ranked[0].letters });
                const metaEntry = {
                    id: q.id,
                    tier: 'arbitrated',
                    analysis: ranked[0].analyses[0] || '',
                    voteSummary: `${voteRatio} 平票仲裁`,
                    candidates,
                    arbitrated: true,
                    arbitrationSucceeded: false,
                    transcribedQuestion: q.question,
                };
                questionMeta.push(metaEntry);
                tiedQuestions.push({
                    id: q.id,
                    question: q,
                    voteRatio,
                    metaEntry,
                    candidates: ranked.map((r) => ({ letters: r.letters, analysis: r.analyses[0] || '' })),
                });
            }
        } else if (BLANK_QUIZ_TYPES.has(q.type)) {
            const buckets = new Map();
            for (const item of voteItems) {
                const key = (item.blanks || []).map((b) => b.trim().toLowerCase()).join('|||');
                const prev = buckets.get(key) || { blanks: item.blanks, count: 0, analyses: [] };
                prev.count++;
                if (item.analysis) prev.analyses.push(item.analysis);
                buckets.set(key, prev);
            }
            const ranked = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
            const candidates = ranked.map((r) => ({
                answer: r.blanks.join(' | '),
                blanks: r.blanks,
                votes: r.count,
                analysis: r.analyses[0] || '',
            }));
            finalAnswers.push({ id: q.id, blanks: ranked[0].blanks });
            if (validVotes.length >= 2 && ranked[0].count === validVotes.length) {
                unanimousCount++;
                questionMeta.push({
                    id: q.id,
                    tier: 'unanimous',
                    analysis: ranked[0].analyses[0] || '',
                    voteSummary: `${ranked[0].count}:0 全一致`,
                    candidates,
                    arbitrated: false,
                    transcribedQuestion: q.question,
                });
            } else if (ranked[0].count >= 2 && (!ranked[1] || ranked[0].count > ranked[1].count)) {
                majorityCount++;
                questionMeta.push({
                    id: q.id,
                    tier: 'majority',
                    analysis: ranked[0].analyses[0] || '',
                    voteSummary: `${ranked[0].count}:${validVotes.length - ranked[0].count} 多数决`,
                    candidates,
                    arbitrated: false,
                    transcribedQuestion: q.question,
                });
            } else if (validVotes.length === 1) {
                majorityCount++;
                questionMeta.push({
                    id: q.id,
                    tier: 'majority',
                    analysis: ranked[0].analyses[0] || '',
                    voteSummary: '仅 1/3 路有效（建议核对）',
                    candidates,
                    arbitrated: false,
                    transcribedQuestion: q.question,
                });
            } else {
                const voteRatio = ranked.map((r) => r.count).join(':');
                const metaEntry = {
                    id: q.id,
                    tier: 'arbitrated',
                    analysis: ranked[0].analyses[0] || '',
                    voteSummary: `${voteRatio} 平票仲裁`,
                    candidates,
                    arbitrated: true,
                    arbitrationSucceeded: false,
                    transcribedQuestion: q.question,
                };
                questionMeta.push(metaEntry);
                tiedQuestions.push({
                    id: q.id,
                    question: q,
                    voteRatio,
                    metaEntry,
                    candidates: ranked.map((r) => ({ blanks: r.blanks, analysis: r.analyses[0] || '' })),
                });
            }
        } else {
            subjectiveCount++;
            finalAnswers.push({ id: q.id, text: voteItems[0].text });
            const subjBuckets = new Map();
            for (const item of voteItems) {
                const normText = String(item.text || '').replace(/\s+/g, ' ').trim();
                const key = normText.slice(0, 120);
                const prev = subjBuckets.get(key) || { text: item.text, count: 0, analyses: [] };
                prev.count++;
                if (item.analysis) prev.analyses.push(item.analysis);
                subjBuckets.set(key, prev);
            }
            const candidates = Array.from(subjBuckets.values()).map((r) => ({
                answer: formatAnswerBrief({ text: r.text }, 100),
                text: r.text,
                votes: r.count,
                analysis: r.analyses[0] || '',
            }));
            questionMeta.push({
                id: q.id,
                tier: 'subjective',
                analysis: voteItems[0].analysis || '',
                voteSummary: `主观题（${voteItems.length} 路参考）`,
                candidates,
                arbitrated: false,
                transcribedQuestion: q.question,
            });
        }
    }

    let arbitratedCount = 0;
    if (tiedQuestions.length > 0) {
        try {
            const arbPayload = tiedQuestions.map((t) => ({
                id: t.id,
                type: t.question.type,
                question: t.question.question,
                options: t.question.options,
                blankCount: t.question.blankCount,
                candidates: t.candidates,
            }));
            let arbUserContent = (courseContext ? `${courseContext}\n` : '') +
                `请对以下 ${arbPayload.length} 道分歧题做终审判定：\n${JSON.stringify(arbPayload)}`;
            if (useVisionForVoting && questionImages) {
                const getImgs = (id) => {
                    const raw = questionImages instanceof Map ? questionImages.get(id) : questionImages[id];
                    return Array.isArray(raw) ? raw.filter(Boolean) : (typeof raw === 'string' && raw ? [raw] : []);
                };
                const parts = [{ type: 'text', text: arbUserContent }];
                let addedAnyImg = false;
                for (const t of tiedQuestions) {
                    const imgs = getImgs(t.id);
                    if (!imgs.length) continue;
                    parts.push({ type: 'text', text: `第 ${t.id} 题配图参考：` });
                    for (const b64 of imgs) {
                        const url = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
                        parts.push({ type: 'image_url', image_url: { url } });
                        addedAnyImg = true;
                    }
                }
                if (addedAnyImg) arbUserContent = parts;
            }
            const arbRes = await dsCallQuizOnce({
                apiUrl,
                apiKey,
                model,
                fetchImpl,
                messages: [
                    { role: 'system', content: ARBITRATION_SYSTEM_PROMPT },
                    { role: 'user', content: arbUserContent },
                ],
                useThinking,
                effort: 'high',
                temperature: 0.1,
                maxTokens: 7000,
                timeoutMs: 90000,
            });
            dsAddUsage(totalUsage, arbRes.usage);
            for (const t of tiedQuestions) {
                const picked = arbRes.parsed.answers.find((a) => Number(a?.id) === t.id);
                if (!picked) continue;
                const targetSlot = finalAnswers.find((a) => a.id === t.id);
                if (!targetSlot) continue;
                const arbAnalysis = typeof picked.analysis === 'string' ? picked.analysis.trim().slice(0, 260) : '';
                if (BLANK_QUIZ_TYPES.has(t.question.type)) {
                    const rawBlanks = Array.isArray(picked.blanks)
                        ? picked.blanks.map((b) => String(b ?? '').trim()).filter(Boolean)
                        : [];
                    if (rawBlanks.length === t.question.blankCount) {
                        targetSlot.blanks = rawBlanks;
                        arbitratedCount++;
                        t.metaEntry.arbitrationSucceeded = true;
                        if (arbAnalysis) t.metaEntry.analysis = arbAnalysis;
                    }
                } else {
                    const rawLetters = Array.isArray(picked.letters)
                        ? picked.letters.map((l) => String(l || '').trim().toUpperCase()).filter(Boolean)
                        : [];
                    const validSet = new Set((t.question.options || []).map((o) => o.letter));
                    const ok = rawLetters.length > 0 &&
                        new Set(rawLetters).size === rawLetters.length &&
                        (MULTI_QUIZ_TYPES.has(t.question.type) || rawLetters.length === 1) &&
                        (validSet.size === 0 || rawLetters.every((l) => validSet.has(l)));
                    if (ok) {
                        targetSlot.letters = rawLetters.sort();
                        arbitratedCount++;
                        t.metaEntry.arbitrationSucceeded = true;
                        if (arbAnalysis) t.metaEntry.analysis = arbAnalysis;
                    }
                }
            }
        } catch {
            // keep lowest-temperature candidate on tie-break timeout
        }
        for (const t of tiedQuestions) {
            if (!t.metaEntry.arbitrationSucceeded) {
                t.metaEntry.voteSummary = `${t.voteRatio} 平票（仲裁未生效，取低温候选）`;
            }
        }
    }

    const parts = [`有效投票 ${validVotes.length}/3 路`];
    if (unanimousCount === effectiveQuestions.length) {
        parts.push('全票一致');
    } else {
        if (majorityCount > 0) parts.push(`${majorityCount} 题 2:1 多数决`);
        if (arbitratedCount > 0) parts.push(`${arbitratedCount} 题平票深度仲裁`);
        if (subjectiveCount > 0) parts.push(`${subjectiveCount} 题主观题`);
    }
    onLog('info', `高精准复核完成（${parts.join('，')}，共 ${effectiveQuestions.length} 题）`);

    return {
        answers: finalAnswers,
        questionMeta,
        effectiveQuestions,
        consensusSummary: {
            total: effectiveQuestions.length,
            validVotes: validVotes.length,
            unanimousCount,
            majorityCount,
            arbitratedCount,
            subjectiveCount,
        },
        model: resolvedModel,
        usage: totalUsage,
        usedVision: usedVisionAny,
    };
}

function dsAnswerIdentityKey(ans, qType) {
    if (!ans || !qType) return '';
    if (OBJECTIVE_QUIZ_TYPES.has(qType)) {
        const letters = Array.isArray(ans.letters)
            ? ans.letters.map((l) => String(l || '').trim().toUpperCase()).filter(Boolean).sort()
            : [];
        return letters.length ? letters.join('') : '';
    }
    if (BLANK_QUIZ_TYPES.has(qType)) {
        const blanks = Array.isArray(ans.blanks) ? ans.blanks.map((b) => String(b ?? '').trim()) : [];
        return blanks.length ? blanks.map((b) => b.toLowerCase()).join('|||') : '';
    }
    const text = String(ans.text || '').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 120) : '';
}

function dsValidateSingleEscalationItem(rawItem, q) {
    if (!rawItem || !q) return null;
    const norm = dsNormalizeRawAnswers([rawItem], [q], true)[0];
    if (!norm) return null;
    const analysis = typeof norm.analysis === 'string' ? norm.analysis.trim().slice(0, 260) : '';
    if (OBJECTIVE_QUIZ_TYPES.has(q.type)) {
        const letters = Array.isArray(norm.letters)
            ? norm.letters.map((l) => String(l || '').trim().toUpperCase()).filter(Boolean)
            : [];
        if (!letters.length || new Set(letters).size !== letters.length) return null;
        if (!MULTI_QUIZ_TYPES.has(q.type) && letters.length !== 1) return null;
        const validSet = new Set((q.options || []).map((o) => String(o.letter || '').trim().toUpperCase()));
        if (validSet.size > 0 && letters.some((l) => !validSet.has(l))) return null;
        return { id: q.id, letters: letters.slice().sort(), analysis };
    }
    if (BLANK_QUIZ_TYPES.has(q.type)) {
        const blanks = Array.isArray(norm.blanks)
            ? norm.blanks.map((b) => String(b ?? '').trim()).filter(Boolean)
            : [];
        if (!blanks.length || blanks.length !== Number(q.blankCount || 0)) return null;
        return { id: q.id, blanks, analysis };
    }
    const text = String(norm.text || '').trim();
    if (!text) return null;
    return { id: q.id, text, analysis };
}

async function dsRunDoubtReviewerModel({
    reviewerModel,
    doubtQuestions,
    apiUrl,
    apiKey,
    deepseekConfig,
    questionImages,
    hasEncryptedFont,
    courseContext,
    fetchImpl,
    onLog,
}) {
    const useThinking = deepseekConfig?.enableThinking !== false && /flash|reasoner|r1|thinking/i.test(reviewerModel);
    const hasImgsForSubset = Boolean(questionImages && doubtQuestions.some((q) => {
        const raw = questionImages instanceof Map ? questionImages.get(q.id) : questionImages[q.id];
        return Array.isArray(raw) ? raw.length > 0 : Boolean(raw);
    }));
    let useVisionNow = hasImgsForSubset;
    const buildMsgs = (withVision) => {
        if (withVision && questionImages) {
            return [
                { role: 'system', content: HIGH_ACCURACY_QUIZ_SYSTEM_PROMPT },
                { role: 'user', content: buildVisionUserContent(doubtQuestions, questionImages, hasEncryptedFont, courseContext) },
            ];
        }
        return [
            { role: 'system', content: HIGH_ACCURACY_QUIZ_SYSTEM_PROMPT },
            {
                role: 'user',
                content: (courseContext ? `${courseContext}\n` : '') +
                    `以下 ${doubtQuestions.length} 道存疑题需要独立复核确认，请逐题分析并严格输出 JSON：\n${JSON.stringify(doubtQuestions)}`,
            },
        ];
    };

    const maxTries = useVisionNow ? 2 : 1;
    const sendEffortOnly = !useThinking && deepseekConfig?.enableThinking !== false && /minimax/i.test(reviewerModel);
    let lastErr = null;
    for (let t = 0; t < maxTries; t++) {
        try {
            const res = await dsCallQuizOnce({
                apiUrl,
                apiKey,
                model: reviewerModel,
                fetchImpl,
                messages: buildMsgs(useVisionNow),
                useThinking,
                sendEffortOnly,
                effort: 'medium',
                temperature: 0.15,
                maxTokens: 7000,
                timeoutMs: 120000,
            });
            const rawAnswers = Array.isArray(res.parsed?.answers) ? res.parsed.answers : [];
            const byId = new Map();
            for (let qi = 0; qi < doubtQuestions.length; qi++) {
                const q = doubtQuestions[qi];
                let rawItem = rawAnswers.find((a) => Number(a?.id) === q.id);
                if (!rawItem && rawAnswers.length === doubtQuestions.length) {
                    rawItem = rawAnswers[qi];
                }
                const valid = dsValidateSingleEscalationItem(rawItem, q);
                if (valid) byId.set(q.id, valid);
            }
            return {
                model: res.model || reviewerModel,
                usage: res.usage || null,
                usedVision: useVisionNow,
                answersById: byId,
            };
        } catch (err) {
            lastErr = err;
            const msg = String(err?.message || err || '');
            if (useVisionNow && /HTTP 400/i.test(msg) && /image|vision|multimodal|media|content.*array|unsupported.*type/i.test(msg)) {
                onLog('warn', `复核模型 ${reviewerModel} 不支持图文输入，自动降级为纯文本复核`);
                useVisionNow = false;
                continue;
            }
            throw err;
        }
    }
    throw lastErr || new Error(`复核模型 ${reviewerModel} 未返回结果`);
}

async function dsEscalateExamDoubtBatch({
    questions,
    primaryResult,
    escalationModels,
    includeSubjective,
    primaryModel,
    deepseekConfig,
    apiUrl,
    apiKey,
    questionImages,
    hasEncryptedFont,
    courseContext,
    fetchImpl,
    onLog,
}) {
    const effectiveList = Array.isArray(primaryResult?.effectiveQuestions) && primaryResult.effectiveQuestions.length === questions.length
        ? primaryResult.effectiveQuestions
        : questions;
    const answers = Array.isArray(primaryResult?.answers) ? primaryResult.answers.map((a) => (a ? { ...a } : null)) : [];
    const questionMeta = Array.isArray(primaryResult?.questionMeta) ? primaryResult.questionMeta.map((m) => (m ? { ...m } : null)) : [];
    const totalUsage = {
        prompt_tokens: Number(primaryResult?.usage?.prompt_tokens || 0),
        completion_tokens: Number(primaryResult?.usage?.completion_tokens || 0),
        total_tokens: Number(primaryResult?.usage?.total_tokens || 0),
    };
    const stageUsages = [];
    if (primaryResult?.usage || primaryResult?.model) {
        stageUsages.push({
            stage: 'primary',
            model: primaryResult?.model || primaryModel,
            questionCount: questions.length,
            usedVision: Boolean(primaryResult?.usedVision),
            usage: primaryResult?.usage || null,
        });
    }

    const doubtQuestions = [];
    const doubtPrimaryInfo = new Map();
    for (let i = 0; i < questions.length; i++) {
        const q = effectiveList[i] || questions[i];
        const meta = questionMeta[i] || {};
        const primaryAns = answers.find((a) => Number(a?.id) === q.id) || null;
        const isSubj = meta.tier === 'subjective' || SUBJECTIVE_QUIZ_TYPES.has(q.type);
        const isDoubt = meta.tier === 'error'
            || meta.tier === 'arbitrated'
            || meta.tier === 'majority'
            || (includeSubjective && isSubj);
        if (!isDoubt) continue;
        doubtQuestions.push(q);
        doubtPrimaryInfo.set(q.id, {
            origIndex: i,
            origQuestion: questions[i],
            effectiveQuestion: q,
            primaryAns,
            primaryMeta: meta,
        });
    }

    if (!doubtQuestions.length) {
        onLog('info', `初选（${primaryResult?.model || primaryModel}）全一致：${questions.length} 题无需额外调用 ${escalationModels.join(' → ')}`);
        return {
            answers: answers.filter(Boolean),
            questionMeta,
            model: primaryResult?.model || primaryModel,
            usage: totalUsage,
            usedVision: Boolean(primaryResult?.usedVision),
            stageUsages,
            doubtSummary: { total: questions.length, doubtCount: 0, overturnedCount: 0, rescuedCount: 0, unresolvedCount: 0 },
        };
    }

    onLog(
        'info',
        `初选完成（${questions.length - doubtQuestions.length} 题 3:0 一致跳过），${doubtQuestions.length} 道存疑题依次进入复核：${escalationModels.join(' → ')}`,
    );

    const reviewerResults = [];
    for (const rModel of escalationModels) {
        try {
            const rRes = await dsRunDoubtReviewerModel({
                reviewerModel: rModel,
                doubtQuestions,
                apiUrl,
                apiKey,
                deepseekConfig,
                questionImages,
                hasEncryptedFont,
                courseContext,
                fetchImpl,
                onLog,
            });
            dsAddUsage(totalUsage, rRes.usage);
            stageUsages.push({
                stage: 'escalation',
                model: rRes.model || rModel,
                questionCount: doubtQuestions.length,
                usedVision: Boolean(rRes.usedVision),
                usage: rRes.usage || null,
            });
            reviewerResults.push({ requestedModel: rModel, ...rRes });
            onLog('info', `存疑复核 [${rModel}] 完成：返回 ${rRes.answersById.size}/${doubtQuestions.length} 题有效意见`);
        } catch (err) {
            onLog('warn', `存疑复核 [${rModel}] 调用失败（${err?.message || err}），继续保留已获复核结果`);
            reviewerResults.push({ requestedModel: rModel, model: rModel, usage: null, usedVision: false, answersById: new Map(), error: String(err?.message || err) });
        }
    }

    let overturnedCount = 0;
    let rescuedCount = 0;
    let unresolvedCount = 0;

    for (const q of doubtQuestions) {
        const info = doubtPrimaryInfo.get(q.id);
        const idx = info.origIndex;
        const primaryMeta = info.primaryMeta || {};
        const primaryAns = info.primaryAns;
        const primaryValid = primaryMeta.tier !== 'error' && primaryAns
            ? dsValidateSingleEscalationItem({ ...primaryAns, analysis: primaryMeta.analysis || '' }, info.effectiveQuestion)
            : null;
        const primaryBrief = primaryValid ? formatAnswerBrief(primaryValid, 40) : '异常';
        const chainParts = [`${primaryModel}(${primaryBrief})`];

        const modelOpinions = [];
        if (primaryValid) {
            modelOpinions.push({
                source: primaryModel,
                ans: primaryValid,
                key: dsAnswerIdentityKey(primaryValid, info.effectiveQuestion.type),
                analysis: primaryMeta.analysis || '',
            });
        }
        for (const rRes of reviewerResults) {
            const picked = rRes.answersById.get(q.id) || null;
            chainParts.push(`${rRes.requestedModel}(${picked ? formatAnswerBrief(picked, 40) : '未返回'})`);
            if (picked) {
                modelOpinions.push({
                    source: rRes.requestedModel,
                    ans: picked,
                    key: dsAnswerIdentityKey(picked, info.effectiveQuestion.type),
                    analysis: picked.analysis || '',
                });
            }
        }
        const reviewChain = chainParts.join(' → ');

        const existingSlotIdx = answers.findIndex((a) => Number(a?.id) === q.id);
        const upsertAnswer = (pickedAns) => {
            const cleanSlot = { id: q.id };
            if (pickedAns.letters) cleanSlot.letters = pickedAns.letters;
            if (pickedAns.blanks) cleanSlot.blanks = pickedAns.blanks;
            if (pickedAns.text) cleanSlot.text = pickedAns.text;
            if (existingSlotIdx >= 0) answers[existingSlotIdx] = cleanSlot;
            else answers.push(cleanSlot);
        };

        if (modelOpinions.length === 0) {
            unresolvedCount++;
            questionMeta[idx] = {
                ...primaryMeta,
                id: q.id,
                tier: 'error',
                reviewChain,
                escalated: true,
                stillDisputed: true,
                voteSummary: `初选及 ${escalationModels.join('/')} 均失败`,
            };
            continue;
        }

        if (SUBJECTIVE_QUIZ_TYPES.has(info.effectiveQuestion.type)) {
            const candMap = new Map();
            for (const op of modelOpinions) {
                const brief = formatAnswerBrief(op.ans, 100);
                const prev = candMap.get(op.key) || { answer: brief, votes: 0, analyses: [], text: op.ans.text };
                prev.votes++;
                prev.analyses.push(`[${op.source}] ${op.analysis || brief}`);
                candMap.set(op.key, prev);
            }
            const revOps = reviewerResults.map((r) => r.answersById.get(q.id)).filter(Boolean);
            const chosen = revOps[revOps.length - 1] || modelOpinions[modelOpinions.length - 1].ans;
            upsertAnswer(chosen);
            const subjSources = modelOpinions.map((o) => o.source);
            questionMeta[idx] = {
                ...primaryMeta,
                id: q.id,
                tier: 'subjective',
                analysis: chosen.analysis || primaryMeta.analysis || '',
                voteSummary: revOps.length > 0
                    ? `主观题（${subjSources.join(' + ')} 复核定稿）`
                    : (primaryMeta.voteSummary || '主观题'),
                candidates: Array.from(candMap.values()).map((c) => ({ answer: c.answer, votes: c.votes, analysis: c.analyses[0] || '' })),
                reviewChain,
                escalated: true,
                overturned: Boolean(primaryValid && dsAnswerIdentityKey(chosen, info.effectiveQuestion.type) !== dsAnswerIdentityKey(primaryValid, info.effectiveQuestion.type)),
            };
            continue;
        }

        // 客观题 & 填空题：按模型投票汇总（每模型 1 票；同票优先后者高阶复核模型）
        const buckets = new Map();
        for (let mIdx = 0; mIdx < modelOpinions.length; mIdx++) {
            const op = modelOpinions[mIdx];
            const prev = buckets.get(op.key) || {
                key: op.key,
                ans: op.ans,
                count: 0,
                sources: [],
                analyses: [],
                lastIdx: -1,
            };
            prev.count++;
            prev.lastIdx = mIdx;
            prev.sources.push(op.source);
            if (op.analysis) prev.analyses.push(`[${op.source}] ${op.analysis}`);
            buckets.set(op.key, prev);
        }
        const ranked = Array.from(buckets.values()).sort((a, b) => (b.count - a.count) || (b.lastIdx - a.lastIdx));
        const winner = ranked[0];
        const isThreeWayTie = ranked.length >= 2 && ranked[0].count === 1 && modelOpinions.length >= 2;
        const allAgree = ranked.length === 1 && modelOpinions.length >= 2;
        const majorityWin = winner.count >= 2 && (!ranked[1] || winner.count > ranked[1].count);

        const primaryKey = primaryValid ? dsAnswerIdentityKey(primaryValid, info.effectiveQuestion.type) : '';
        const isOverturned = Boolean(primaryValid && winner.key !== primaryKey);
        const isRescued = Boolean(!primaryValid && winner.ans);
        if (isRescued) rescuedCount++;
        else if (isOverturned) overturnedCount++;

        upsertAnswer(winner.ans);
        const mergedCandidates = ranked.map((r) => ({
            answer: formatAnswerBrief(r.ans, 80),
            votes: r.count,
            analysis: r.analyses[0] || `来自 ${r.sources.join('、')}`,
        }));

        let nextTier = 'majority';
        let voteSummary = '';
        if (allAgree && modelOpinions.length >= 3) {
            nextTier = 'unanimous';
            voteSummary = `3模型复核一致 (${winner.sources.length}:0)`;
        } else if (isRescued && winner.count >= 2) {
            nextTier = 'majority';
            voteSummary = `${winner.sources.join(' + ')} 救回一致`;
        } else if (isRescued) {
            nextTier = 'majority';
            voteSummary = `${winner.sources[0]} 单模救回（建议核对）`;
        } else if (majorityWin) {
            nextTier = 'majority';
            voteSummary = isOverturned
                ? `${winner.sources.join(' + ')} 复核改判 (${winner.count}:${modelOpinions.length - winner.count})`
                : `${winner.sources.join(' + ')} 复核确认 (${winner.count}:${modelOpinions.length - winner.count})`;
        } else if (isThreeWayTie) {
            nextTier = 'arbitrated';
            voteSummary = `${ranked.map((r) => r.count).join(':')} 跨模型分歧（取 ${winner.sources[0]}）`;
        }

        questionMeta[idx] = {
            ...primaryMeta,
            id: q.id,
            tier: nextTier,
            analysis: winner.analyses[0] || primaryMeta.analysis || '',
            voteSummary,
            candidates: mergedCandidates,
            reviewChain,
            escalated: true,
            overturned: isOverturned,
            stillDisputed: isThreeWayTie,
        };
    }

    const validModelsUsed = [primaryResult?.model || primaryModel];
    for (const r of reviewerResults) {
        if (r.answersById.size > 0 && !validModelsUsed.includes(r.model || r.requestedModel)) {
            validModelsUsed.push(r.model || r.requestedModel);
        }
    }
    onLog(
        'success',
        `存疑复核汇总：共 ${doubtQuestions.length} 题进入接力` +
        (overturnedCount ? `，改判 ${overturnedCount} 题` : '') +
        (rescuedCount ? `，救回 ${rescuedCount} 题` : '') +
        (unresolvedCount ? `，仍异常 ${unresolvedCount} 题` : ''),
    );

    return {
        answers: answers.filter(Boolean),
        questionMeta,
        model: validModelsUsed.join(' + '),
        usage: totalUsage,
        usedVision: Boolean(primaryResult?.usedVision || reviewerResults.some((r) => r.usedVision)),
        stageUsages,
        doubtSummary: {
            total: questions.length,
            doubtCount: doubtQuestions.length,
            overturnedCount,
            rescuedCount,
            unresolvedCount,
        },
    };
}

export async function requestDeepSeekAnswers(questions, deepseekConfig, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
    const apiKey = String(deepseekConfig?.apiKey || '').trim();
    if (!apiKey) {
        throw new Error('未配置 DeepSeek API Key，请先在设置中填写 API Key');
    }
    const invalidReason = validateQuizQuestions(questions);
    if (invalidReason) {
        throw new Error(`题目校验未通过：${invalidReason}`);
    }

    const apiUrl = buildChatCompletionsUrl(deepseekConfig?.baseUrl);
    const model = String(deepseekConfig?.model || 'deepseek-v4.1-flash').trim() || 'deepseek-v4.1-flash';
    const useThinking = deepseekConfig?.enableThinking !== false && /flash|reasoner|r1/i.test(model);
    const questionImages = options.questionImages || null;
    const hasEncryptedFont = Boolean(options.hasEncryptedFont);
    const hasVisionImages = Boolean(
        questionImages && (
            (questionImages instanceof Map && questionImages.size > 0) ||
            (!(questionImages instanceof Map) && Object.keys(questionImages).length > 0)
        ),
    );

    const courseContext = String(options.courseContext || '').trim();
    const isExamMode = Boolean(options.examMode);
    const isVideoQuiz = !isExamMode && Boolean(options.isVideoQuiz);
    const accuracyMode = isExamMode
        ? 'high'
        : (deepseekConfig?.quizAccuracyMode === 'high' ? 'high' : 'standard');
    const escalationModels = isExamMode && Array.isArray(deepseekConfig?.examDoubtReviewModels)
        ? deepseekConfig.examDoubtReviewModels.map((m) => String(m || '').trim()).filter((m) => m && m !== model)
        : [];
    const includeSubjective = deepseekConfig?.examDoubtIncludeSubjective !== false;

    const runPrimaryStage = async () => {
        if (accuracyMode === 'high' && !isVideoQuiz) {
            const consensusRes = await dsRunHighAccuracyConsensus({
                questions,
                deepseekConfig,
                options,
                apiUrl,
                apiKey,
                model,
                useThinking,
                hasVisionImages,
                hasEncryptedFont,
                courseContext,
                fetchImpl,
                onLog,
            });
            if (consensusRes) {
                return consensusRes;
            }
            onLog('warn', '多路复核未全部返回有效结果，自动回退单次作答重试...');
        }
        const textMessages = [
            { role: 'system', content: QUIZ_SYSTEM_PROMPT },
            {
                role: 'user',
                content: courseContext
                    ? `${courseContext}\n题目列表：${JSON.stringify(questions)}`
                    : JSON.stringify(questions),
            },
        ];
        const visionMessages = hasVisionImages
            ? [
                { role: 'system', content: VISION_QUIZ_SYSTEM_PROMPT },
                { role: 'user', content: buildVisionUserContent(questions, questionImages, hasEncryptedFont, courseContext) },
            ]
            : null;

        let useVisionNow = Boolean(visionMessages);
        let useThinkingNow = useThinking;
        let jsonFormatNow = true;
        const maxAttempts = 3;

        let lastProblem = '';
        for (let index = 0; index < maxAttempts; index++) {
            const effort = isVideoQuiz ? 'low' : 'medium';
            const extra = useThinkingNow
                ? { thinking: { type: 'enabled' }, reasoning_effort: effort, max_tokens: 8000 }
                : { max_tokens: 8000 };
            const body = {
                model,
                stream: false,
                ...extra,
                messages: useVisionNow ? visionMessages : textMessages,
            };
            if (jsonFormatNow) {
                body.response_format = { type: 'json_object' };
            }

            let response;
            try {
                response = await fetchImpl(apiUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${apiKey}`,
                    },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(120000),
                });
            } catch (netErr) {
                lastProblem = `请求 DeepSeek 网络异常：${netErr?.message || netErr}`;
                if (index + 1 < maxAttempts) {
                    onLog('warn', `${lastProblem}，正在自动重试一次...`);
                    continue;
                }
                throw new Error(lastProblem);
            }

            const data = await response.json().catch(() => null);
            if (!response.ok) {
                const detail = data?.error?.message || data?.error || data?.message || '';
                const detailStr = String(detail);
                const isUnsupportedVision = response.status === 400 && useVisionNow &&
                    /image|vision|multimodal|media|content.*array|unsupported.*type/i.test(detailStr);
                if (isUnsupportedVision && index + 1 < maxAttempts) {
                    onLog('warn', `模型 ${model} 不支持图文输入，自动降级为纯文本模式重试`);
                    useVisionNow = false;
                    continue;
                }
                if (response.status === 400 && jsonFormatNow && /response_format|json_object|structured|unsupported|invalid/i.test(detailStr)) {
                    jsonFormatNow = false;
                    continue;
                }
                const isUnsupportedParam = response.status === 400 && useThinkingNow &&
                    /thinking|reasoning_effort|unknown|invalid|unsupported/i.test(detailStr);
                if (isUnsupportedParam && index + 1 < maxAttempts) {
                    onLog('warn', `模型 ${model} 不支持 thinking 参数，自动降级为标准 JSON 模式重试`);
                    useThinkingNow = false;
                    continue;
                }
                if ((response.status === 429 || response.status >= 500) && index + 1 < maxAttempts) {
                    lastProblem = `DeepSeek API 临时错误 HTTP ${response.status}${detail ? `：${detail}` : ''}`;
                    onLog('warn', `${lastProblem}，正在自动重试一次...`);
                    continue;
                }
                throw new Error(`DeepSeek API 返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`);
            }

            const choice = data?.choices?.[0];
            const reason = choice?.finish_reason;
            if (reason === 'length') {
                lastProblem = `DeepSeek 输出达到长度上限（已生成 ${data.usage?.completion_tokens ?? '未知'} tokens）`;
            } else if (reason !== 'stop') {
                throw new Error(`DeepSeek 未正常结束（finish_reason=${reason ?? '缺失'}）`);
            } else {
                const parsed = extractJsonContent(choice?.message?.content);
                if (parsed && Array.isArray(parsed.answers) && parsed.answers.length === questions.length) {
                    const normalized = dsNormalizeRawAnswers(parsed.answers, questions, false);
                    if (!dsValidateNormalizedAnswers(normalized, questions)) {
                        lastProblem = 'DeepSeek 返回答案格式校验未通过';
                    } else {
                        const withAnalysis = dsNormalizeRawAnswers(parsed.answers, questions, true);
                        const questionMeta = normalized.map((ans, idx) => {
                            const q = questions[ans.id - 1] || questions[idx];
                            const isSubj = Boolean(q && SUBJECTIVE_QUIZ_TYPES.has(q.type));
                            const tier = isSubj ? 'subjective' : (isExamMode ? 'majority' : 'unanimous');
                            const brief = formatAnswerBrief(ans, 120);
                            return {
                                id: ans.id,
                                tier,
                                analysis: withAnalysis[idx]?.analysis || '',
                                voteSummary: isSubj
                                    ? (isExamMode ? '主观题（单路回退）' : '主观题')
                                    : (isExamMode ? '单路回退（建议核对）' : '单次作答'),
                                candidates: brief ? [{ answer: brief, votes: 1, analysis: withAnalysis[idx]?.analysis || '' }] : [],
                                arbitrated: false,
                                transcribedQuestion: q?.question || '',
                            };
                        });
                        return {
                            answers: normalized,
                            questionMeta,
                            model: data?.model || model,
                            usage: data?.usage || null,
                            usedVision: useVisionNow,
                        };
                    }
                } else {
                    lastProblem = 'DeepSeek 返回空内容或 JSON 格式不完整';
                }
            }

            if (index + 1 < maxAttempts) {
                onLog('warn', `${lastProblem}，正在自动重试一次...`);
                if (useThinkingNow) useThinkingNow = false;
            }
        }

        throw new Error(`${lastProblem}；重试后仍未获得完整答案，已中止且未提交题目`);
    };

    if (!isExamMode || escalationModels.length === 0) {
        return await runPrimaryStage();
    }

    let primaryResult = null;
    let primaryErr = null;
    try {
        primaryResult = await runPrimaryStage();
    } catch (err) {
        primaryErr = err;
        onLog('warn', `初选（${model}）整体异常（${err?.message || err}），全部题目进入接力复核：${escalationModels.join(' → ')}`);
        primaryResult = {
            answers: [],
            questionMeta: questions.map((q) => ({
                id: q.id,
                tier: 'error',
                analysis: '',
                voteSummary: '初选失败',
                candidates: [],
                arbitrated: false,
                transcribedQuestion: q.question || '',
            })),
            model,
            usage: null,
            usedVision: false,
        };
    }

    const escalated = await dsEscalateExamDoubtBatch({
        questions,
        primaryResult,
        escalationModels,
        includeSubjective,
        primaryModel: model,
        deepseekConfig,
        apiUrl,
        apiKey,
        questionImages,
        hasEncryptedFont,
        courseContext,
        fetchImpl,
        onLog,
    });
    if (primaryErr && (!Array.isArray(escalated.answers) || escalated.answers.length === 0)) {
        throw primaryErr;
    }
    return escalated;
}

export async function testDeepSeekConnection(deepseekConfig, fetchImpl = fetch) {
    const apiKey = String(deepseekConfig?.apiKey || '').trim();
    if (!apiKey) throw new Error('API Key 为空');
    const apiUrl = buildChatCompletionsUrl(deepseekConfig?.baseUrl);
    const model = String(deepseekConfig?.model || 'deepseek-v4.1-flash').trim() || 'deepseek-v4.1-flash';

    const startedAt = Date.now();
    const response = await fetchImpl(apiUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            stream: false,
            max_tokens: 32,
            messages: [
                { role: 'user', content: '请只回复 OK' },
            ],
        }),
        signal: AbortSignal.timeout(20000),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok) {
        const detail = data?.error?.message || data?.error || data?.message || '';
        throw new Error(`HTTP ${response.status}${detail ? `：${detail}` : ''}`);
    }

    return {
        ok: true,
        model: data?.model || model,
        latencyMs: Date.now() - startedAt,
        reply: String(data?.choices?.[0]?.message?.content || '').trim().slice(0, 40),
    };
}

// 逐项校验复审返回的单题答案；不合规返回 null（调用方置为 undefined 并跳过该题）
function dsCheckReviewedAnswer(item, q) {
    if (!q) return null;
    if (OBJECTIVE_QUIZ_TYPES.has(q.type)) {
        const letters = item?.letters || [];
        if (!letters.length) return null;
        if (new Set(letters).size !== letters.length) return null;
        if (!MULTI_QUIZ_TYPES.has(q.type) && letters.length !== 1) return null;
        const validSet = new Set((q.options || []).map((o) => o.letter));
        if (validSet.size > 0 && letters.some((l) => !validSet.has(l))) return null;
        return { id: item.id, letters };
    }
    if (BLANK_QUIZ_TYPES.has(q.type)) {
        if (!Array.isArray(item?.blanks) || item.blanks.length !== q.blankCount) return null;
        return { id: item.id, blanks: item.blanks };
    }
    if (!item?.text || !item.text.trim()) return null;
    return { id: item.id, text: item.text };
}

async function dsRunReviewModel(questions, firstAnswers, deepseekConfig, options = {}) {
    const apiUrl = buildChatCompletionsUrl(deepseekConfig?.baseUrl);
    const model = String(deepseekConfig?.model || 'deepseek-v4.1-flash').trim() || 'deepseek-v4.1-flash';
    const fetchImpl = options.fetchImpl || fetch;
    const useThinking = deepseekConfig?.enableThinking !== false && /flash|reasoner|r1/i.test(model);
    const res = await dsCallQuizOnce({
        apiUrl,
        apiKey: options.apiKey,
        model,
        fetchImpl,
        messages: [
            { role: 'system', content: EXAM_REVIEW_SYSTEM_PROMPT },
            { role: 'user', content: '题目：' + JSON.stringify(questions) + '\n\n首轮答案：' + JSON.stringify(firstAnswers) },
        ],
        useThinking,
        effort: 'low',
        maxTokens: 8000,
        timeoutMs: 120000,
    });
    return res;
}

export async function requestDeepSeekReview(questions, firstAnswers, deepseekConfig, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
    const apiKey = String(deepseekConfig?.apiKey || '').trim();
    if (!apiKey) {
        throw new Error('未配置 DeepSeek API Key，请先在设置中填写 API Key');
    }
    const invalidReason = validateQuizQuestions(questions);
    if (invalidReason) {
        throw new Error(`题目校验未通过：${invalidReason}`);
    }

    const total = questions.length;
    const answers = new Array(total).fill(undefined);
    let modelName = String(deepseekConfig?.model || 'deepseek-v4.1-flash').trim() || 'deepseek-v4.1-flash';
    const totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let lastProblem = '';

    for (let attempt = 0; attempt < 2; attempt++) {
        answers.fill(undefined);
        let rawResult;
        try {
            rawResult = await dsRunReviewModel(questions, firstAnswers, deepseekConfig, { fetchImpl, apiKey });
        } catch (err) {
            lastProblem = err?.message || String(err);
            if (attempt === 0) {
                onLog('warn', `复审请求失败（${lastProblem}），正在重试一次...`);
                continue;
            }
            throw err;
        }
        modelName = rawResult.model || modelName;
        dsAddUsage(totalUsage, rawResult.usage);
        const rawAnswers = rawResult?.parsed?.answers;
        if (!Array.isArray(rawAnswers) || rawAnswers.length === 0) {
            lastProblem = '复审答案格式无效';
            continue;
        }
        const normalized = dsNormalizeRawAnswers(rawAnswers, questions, false);
        const seen = new Set();
        for (const item of normalized) {
            if (!Number.isInteger(item?.id) || item.id < 1 || item.id > total || seen.has(item.id)) continue;
            const checked = dsCheckReviewedAnswer(item, questions[item.id - 1]);
            if (!checked) continue;
            seen.add(item.id);
            answers[item.id - 1] = checked;
        }
        if (!seen.size) {
            lastProblem = '复审答案格式无效';
            continue;
        }
        const rawDisagreements = Array.isArray(rawResult?.parsed?.disagreements) ? rawResult.parsed.disagreements : [];
        const disagreementSeen = new Set();
        const disagreements = [];
        for (const entry of rawDisagreements) {
            const id = Number(entry?.id);
            if (!Number.isInteger(id) || id < 1 || id > total) continue;
            if (!seen.has(id) || disagreementSeen.has(id)) continue;
            disagreementSeen.add(id);
            disagreements.push({ id, reason: String(entry?.reason || '').trim().slice(0, 200) });
        }
        return { answers, model: modelName, disagreements, usage: totalUsage };
    }

    throw new Error(`${lastProblem || '复审答案格式无效'}`);
}

// ==================== 考试附件题生成与视觉自检 ====================

export function resolveExamAttachmentModel(deepseekConfig) {
    const explicit = String(deepseekConfig?.examAttachmentModel || '').trim();
    if (explicit) return explicit;
    const doubtList = Array.isArray(deepseekConfig?.examDoubtReviewModels)
        ? deepseekConfig.examDoubtReviewModels.map((m) => String(m || '').trim()).filter(Boolean)
        : [];
    if (doubtList.length > 0) return doubtList[0];
    return String(deepseekConfig?.model || 'deepseek-v4.1-flash').trim() || 'deepseek-v4.1-flash';
}

const EXAM_ATTACHMENT_SYSTEM_PROMPT = `你是高校考试附件作答专家，负责根据题干、配图、老师提供的模板素材与格式要求，判断是否真的需要上传附件，并产出结构化的可程序化生成规格 JSON。
你必须只返回一个合法 JSON 对象，不要输出任何额外解释或 Markdown 围栏外文字。

JSON 顶层结构：
{
  "requiresUpload": true,
  "needsManual": false,
  "manualReason": "",
  "complexity": "low",
  "companionText": "若页面同时有文本框，可填简短配套文字说明；无则留空",
  "format": "dwg|dxf|docx|xlsx|pdf|png|jpg|py|c|cpp|java|js|html|zip|txt",
  "filename": "规范的文件名（含扩展名）",
  "summary": "简明概括生成的文件内容（不超过 80 字）",
  "spec": { ... }
}

判定与格式规范：
1. 双重判定防误伤：如果题目带有文字编辑框（hasTextField=true），且题干只是普通简答/论述/计算题、并未要求上传文件/图纸/文档/表格/代码包/拍照图片，必须返回 "requiresUpload": false，并在 companionText 中直接给出完整文字答案。
2. 复杂度评估：如果是极其复杂的三维建模、数十项公差配合的复杂装配图、必须使用专有软件工程文件（如 .psd/.sldprt/.max/.pbix）或无法程序化生成的实拍照片/手写签名，请设 "needsManual": true、"complexity": "high"，并在 manualReason 中说明原因（可同时提供参考思路在 summary 中）。
3. 各格式 spec 严格约定：
   - CAD（format 为 "dwg" 或 "dxf"）：
     spec = {
       "title": "图纸名称",
       "layers": [{ "name": "OUTLINE", "color": 7, "linetype": "CONTINUOUS" }, { "name": "CENTER", "color": 1, "linetype": "CENTER" }, { "name": "DIMENSION", "color": 5, "linetype": "CONTINUOUS" }],
       "entities": [
         { "type": "line", "x1": 0, "y1": 0, "x2": 100, "y2": 0, "layer": "OUTLINE" },
         { "type": "rect", "x": 0, "y": 0, "width": 100, "height": 60, "layer": "OUTLINE" },
         { "type": "circle", "cx": 50, "cy": 30, "r": 15, "layer": "OUTLINE" },
         { "type": "arc", "cx": 50, "cy": 30, "r": 20, "startAngle": 0, "endAngle": 180, "layer": "OUTLINE" },
         { "type": "polyline", "points": [[0,0],[40,0],[40,20]], "closed": true, "layer": "OUTLINE" },
         { "type": "text", "x": 10, "y": -10, "text": "主视图", "height": 4, "layer": "TEXT" },
         { "type": "dimension", "x1": 0, "y1": 0, "x2": 100, "y2": 0, "orientation": "horizontal", "offset": -12, "text": "100", "layer": "DIMENSION" }
       ]
     }
     坐标单位统一毫米，Y 轴向上；请保证几何尺寸严格按题干与配图标注闭合、中心线和关键尺寸标注完整。
   - Word（format 为 "docx"）或 PDF（format 为 "pdf"）：
     spec = {
       "title": "报告/作业标题",
       "sections": [
         { "heading": "一、标题", "level": 1, "paragraphs": ["段落1"], "bullets": ["要点1"], "code": "", "table": { "headers": ["列1","列2"], "rows": [["a","b"]] } }
       ]
     }
   - Excel（format 为 "xlsx"）：
     spec = {
       "sheets": [
         { "name": "Sheet1", "rows": [["项目","数值","合计"], ["A", 10, "=B2*2"], ["总计", "=SUM(B2:B2)", "=SUM(C2:C2)"]] }
       ]
     }
     数值尽量用纯数字，汇总/均值/条件统计使用真实 Excel 公式（以 "=" 开头）。
   - 图表/流程图/公式推导图（format 为 "png" 或 "jpg"）：
     spec = {
       "title": "图表标题",
       "width": 900,
       "height": 620,
       "svg": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"860\\" height=\\"560\\" viewBox=\\"0 0 860 560\\">...</svg>"
     }
     或提供清晰排版的 spec.html（白底黑字、清晰坐标/箭头/公式）。
   - 代码或压缩包（format 为 "py"/"c"/"cpp"/"java"/"js"/"html"/"txt"/"zip"）：
     spec = {
       "files": [{ "name": "main.py", "content": "完整可运行代码" }]
     }
     多文件工程请把 format 设为 "zip" 并给出每个文件的相对路径与完整源码。`;

const EXAM_ATTACHMENT_VISUAL_CHECK_PROMPT = `你是高校工程制图与图表质检专家。你将收到一道考试附件题的题干（以及可能附带的原始参考图）和我们程序生成的附件预览图。
请严格比对生成结果是否符合题干要求（几何轮廓是否闭合、尺寸标注是否准确无重叠、文字/图表是否清晰完整、比例是否严重失真）。
请只返回一个合法 JSON 对象：
{
  "pass": true,
  "needsManual": false,
  "issues": "存在的问题摘要（通过时留空或写“图面清晰、尺寸与题意一致”）",
  "fixPrompt": "若 pass=false 且可程序修正，给出具体坐标/元素修改建议；若超出程序绘制能力，设 needsManual=true"
}`;

async function dsCallStructuredJson({
    apiUrl,
    apiKey,
    model,
    messages,
    fetchImpl = fetch,
    maxTokens = 8000,
    timeoutMs = 120000,
    temperature = 0.2,
    useThinking = false,
}) {
    const isNonDeepSeek = !/deepseek/i.test(model);
    let thinkNow = Boolean(useThinking) && !isNonDeepSeek;
    let effortOnlyNow = Boolean(useThinking) && isNonDeepSeek;

    for (let attempt = 0; attempt < 2; attempt++) {
        const body = {
            model,
            stream: false,
            temperature,
            max_tokens: maxTokens,
            messages,
        };
        if (effortOnlyNow) {
            body.reasoning_effort = 'medium';
        } else if (thinkNow) {
            body.thinking = { type: 'enabled' };
            body.reasoning_effort = 'medium';
        }
        let response;
        try {
            response = await fetchImpl(apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${apiKey}`,
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (err) {
            if (attempt === 0) {
                thinkNow = false;
                effortOnlyNow = false;
                continue;
            }
            throw err;
        }
        const data = await response.json().catch(() => null);
        if (!response.ok) {
            const detail = data?.error?.message || data?.error || data?.message || '';
            if (attempt === 0 && (thinkNow || effortOnlyNow) && /thinking|reasoning|unsupported|unknown|invalid/i.test(String(detail))) {
                thinkNow = false;
                effortOnlyNow = false;
                continue;
            }
            throw new Error(`HTTP ${response.status}${detail ? `：${detail}` : ''}`);
        }
        const choice = data?.choices?.[0];
        const parsed = extractJsonContent(choice?.message?.content);
        if (parsed && typeof parsed === 'object') {
            return { parsed, model: data?.model || model, usage: data?.usage || null };
        }
        if (attempt === 0) continue;
        throw new Error('附件生成模型未返回有效 JSON');
    }
    throw new Error('附件生成调用失败');
}

export async function requestExamAttachmentGeneration(questionInfo, deepseekConfig, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    const apiKey = String(deepseekConfig?.apiKey || '').trim();
    if (!apiKey) {
        throw new Error('未配置 DeepSeek API Key，请先在设置中填写 API Key');
    }
    const apiUrl = buildChatCompletionsUrl(deepseekConfig?.baseUrl);
    const model = String(options.model || resolveExamAttachmentModel(deepseekConfig)).trim();
    const useThinking = deepseekConfig?.enableThinking !== false && /flash|reasoner|r1/i.test(model);

    const promptObj = {
        type: questionInfo?.type || '操作题',
        question: String(questionInfo?.question || '').slice(0, 3000),
        hasTextField: Boolean(questionInfo?.hasTextField),
        hasUploadControl: questionInfo?.hasUploadControl !== false,
        acceptExts: Array.isArray(questionInfo?.acceptExts) ? questionInfo.acceptExts : [],
        uploadHints: String(questionInfo?.uploadHints || ''),
        courseContext: String(options.courseContext || ''),
    };
    if (questionInfo?.materialsText) {
        promptObj.teacherMaterials = String(questionInfo.materialsText).slice(0, 12000);
    }
    if (options.userInstruction) {
        promptObj.userInstruction = String(options.userInstruction).slice(0, 1000);
    }
    if (options.visualFeedback) {
        promptObj.visualSelfCheckFeedback = String(options.visualFeedback).slice(0, 1000);
    }
    if (options.previousSpec) {
        promptObj.previousSpec = options.previousSpec;
    }

    const stemImages = Array.isArray(options.stemImageDataUrls)
        ? options.stemImageDataUrls.filter((u) => typeof u === 'string' && u.startsWith('data:image/'))
        : [];

    let userContent;
    if (stemImages.length > 0) {
        userContent = [
            { type: 'text', text: `请根据以下考试题干、素材与配图，判断是否需要上传附件并生成结构化 JSON：\n${JSON.stringify(promptObj)}` },
            ...stemImages.slice(0, 3).map((url) => ({ type: 'image_url', image_url: { url } })),
        ];
    } else {
        userContent = `请根据以下考试题干与素材，判断是否需要上传附件并生成结构化 JSON：\n${JSON.stringify(promptObj)}`;
    }

    let result;
    try {
        result = await dsCallStructuredJson({
            apiUrl,
            apiKey,
            model,
            messages: [
                { role: 'system', content: EXAM_ATTACHMENT_SYSTEM_PROMPT },
                { role: 'user', content: userContent },
            ],
            fetchImpl,
            maxTokens: 10000,
            timeoutMs: 150000,
            temperature: 0.2,
            useThinking,
        });
    } catch (err) {
        // 若视觉模型不支持图文，自动回退纯文本再试一次
        if (stemImages.length > 0 && /vision|image|multimodal|unsupported|media/i.test(String(err?.message || ''))) {
            result = await dsCallStructuredJson({
                apiUrl,
                apiKey,
                model,
                messages: [
                    { role: 'system', content: EXAM_ATTACHMENT_SYSTEM_PROMPT },
                    { role: 'user', content: `请根据以下考试题干与素材，判断是否需要上传附件并生成结构化 JSON：\n${JSON.stringify(promptObj)}` },
                ],
                fetchImpl,
                maxTokens: 10000,
                timeoutMs: 150000,
                temperature: 0.2,
                useThinking,
            });
        } else {
            throw err;
        }
    }

    const p = result.parsed || {};
    return {
        requiresUpload: p.requiresUpload !== false,
        needsManual: Boolean(p.needsManual),
        manualReason: String(p.manualReason || '').trim().slice(0, 300),
        complexity: ['low', 'medium', 'high'].includes(p.complexity) ? p.complexity : 'medium',
        companionText: String(p.companionText || '').trim(),
        format: String(p.format || 'docx').trim().toLowerCase().replace(/^\./, ''),
        filename: String(p.filename || '').trim(),
        summary: String(p.summary || '').trim().slice(0, 300),
        spec: p.spec && typeof p.spec === 'object' ? p.spec : {},
        model: result.model || model,
        usage: result.usage || null,
        usedVision: stemImages.length > 0,
    };
}

export async function requestExamAttachmentVisualCheck(checkInfo, deepseekConfig, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    const apiKey = String(deepseekConfig?.apiKey || '').trim();
    const previewUrl = String(checkInfo?.previewDataUrl || '');
    if (!apiKey || !/^data:image\/(png|jpe?g|webp);base64,/i.test(previewUrl)) {
        return { pass: true, needsManual: false, issues: '', fixPrompt: '', skipped: true, usage: null };
    }
    const apiUrl = buildChatCompletionsUrl(deepseekConfig?.baseUrl);
    const model = String(options.model || resolveExamAttachmentModel(deepseekConfig)).trim();
    const stemImages = Array.isArray(checkInfo?.stemImageDataUrls)
        ? checkInfo.stemImageDataUrls.filter((u) => typeof u === 'string' && u.startsWith('data:image/')).slice(0, 2)
        : [];

    const content = [
        {
            type: 'text',
            text: `题干：${String(checkInfo?.question || '').slice(0, 1500)}\n生成格式：${checkInfo?.format || ''}\n生成摘要：${checkInfo?.summary || ''}\n${stemImages.length ? `前 ${stemImages.length} 张为原始题干图，最后 1 张为程序生成的附件预览图。` : '下图为程序生成的附件预览图。'}请严格检查并输出 JSON：`,
        },
        ...stemImages.map((url) => ({ type: 'image_url', image_url: { url } })),
        { type: 'image_url', image_url: { url: previewUrl } },
    ];

    try {
        const res = await dsCallStructuredJson({
            apiUrl,
            apiKey,
            model,
            messages: [
                { role: 'system', content: EXAM_ATTACHMENT_VISUAL_CHECK_PROMPT },
                { role: 'user', content },
            ],
            fetchImpl,
            maxTokens: 2000,
            timeoutMs: 90000,
            temperature: 0.1,
            useThinking: false,
        });
        const p = res.parsed || {};
        return {
            pass: p.pass !== false,
            needsManual: Boolean(p.needsManual),
            issues: String(p.issues || '').trim().slice(0, 300),
            fixPrompt: String(p.fixPrompt || '').trim().slice(0, 600),
            model: res.model || model,
            usage: res.usage || null,
            skipped: false,
        };
    } catch {
        return { pass: true, needsManual: false, issues: '视觉自检不可用，请在副窗人工核对预览图', fixPrompt: '', skipped: true, usage: null };
    }
}
