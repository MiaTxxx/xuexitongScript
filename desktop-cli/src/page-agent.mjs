export function buildPageAgentScript(options = {}) {
    const initialOptions = {
        mode: options.mode === 'v3' ? 'v3' : options.mode === 'exam' ? 'exam' : 'full',
        playbackRate: Number(options.playbackRate) || 1.0,
        autoAdvanceNoVideo: Boolean(options.autoAdvanceNoVideo),
        autoCompleteDocAudio: options.autoCompleteDocAudio !== false,
        docStepMs: Number(options.docStepMs) || 1400,
        autoSubmit: options.autoSubmit !== false,
        confirmSubjective: options.confirmSubjective === true,
        osMuted: Boolean(options.osMuted),
        examBatchSize: Math.max(1, Math.min(25, Number(options.examBatchSize) || 12)),
        examSolvedSignatures: Array.isArray(options.examSolvedSignatures)
            ? options.examSolvedSignatures.filter((s) => typeof s === 'string' && s)
            : [],
        examAutoNext: Boolean(options.examAutoNext),
        examAutoSubmit: Boolean(options.examAutoSubmit),
        examSubmitRequireNoError: options.examSubmitRequireNoError !== false,
        examHasDoubtReview: Boolean(options.examHasDoubtReview),
        examAlreadySubmitted: Boolean(options.examAlreadySubmitted),
        examAutoEnter: Boolean(options.examAutoEnter),
    };

    return `((INITIAL_OPTIONS) => {
    const PAGE = window;
    const AGENT_KEY = '__xxtDesktopAgent';
    const BOOT_KEY = '__xxtDesktopAgentBootTimer';

    if (PAGE[AGENT_KEY] && typeof PAGE[AGENT_KEY].destroy === 'function') {
        PAGE[AGENT_KEY].destroy();
    }
    if (PAGE.__xuexitongPlayerV3 && typeof PAGE.__xuexitongPlayerV3.destroy === 'function') {
        PAGE.__xuexitongPlayerV3.destroy();
    }
    if (PAGE.__xuexitongConsoleDeepSeek && typeof PAGE.__xuexitongConsoleDeepSeek.destroy === 'function') {
        PAGE.__xuexitongConsoleDeepSeek.destroy();
    }
    if (PAGE[BOOT_KEY]) {
        clearInterval(PAGE[BOOT_KEY]);
        PAGE[BOOT_KEY] = null;
    }

    const hostPending = new Map();
    let hostReqSeq = 1;

    PAGE.__xxtResolveHost = function (requestId, payload, errorMessage) {
        const entry = hostPending.get(requestId);
        if (!entry) return;
        hostPending.delete(requestId);
        if (entry.timer) clearTimeout(entry.timer);
        if (errorMessage) {
            entry.reject(new Error(errorMessage));
        } else {
            entry.resolve(payload);
        }
    };

    function sendToHost(payload) {
        try {
            if (typeof PAGE.__xxtHostSend === 'function') {
                PAGE.__xxtHostSend(JSON.stringify(payload));
            }
        } catch {
            // ignore transport errors
        }
    }

    function askHost(type, data = {}, timeoutMs = 180000) {
        const requestId = 'req_' + Date.now() + '_' + (hostReqSeq++);
        return new Promise((resolve, reject) => {
            const timer = timeoutMs > 0
                ? setTimeout(() => {
                    hostPending.delete(requestId);
                    reject(new Error('等待宿主响应超时（' + type + '）'));
                }, timeoutMs)
                : null;
            hostPending.set(requestId, { resolve, reject, timer });
            sendToHost({ ...data, type, requestId });
        });
    }

    function emitLog(level, message) {
        sendToHost({ type: 'log', level, message: String(message || '') });
    }

    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const visible = (el) => Boolean(
        el && el.isConnected && el.getClientRects().length &&
        el.ownerDocument.defaultView.getComputedStyle(el).visibility !== 'hidden',
    );
    const OBJECTIVE_KINDS = new Set(['单选题', '多选题', '不定项选择题', '判断题']);
    const BLANK_KINDS = new Set(['填空题']);
    const KIND_ALIAS_MAP = {
        '单项选择题': '单选题', '单选题': '单选题', '单选': '单选题',
        '多项选择题': '多选题', '多选题': '多选题', '多选': '多选题',
        '不定项选择题': '不定项选择题', '不定项选择': '不定项选择题', '不定项': '不定项选择题',
        '判断题': '判断题', '是非题': '判断题', '判断': '判断题',
        '填空题': '填空题', '填空': '填空题',
        '简答题': '简答题', '简答': '简答题', '解答题': '简答题', '解答': '简答题',
        '问答题': '问答题', '问答': '问答题',
        '论述题': '论述题', '论述': '论述题',
        '名词解释': '名词解释',
        '材料分析题': '材料分析题', '材料分析': '材料分析题', '材料题': '材料分析题',
        '计算题': '计算题', '计算': '计算题',
        '主观题': '主观题', '主观': '主观题',
        '分析题': '分析题', '分析': '分析题',
        '应用题': '应用题', '应用': '应用题',
        '辨析题': '辨析题', '辨析': '辨析题',
        '案例分析题': '案例分析题', '案例分析': '案例分析题', '案例题': '案例分析题',
        '综合题': '主观题', '综合': '主观题',
        '阅读理解': '主观题', '完形填空': '主观题',
        '翻译题': '主观题', '写作题': '主观题', '作文': '主观题', '编程题': '主观题', '操作题': '主观题',
    };
    const TYPE_CODE_MAP = {
        '0': '单选题', '1': '多选题', '2': '填空题', '3': '判断题',
        '4': '简答题', '5': '名词解释', '6': '论述题', '7': '计算题',
        '14': '主观题', '15': '主观题',
    };
    const normalizeQuestionKind = (raw) => {
        const key = clean(raw).replace(/[\\s:：,，.。()（）\\[\\]【】]/g, '');
        if (!key) return '';
        if (KIND_ALIAS_MAP[key]) return KIND_ALIAS_MAP[key];
        if (TYPE_CODE_MAP[key]) return TYPE_CODE_MAP[key];
        return '';
    };
    const RAW_KIND_ALTERNATIVES = Object.keys(KIND_ALIAS_MAP).sort((a, b) => b.length - a.length).join('|');
    const kindPattern = new RegExp(
        '[\\\\[【(（]\\\\s*(' + RAW_KIND_ALTERNATIVES + ')(?:\\\\s*[,，:：;；/\\\\s][^\\\\]】)）]{0,24})?\\\\s*[\\\\]】)）]',
    );
    const extractNormalizedKind = (text) => {
        const m = clean(text).match(kindPattern);
        return m ? normalizeQuestionKind(m[1]) : '';
    };
    const stripTitleMeta = (str) => clean(str)
        .replace(/^\\d+\\s*[.、．]?\\s*/, '')
        .replace(kindPattern, '')
        .replace(/^\\s*[（(]\\s*(?:共\\s*\\d+\\s*题[,，]?\\s*)?[\\d.]+\\s*分?\\s*[)）]\\s*/, '')
        .trim();
    const isMultiKind = (kind) => kind === '多选题' || kind === '不定项选择题';
    const isChapterTestTitle = (title) => /^(?:章节测验|章节测试|随堂测验|随堂测试|课后测验|课后测试|单元测验|单元测试|小节测验|小节测试)$/.test(clean(title));

    function courseDocuments() {
        const result = [];
        const visit = (doc, depth) => {
            if (!doc || depth > 4 || result.includes(doc)) return;
            result.push(doc);
            for (const frame of doc.querySelectorAll('iframe')) {
                try { visit(frame.contentDocument, depth + 1); } catch { /* cross origin */ }
            }
        };
        visit(document, 0);
        return result;
    }

    function getActiveTabStepTitle() {
        const activeTab = document.querySelector('.prev_ul li.active, .tabtags .active');
        if (activeTab) {
            const raw = clean(activeTab.getAttribute('title') || activeTab.textContent);
            const stripped = raw.replace(/^\\d+(?:\\.\\d+)*\\s*[.、．]?\\s*/, '');
            if (stripped) return stripped;
        }
        return '';
    }

    function detectAdvancePopup() {
        for (const doc of courseDocuments()) {
            const els = Array.from(doc.querySelectorAll(
                '.maskDiv.jobFinishTip, .popDiv, #popcontent, #hintCon, .pop-tip, .layui-layer-content, .el-message-box__message, .toast',
            ));
            for (const el of els) {
                if (!visible(el)) continue;
                const txt = clean(el.innerText);
                if (!txt || !/未完成|闯关|任务点|不能进入|锁定|请先完成/.test(txt)) continue;
                const root = el.closest('.maskDiv, .popDiv, .layui-layer, .el-message-box, [role="dialog"]') || el.parentElement || el;
                const nextBtn = Array.from(root.querySelectorAll('a.nextChapter, button, a, input[type="button"]'))
                    .find((btn) => visible(btn) && /^(下一节|继续下一节|仍要进入)$/.test(clean(btn.innerText || btn.value)));
                return { text: txt.slice(0, 120), nextBtn: nextBtn || null, root };
            }
        }
        return null;
    }

    function detectDocEncryptedFont(doc) {
        if (!doc) return false;
        if (doc.querySelector('.font-cxsecret, [class*="cxsecret"]')) return true;
        for (const st of doc.querySelectorAll('style')) {
            if (/font-cxsecret|data:application\\/font-ttf/i.test(st.textContent || '')) return true;
        }
        return false;
    }

    function cardHasContentImage(card) {
        if (!card) return false;
        for (const img of card.querySelectorAll('img[src]')) {
            if (!visible(img)) continue;
            const src = String(img.getAttribute('src') || '');
            if (/popClose|marking_|icon_|loading/i.test(src)) continue;
            const rect = img.getBoundingClientRect();
            if (rect.width >= 20 && rect.height >= 16) return true;
        }
        return false;
    }

    function getFixedTopBarHeight() {
        let maxBottom = 0;
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 860;
        try {
            const seen = new Set();
            const candidates = [
                ...Array.from(document.querySelectorAll('header, nav, .prev_title_pos, .prev_title, .top_head, .goback, .header, [style*="fixed"], [style*="sticky"]')),
                ...Array.from(document.body?.children || []),
            ];
            for (const el of candidates) {
                if (!el || seen.has(el) || !visible(el)) continue;
                seen.add(el);
                const cs = window.getComputedStyle(el);
                if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
                const r = el.getBoundingClientRect();
                if (r.top <= 12 && r.bottom > maxBottom && r.bottom <= Math.min(160, vh * 0.25) && r.width >= vw * 0.35) {
                    maxBottom = Math.ceil(r.bottom);
                }
            }
        } catch {
            // ignore
        }
        return maxBottom;
    }

    function rectInWindow(el, targetWin) {
        const r = el.getBoundingClientRect();
        let left = r.left;
        let top = r.top;
        let right = r.right;
        let bottom = r.bottom;
        let win = el.ownerDocument?.defaultView;
        while (win && win !== targetWin) {
            const frameEl = win.frameElement;
            if (!frameEl) break;
            const fr = frameEl.getBoundingClientRect();
            const ox = fr.left + (frameEl.clientLeft || 0);
            const oy = fr.top + (frameEl.clientTop || 0);
            left += ox;
            top += oy;
            right += ox;
            bottom += oy;
            win = win.parent;
        }
        return { left, top, right, bottom, width: right - left, height: bottom - top };
    }

    function getTopViewportRect(el, minTop = 0) {
        if (!el || !el.isConnected) return null;
        const rect = el.getBoundingClientRect();
        let left = rect.left;
        let top = rect.top;
        let right = rect.right;
        let bottom = rect.bottom;
        let win = el.ownerDocument?.defaultView;
        while (win && win !== window.top) {
            const frameEl = win.frameElement;
            if (!frameEl) break;
            const fr = frameEl.getBoundingClientRect();
            const ox = fr.left + (frameEl.clientLeft || 0);
            const oy = fr.top + (frameEl.clientTop || 0);
            const fw = frameEl.clientWidth || fr.width;
            const fh = frameEl.clientHeight || fr.height;
            left = Math.max(0, left) + ox;
            top = Math.max(0, top) + oy;
            right = Math.min(fw, right) + ox;
            bottom = Math.min(fh, bottom) + oy;
            win = win.parent;
        }
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 860;
        const x = Math.max(0, Math.floor(left - 8));
        const y = Math.max(minTop, Math.floor(top - 8));
        const maxRight = Math.min(vw, Math.ceil(right + 8));
        const maxBottom = Math.min(vh, Math.ceil(bottom + 8));
        const width = Math.max(0, maxRight - x);
        const height = Math.max(0, maxBottom - y);
        if (width < 20 || height < 20) return null;
        const scrollX = window.scrollX || window.pageXOffset || document.documentElement?.scrollLeft || 0;
        const scrollY = window.scrollY || window.pageYOffset || document.documentElement?.scrollTop || 0;
        return {
            x,
            y,
            pageX: Math.max(0, Math.round(x + scrollX)),
            pageY: Math.max(0, Math.round(y + scrollY)),
            width,
            height,
            rawHeight: Math.round(rect.height),
        };
    }

    function findButton(doc, label) {
        const candidates = Array.from(
            doc.querySelectorAll('button,a,input[type="button"],input[type="submit"],[role="button"],div,span'),
        ).filter((el) => visible(el) && clean(el.value || el.innerText) === label);
        return candidates.find((el) => /^(BUTTON|A|INPUT)$/.test(el.tagName)) ||
            candidates.find((el) => !Array.from(el.children).some((child) => clean(child.innerText) === label)) || null;
    }

    function findNextButton() {
        for (const doc of courseDocuments()) {
            const knownList = Array.from(doc.querySelectorAll('#prevNextFocusNext, #right1, .nextChapter'));
            const known = knownList.find((el) => visible(el) && clean(el.innerText || el.title).includes('下一节'));
            if (known) return known;
            const generic = findButton(doc, '下一节');
            if (generic) return generic;
        }
        return null;
    }

    function detectQuizGradeText() {
        for (const doc of quizContentDocuments()) {
            const text = clean(doc.body?.innerText);
            const match = text.match(/本次成绩\\s*\\d+(?:\\.\\d+)?\\s*分/);
            if (match) return match[0];
        }
        return '';
    }

    function getVisibleCardsFrame() {
        return Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
            .find((frame) => frame.getClientRects().length > 0) || null;
    }

    function quizContentDocuments() {
        const cardsFrame = getVisibleCardsFrame();
        if (!cardsFrame) return courseDocuments();
        const docs = [];
        const visited = new Set();
        const walk = (doc, depth) => {
            if (!doc || visited.has(doc) || depth > 5) return;
            visited.add(doc);
            docs.push(doc);
            for (const frame of doc.querySelectorAll('iframe')) {
                try {
                    if (frame.contentDocument) walk(frame.contentDocument, depth + 1);
                } catch {
                    // ignore cross-origin frame
                }
            }
        };
        try {
            if (cardsFrame.contentDocument) walk(cardsFrame.contentDocument, 0);
        } catch {
            // ignore cross-origin cardsFrame
        }
        return docs.length ? docs : courseDocuments();
    }

    function findQuizSubmitButton(doc) {
        if (!doc) return null;
        return findButton(doc, '提交')
            || findButton(doc, '提交测验')
            || findButton(doc, '提交作业')
            || findButton(doc, '提交答卷');
    }

    function isButtonDisabled(el) {
        if (!el) return true;
        if (el.disabled) return true;
        if (el.getAttribute?.('aria-disabled') === 'true') return true;
        if (/\\b(disabled|disable|forbid|unavailable|grayBtn|greyBtn)\\b/i.test(el.className || '')) return true;
        return false;
    }

    function findExamNextButton() {
        const labels = ['下一题', '保存并下一题', '进入下一题', '下一页', '下一屏', '下页', '下一步'];
        const badLabelRe = /上一|返回|交卷|提交|重做|目录|下一节/;
        for (const doc of courseDocuments()) {
            for (const label of labels) {
                const btn = findButton(doc, label);
                if (btn && !isButtonDisabled(btn) && !badLabelRe.test(clean(btn.innerText || btn.value))) {
                    return btn;
                }
            }
            const known = Array.from(doc.querySelectorAll('.saveNextBtn, .nextTopic, .nextQuestion, a[onclick*="nextQuestion"], a[onclick*="getTheNextQuestion"], a[onclick*="nextPage"], .nextPage, #nextBtn'))
                .find((el) => {
                    if (!visible(el) || isButtonDisabled(el)) return false;
                    const txt = clean(el.innerText || el.value || el.title);
                    if (badLabelRe.test(txt)) return false;
                    return !txt || /下|next/i.test(txt);
                });
            if (known) return known;
        }
        return null;
    }

    function findExamSubmitButton(doc) {
        if (!doc) return null;
        const labels = ['交卷', '提交试卷', '我要交卷', '完成交卷', '交卷完成', '确认交卷', '提交答卷', '提交测验', '提交作业', '提交'];
        for (const label of labels) {
            const btn = findButton(doc, label);
            if (btn && !isButtonDisabled(btn)) return btn;
        }
        const fallback = Array.from(doc.querySelectorAll('#topSubmit, .subBtn, .submitTest, a[onclick*="submitWork"], a[onclick*="btnBlueSubmit"]'))
            .find((el) => {
                if (!visible(el) || isButtonDisabled(el)) return false;
                const txt = clean(el.innerText || el.value || el.title);
                if (/已交卷|暂存|保存草稿/.test(txt)) return false;
                return /交卷|提交/.test(txt);
            });
        return fallback || null;
    }

    function isExamSubmittedPage() {
        for (const doc of courseDocuments()) {
            try {
                const href = String(doc.location?.href || '');
                if (!/(?:\\/(?:exam|exam-ans|mooc-ans|mooc2-ans)\\b|reVersionTest|doExam|testStart|allPaper)/i.test(href)) continue;
                if (findExamSubmitButton(doc)) continue;
                const text = clean(doc.body?.innerText);
                if (!text) continue;
                if (/已交卷|交卷成功|试卷已提交|考试已结束|本次考试已完成|本次成绩\\s*\\d+(?:\\.\\d+)?\\s*分|待(?:教师)?批阅|等待教师批阅/.test(text)) {
                    return true;
                }
            } catch {
                // ignore cross-origin
            }
        }
        return false;
    }

    function inspectQuizFrameReadiness() {
        const cardsFrame = getVisibleCardsFrame();
        const state = {
            hasCardsFrame: Boolean(cardsFrame),
            allAccessible: true,
            allComplete: true,
            hasWorkFrame: false,
            hasLoadingHint: false,
            signature: '',
            previewText: '',
        };
        const sigParts = [];
        const loadingRe = /(?:正在加载|努力加载|页面加载中|题目加载中|加载中\\s*[.。…]*$|^loading[.…]*$)/i;

        const inspectDoc = (doc, depth) => {
            if (!doc || depth > 5) return;
            if (doc.readyState !== 'complete') {
                state.allComplete = false;
            }
            const href = String(doc.location?.href || '');
            if (depth === 0 && cardsFrame && (!href || href === 'about:blank')) {
                state.allComplete = false;
            }
            const txt = clean(doc.body?.innerText || '');
            sigParts.push(href.slice(0, 120) + '#' + txt.slice(0, 400));
            if (txt) {
                state.previewText = txt.slice(0, 60);
            }
            if (loadingRe.test(txt) && txt.length < 40) {
                state.hasLoadingHint = true;
            }
            try {
                const spinners = doc.querySelectorAll('.el-loading-mask, .loading, .loading-mask, .vjs-loading-spinner');
                for (const sp of spinners) {
                    if (visible(sp)) {
                        state.hasLoadingHint = true;
                        break;
                    }
                }
            } catch {
                // ignore
            }
            if (doc.querySelector('.questionLi, .TiMu, .singleQuesId, .question-card')) {
                state.hasWorkFrame = true;
            }
            for (const fr of doc.querySelectorAll('iframe')) {
                const rawSrc = String(fr.getAttribute('src') || '').trim();
                const frId = String(fr.id || '');
                if (/^ueditor_/i.test(frId) || /^javascript:/i.test(rawSrc)) continue;
                if (!rawSrc && fr.getClientRects().length === 0) continue;
                if (/\\/(work|dowork|quiz|test)\\b|work-do-home|doHomeWork/i.test(rawSrc)) {
                    state.hasWorkFrame = true;
                }
                let childDoc = null;
                try {
                    childDoc = fr.contentDocument;
                } catch {
                    state.allAccessible = false;
                    continue;
                }
                if (!childDoc) {
                    if (rawSrc && rawSrc !== 'about:blank') state.allComplete = false;
                    continue;
                }
                const childHref = String(childDoc.location?.href || '');
                if (rawSrc && rawSrc !== 'about:blank' && (!childHref || childHref === 'about:blank')) {
                    state.allComplete = false;
                    continue;
                }
                if (childDoc.readyState !== 'complete') {
                    state.allComplete = false;
                }
                inspectDoc(childDoc, depth + 1);
            }
        };

        if (cardsFrame) {
            try {
                if (!cardsFrame.contentDocument) {
                    state.allComplete = false;
                } else {
                    inspectDoc(cardsFrame.contentDocument, 0);
                }
            } catch {
                state.allAccessible = false;
            }
        } else {
            inspectDoc(document, 0);
        }
        state.signature = sigParts.join('||');
        return state;
    }

    function quizCompleted() {
        const docs = quizContentDocuments();
        const anySubmitBtn = docs.some((doc) => Boolean(findQuizSubmitButton(doc)));
        const scoreShown = docs.some((doc) => {
            const text = clean(doc.body?.innerText);
            const hasGrade = /本次成绩\\s*\\d+(?:\\.\\d+)?\\s*分/.test(text);
            if (hasGrade && (/章节测验\\s*已完成/.test(text) || /我的答案\\s*[:：]/.test(text))) {
                return true;
            }
            // 兼容纯主观题/简答题交卷后显示“待批阅/已提交”或隐藏成绩的已完成状态（且无“提交”按钮）
            if (!findQuizSubmitButton(doc) && /待批阅|待教师批阅|等待教师批阅|作业已提交|测验已提交|章节测验\\s*已完成|已完成该测验|已完成测验|本次作业已完成/.test(text)) {
                return true;
            }
            return false;
        });
        if (scoreShown) return true;

        if (!anySubmitBtn) {
            const cardsFrame = getVisibleCardsFrame();
            if (cardsFrame) {
                try {
                    const cd = cardsFrame.contentDocument;
                    const cw = cardsFrame.contentWindow;
                    if (cd && cd.readyState === 'complete') {
                        const atts = Array.isArray(cw?.mArg?.attachments) ? cw.mArg.attachments : [];
                        const workAtts = atts.filter((a) => /^(workid|work)$/i.test(String(a?.type || '')));
                        if (workAtts.length > 0 && workAtts.every((a) => Boolean(a?.isPassed))) {
                            return true;
                        }
                        const workCards = Array.from(cd.querySelectorAll('.ans-attach-ct')).filter((card) =>
                            Boolean(card.querySelector('iframe[src*="/work/"], iframe[src*="work-do-home"], iframe[src*="dowork"]')),
                        );
                        if (workCards.length > 0 && workCards.every((c) => c.classList.contains('ans-job-finished'))) {
                            return true;
                        }
                    }
                } catch {
                    // ignore cross-origin
                }
            }
        }

        const activeTabTitle = getActiveTabStepTitle();
        let isQuizStep = isChapterTestTitle(activeTabTitle);
        if (!activeTabTitle) {
            const cardsFrame = getVisibleCardsFrame();
            try {
                isQuizStep = Boolean(cardsFrame && new URL(cardsFrame.getAttribute('src'), location.href).searchParams.get('num') === '1');
            } catch {
                isQuizStep = false;
            }
        }
        return Boolean(!anySubmitBtn && isQuizStep && document.querySelector('.posCatalog_active .icon_Completed'));
    }

    function detectQuizUnavailableReason() {
        const docs = quizContentDocuments();
        for (const doc of docs) {
            if (findQuizSubmitButton(doc)) return '';
        }
        if (extractQuestions().length > 0) return '';

        // 结构性空测验页判断：cards 框架已完整加载且 mArg 明确不含任何 work 附件（如“暂无内容”空页签）
        const cardsFrame = getVisibleCardsFrame();
        if (cardsFrame) {
            try {
                const cd = cardsFrame.contentDocument;
                const cw = cardsFrame.contentWindow;
                if (cd && cd.readyState === 'complete' && cd.location?.href !== 'about:blank') {
                    const mArg = cw?.mArg;
                    const hasMArg = Boolean(mArg && typeof mArg === 'object');
                    const atts = Array.isArray(mArg?.attachments) ? mArg.attachments : [];
                    const hasWorkAtt = atts.some((a) => /^(workid|work)$/i.test(String(a?.type || '')));
                    const hasWorkDom = Boolean(cd.querySelector('iframe[src*="/work/"], iframe[src*="work-do-home"], iframe[src*="dowork"], .questionLi, .TiMu, .singleQuesId, .question-card'));
                    if (hasMArg && !hasWorkAtt && !hasWorkDom) {
                        const shortText = clean(cd.body?.innerText || '').slice(0, 30);
                        return '当前页签不含测验任务点' + (shortText ? '（' + shortText + '）' : '');
                    }
                }
            } catch {
                // ignore cross-origin
            }
        }

        const pattern = /(?:教师|老师)?未创建完成该?(?:测验|作业|测试)|(?:该|当前)?(?:测验|作业|测试)(?:尚未|暂未|还未|未)(?:创建|发布|开放|开始|布置)|(?:该|当前)?(?:测验|作业|测试)(?:已截止|已结束|已过期|已关闭|不存在|已被删除|已失效)|未到(?:测验|作业|测试)(?:开放|开始)时间|(?:该|当前)?(?:测验|作业|测试)?(?:暂无题目|暂无内容|暂无测验|暂无作业|没有题目|无题目)|(?:仅限|请在)(?:手机端|移动端|学习通\\s*APP|客户端)(?:作答|完成|查看)/;
        for (const doc of docs) {
            const text = clean(doc.body?.innerText);
            if (!text) continue;
            const match = text.match(pattern);
            if (match) return match[0];
        }
        return '';
    }

    function isExamPage() {
        for (const doc of courseDocuments()) {
            try {
                const href = String(doc.location?.href || '');
                if (!/(?:\\/(?:exam|exam-ans|mooc-ans|mooc2-ans)\\b|reVersionTest|doExam|testStart|allPaper)/i.test(href)) continue;
                if (doc.querySelectorAll('.questionLi, .TiMu, .singleQuesId, .question-card, [data-qid], #submitTest').length > 0) return true;
            } catch {
                // 跨域 iframe：location 不可读，跳过
                continue;
            }
        }
        return false;
    }

    function optionElements(card, kind = '') {
        const letterPattern = /^[A-H][.、．]?$/;
        const labels = Array.from(card.querySelectorAll('span,div,label,li,p,b,i,strong,a'))
            .filter((el) => letterPattern.test(clean(el.textContent)) &&
                !Array.from(el.children).some((child) => letterPattern.test(clean(child.textContent))));
        const found = new Map();
        for (const label of labels) {
            const raw = clean(label.textContent);
            const letter = raw[0];
            if (found.has(letter)) continue;
            let target = label;
            for (let n = 0; n < 5; n++) {
                const parent = target.parentElement;
                if (!parent || parent === card) break;
                const otherLetters = Array.from(parent.querySelectorAll('span,div,label,li,p,b,i,strong,a'))
                    .filter((el) => letterPattern.test(clean(el.textContent)) && el !== label);
                if (otherLetters.some((el) => !el.contains(label) && !label.contains(el))) break;
                target = parent;
                if (clean(target.innerText).length > raw.length) break;
            }
            let text = clean(target.innerText).replace(new RegExp('^' + letter + '[.、．]?\\\\s*'), '');
            if (!text && target.querySelector('img[src]')) {
                text = '[图片选项]';
            }
            if (text) found.set(letter, { letter, text, element: target });
        }
        if (found.size < 2 && kind === '判断题') {
            const tfCandidates = Array.from(card.querySelectorAll('li,label,div,span,p,a')).filter((el) => {
                const txt = clean(el.textContent);
                if (!/^(对|错|正确|错误|true|false)$/i.test(txt)) return false;
                return !Array.from(el.children).some((child) => /^(对|错|正确|错误|true|false)$/i.test(clean(child.textContent)));
            });
            for (const el of tfCandidates) {
                const txt = clean(el.textContent);
                const isTrue = /^(对|正确|true)$/i.test(txt);
                const letter = isTrue ? 'A' : 'B';
                if (found.has(letter)) continue;
                let target = el;
                if (target.parentElement && target.parentElement !== card && /^(LI|LABEL|DIV)$/.test(target.parentElement.tagName)) {
                    const parentText = clean(target.parentElement.innerText);
                    if (parentText === txt) target = target.parentElement;
                }
                found.set(letter, { letter, text: isTrue ? '对' : '错', element: target });
            }
        }
        return Array.from(found.values()).sort((a, b) => a.letter.localeCompare(b.letter));
    }

    function editableFields(card) {
        const fields = [];
        const usedTextareas = new Set();
        const usedPreviewDivs = new Set();
        const usedRoots = [];

        const isInsideUsedRoot = (el) => usedRoots.some((r) => r && r.contains(el));
        const isCollapsedAnswerEditor = (el) => {
            if (!visible(card)) return false;
            const host = el.closest('.blankItemInp, .blankItemDiv, .stem_answer, .Sub_editor, .Answer');
            if (host && visible(host)) return true;
            const hiddenWrap = el.closest('.textDIV, .divText');
            if (hiddenWrap && card.contains(hiddenWrap) && (visible(hiddenWrap.parentElement) || visible(card))) return true;
            return false;
        };
        const findBlankPreview = (anchorNode) => {
            const tightWrap = anchorNode.closest('.blankItemInp, .blankItemDiv, .divText, .Sub_editor');
            if (tightWrap) {
                for (const el of tightWrap.querySelectorAll('.InpDIV, [id^="inpDiv"]')) {
                    if (!usedPreviewDivs.has(el)) {
                        usedPreviewDivs.add(el);
                        return { blankWrap: tightWrap, previewDiv: el };
                    }
                }
                return { blankWrap: tightWrap, previewDiv: null };
            }
            const textDiv = anchorNode.closest('.textDIV');
            if (textDiv) {
                let sib = textDiv.previousElementSibling;
                while (sib) {
                    const hit = sib.matches?.('.InpDIV, [id^="inpDiv"]') ? sib : sib.querySelector?.('.InpDIV, [id^="inpDiv"]');
                    if (hit && !usedPreviewDivs.has(hit)) {
                        usedPreviewDivs.add(hit);
                        return { blankWrap: textDiv.parentElement, previewDiv: hit };
                    }
                    sib = sib.previousElementSibling;
                }
            }
            const outerWrap = anchorNode.closest('.textDIV')?.parentElement || anchorNode.closest('.Answer') || null;
            if (outerWrap) {
                for (const el of outerWrap.querySelectorAll('.InpDIV, [id^="inpDiv"]')) {
                    if (!usedPreviewDivs.has(el)) {
                        usedPreviewDivs.add(el);
                        return { blankWrap: outerWrap, previewDiv: el };
                    }
                }
                return { blankWrap: outerWrap, previewDiv: null };
            }
            return { blankWrap: null, previewDiv: null };
        };

        // 1. 优先识别 UEditor 富文本编辑器（含学习通新版填空题默认折叠在 display:none 的 .textDIV 内的编辑器）
        const frames = Array.from(card.querySelectorAll('iframe')).filter((fr) => {
            if (!visible(fr) && !isCollapsedAnswerEditor(fr)) return false;
            if (/^ueditor_/i.test(fr.id || '')) return true;
            if (fr.closest('.edui-editor, .edui-default')) return true;
            try {
                return Boolean(fr.contentDocument?.body?.isContentEditable);
            } catch {
                return false;
            }
        });

        for (const iframe of frames) {
            const editorRoot = iframe.closest('.edui-editor, .edui-default') || iframe;
            let textarea = null;
            let scope = editorRoot.parentElement;
            for (let up = 0; scope && scope !== card.parentElement && up < 4; up++, scope = scope.parentElement) {
                const candidate = Array.from(scope.querySelectorAll('textarea')).find((ta) => !usedTextareas.has(ta));
                if (candidate) {
                    textarea = candidate;
                    break;
                }
                if (scope === card) break;
            }
            if (textarea) usedTextareas.add(textarea);
            usedRoots.push(editorRoot);
            const { blankWrap, previewDiv } = findBlankPreview(iframe);
            fields.push({
                kind: 'ueditor',
                iframe,
                textarea,
                previewDiv,
                editorId: textarea?.id || editorRoot.id || '',
                root: visible(editorRoot) ? editorRoot : (previewDiv || blankWrap || editorRoot),
            });
        }

        // 1.5 兜底识别尚未挂载 iframe 的折叠填空/主观题隐藏 textarea（如 answerEditor* 懒加载或 .textDIV/.Answer 形态）
        for (const ta of card.querySelectorAll('textarea[id^="answerEditor"], textarea[name^="answerEditor"], .blankItemInp textarea, .blankItemDiv textarea, .divText textarea, .textDIV textarea, .Answer textarea, .Sub_editor textarea, .stem_answer textarea[id*="answer"], .stem_answer textarea[name*="answer"]')) {
            if (usedTextareas.has(ta) || isInsideUsedRoot(ta) || ta.disabled || ta.readOnly) continue;
            if (!isCollapsedAnswerEditor(ta)) continue;
            usedTextareas.add(ta);
            const { blankWrap, previewDiv } = findBlankPreview(ta);
            fields.push({
                kind: 'ueditor',
                iframe: null,
                textarea: ta,
                previewDiv,
                editorId: ta.id || ta.name || '',
                root: visible(ta) ? ta : (previewDiv || blankWrap || ta),
            });
        }

        // 2. 普通可见 textarea 或文本 input（新版填空题/简答题形态）
        for (const el of card.querySelectorAll('textarea, input')) {
            if (usedTextareas.has(el) || isInsideUsedRoot(el)) continue;
            if (el.disabled || el.readOnly || !visible(el)) continue;
            if (el.tagName === 'INPUT') {
                const type = String(el.getAttribute('type') || 'text').toLowerCase();
                if (/^(hidden|radio|checkbox|button|submit|reset|file|image)$/.test(type)) continue;
            }
            fields.push({
                kind: el.tagName === 'TEXTAREA' ? 'textarea' : 'input',
                element: el,
                root: el,
            });
        }

        // 3. 独立的 contenteditable 富文本块或可编辑预览区（排除已被 ueditor 绑定的 previewDiv）
        for (const el of card.querySelectorAll('[contenteditable="true"], .InpDIV, [id^="inpDiv"]')) {
            if (!visible(el) || isInsideUsedRoot(el) || usedPreviewDivs.has(el)) continue;
            if (!el.matches('[contenteditable="true"]') && el.querySelector('[contenteditable="true"]')) continue;
            usedPreviewDivs.add(el);
            fields.push({
                kind: 'contenteditable',
                element: el,
                root: el,
            });
        }

        // 按 DOM 文档先后顺序排序，确保多空填空题（即便混用 input 与 UEditor）严格对应第 1/2/3 空
        fields.sort((a, b) => {
            if (!a.root || !b.root || a.root === b.root) return 0;
            const pos = a.root.compareDocumentPosition(b.root);
            if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
            if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
            return 0;
        });

        return fields;
    }

    function escapeEditorHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function toEditorHtml(str) {
        const lines = String(str || '').trim().split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
        if (!lines.length) return '';
        return lines.map((line) => '<p>' + escapeEditorHtml(line) + '</p>').join('');
    }

    function setNativeInputValue(el, value) {
        const win = el.ownerDocument?.defaultView;
        const proto = el.tagName === 'TEXTAREA'
            ? win?.HTMLTextAreaElement?.prototype
            : win?.HTMLInputElement?.prototype;
        const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
        try { el.focus(); } catch { /* ignore */ }
        if (setter) {
            setter.call(el, value);
        } else {
            el.value = value;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
    }

    function isOptionSelected(el) {
        if (!el) return false;
        const input = el.matches('input') ? el : el.querySelector('input');
        if (input?.checked) return true;
        if (el.tagName === 'LABEL') {
            const forId = el.getAttribute('for');
            if (forId && el.ownerDocument?.getElementById(forId)?.checked) return true;
        }
        if (el.getAttribute('aria-checked') === 'true') return true;
        if (/\\b(check_answer|check_answer_dx|checked|selected|cur|active|choose)\\b/i.test(el.className || '')) return true;
        if (el.querySelector('.check_answer, .check_answer_dx, .checked, .selected, .cur, [aria-checked="true"]')) return true;
        return false;
    }

    function stripEditorPlaceholder(str) {
        const t = clean(str);
        if (/^(?:请输入答案|请作答|点击输入答案|请输入内容|请填写答案)[。.]?$/.test(t)) return '';
        return t;
    }

    function stripEditorHtmlText(raw) {
        return stripEditorPlaceholder(
            String(raw || '')
                .replace(/<[^>]+>/g, ' ')
                .replace(/&nbsp;/gi, ' '),
        );
    }

    function hasEditableFieldMedia(field) {
        if (!field) return false;
        const mediaSel = 'img[src], canvas, svg, audio, video';
        try {
            if (field.iframe?.contentDocument?.body?.querySelector?.(mediaSel)) return true;
        } catch { /* ignore */ }
        if (field.previewDiv?.querySelector?.(mediaSel)) return true;
        if (field.element?.querySelector?.(mediaSel)) return true;
        if (/<(?:img|svg|canvas|audio|video)\\b/i.test(String(field.textarea?.value || ''))) return true;
        return false;
    }

    function readEditableFieldText(field) {
        if (!field) return '';
        if (field.kind === 'ueditor') {
            let bodyText = '';
            try {
                bodyText = stripEditorPlaceholder(field.iframe?.contentDocument?.body?.innerText || field.iframe?.contentDocument?.body?.textContent);
            } catch { /* ignore */ }
            const taText = stripEditorHtmlText(field.textarea?.value || '');
            const previewText = stripEditorPlaceholder(field.previewDiv?.innerText || field.previewDiv?.textContent || '');
            return bodyText || taText || previewText || (hasEditableFieldMedia(field) ? '[图片/附件草稿]' : '');
        }
        if (field.kind === 'input' || field.kind === 'textarea') {
            return clean(field.element?.value || '');
        }
        if (field.kind === 'contenteditable') {
            return stripEditorPlaceholder(field.element?.innerText || field.element?.textContent || '')
                || (hasEditableFieldMedia(field) ? '[图片/附件草稿]' : '');
        }
        return '';
    }

    function fillEditableField(field, rawText) {
        const text = String(rawText || '').trim();
        if (!text) return false;
        const html = toEditorHtml(text);

        if (field.kind === 'ueditor') {
            const win = (field.iframe || field.textarea)?.ownerDocument?.defaultView;
            let syncedHtml = '';
            try {
                let editorInst = null;
                if (win?.UE?.instants) {
                    for (const key of Object.keys(win.UE.instants)) {
                        const inst = win.UE.instants[key];
                        if (inst && ((field.iframe && inst.iframe === field.iframe) || (field.editorId && inst.key === field.editorId))) {
                            editorInst = inst;
                            break;
                        }
                    }
                }
                if (!editorInst && field.editorId && typeof win?.UE?.getEditor === 'function') {
                    editorInst = win.UE.getEditor(field.editorId);
                }
                if (editorInst && typeof editorInst.setContent === 'function') {
                    editorInst.setContent(html);
                    if (typeof editorInst.sync === 'function') editorInst.sync();
                    if (typeof editorInst.fireEvent === 'function') {
                        try { editorInst.fireEvent('contentChange'); } catch { /* ignore */ }
                        try { editorInst.fireEvent('blur'); } catch { /* ignore */ }
                    }
                    if (typeof editorInst.getContent === 'function') {
                        syncedHtml = String(editorInst.getContent() || '');
                    }
                }
            } catch {
                // fallback to direct iframe/textarea write
            }
            try {
                const body = field.iframe?.contentDocument?.body;
                if (body && !stripEditorPlaceholder(body.innerText || body.textContent)) {
                    body.innerHTML = html;
                    body.dispatchEvent(new Event('input', { bubbles: true }));
                    body.dispatchEvent(new Event('keyup', { bubbles: true }));
                    body.dispatchEvent(new Event('blur', { bubbles: true }));
                }
            } catch {
                // ignore cross-origin
            }
            if (field.textarea && !stripEditorHtmlText(field.textarea.value || '')) {
                setNativeInputValue(field.textarea, syncedHtml || html);
            }
            if (field.previewDiv && !stripEditorPlaceholder(field.previewDiv.innerText || field.previewDiv.textContent || '')) {
                field.previewDiv.innerHTML = syncedHtml || html;
                if (field.previewDiv.getAttribute?.('contenteditable') === 'true') {
                    field.previewDiv.dispatchEvent(new Event('input', { bubbles: true }));
                    field.previewDiv.dispatchEvent(new Event('change', { bubbles: true }));
                    field.previewDiv.dispatchEvent(new Event('blur', { bubbles: true }));
                }
            }
            if (field.iframe || field.textarea) {
                let bodyTextAfter = '';
                try {
                    bodyTextAfter = stripEditorPlaceholder(field.iframe?.contentDocument?.body?.innerText || field.iframe?.contentDocument?.body?.textContent);
                } catch { /* ignore */ }
                const taTextAfter = stripEditorHtmlText(field.textarea?.value || '');
                return Boolean(bodyTextAfter || taTextAfter);
            }
            return Boolean(readEditableFieldText(field));
        }

        if (field.kind === 'input' || field.kind === 'textarea') {
            setNativeInputValue(field.element, text);
            return Boolean(readEditableFieldText(field));
        }

        if (field.kind === 'contenteditable') {
            try { field.element.focus(); } catch { /* ignore */ }
            field.element.textContent = text;
            field.element.dispatchEvent(new Event('input', { bubbles: true }));
            field.element.dispatchEvent(new Event('blur', { bubbles: true }));
            return Boolean(readEditableFieldText(field));
        }
        return false;
    }

    function extractNonObjectiveTitle(card, anchorEl) {
        const clone = card.cloneNode(true);
        for (const junk of clone.querySelectorAll('.edui-editor, .edui-default, .stem_answer, .Answer, .divText, .textDIV, .blankItemDiv, .blankItemInp, .InpDIV, .Zy_ulTk, .answer_p, textarea, input, iframe, script, style, [contenteditable="true"]')) {
            junk.remove();
        }
        let text = clean(clone.innerText || clone.textContent);
        const firstBlankPos = text.search(/第\\s*1\\s*空/);
        if (firstBlankPos > 0) text = text.slice(0, firstBlankPos);
        text = stripTitleMeta(text)
            .replace(/请输入答案.*$/, '')
            .trim();
        if (!text && anchorEl) {
            text = stripTitleMeta(anchorEl.innerText || anchorEl.textContent);
        }
        if (!text && cardHasContentImage(card)) {
            text = '[图片题干]';
        }
        return text;
    }

    const UPLOAD_STEM_HINT_RE = /上传|附件|提交文件|上交文件|图纸|拍照上传|绘[制图]|作图|AutoCAD|\\bCAD\\b|压缩包|\\.(?:dwg|dxf|docx?|xlsx?|pdf|zip|rar|7z|py|java|cpp|c|html|png|jpe?g)\\b/i;
    const UPLOAD_BTN_TEXT_RE = /添加附件|上传附件|上传文件|上传图片|上传图纸|选择文件|上传答案|上传作业|本地上传|点击上传/i;
    const MATERIAL_FILE_EXT_RE = /\\.(?:xlsx?|docx?|pdf|txt|csv|tsv|md|json|py|c|cpp|h|java|js|html|zip|rar|7z|dxf|dwg)(?:[?#]|$)/i;

    function detectUploadedAttachments(card) {
        if (!card) return [];
        const names = [];
        const seen = new Set();
        const pushName = (n) => {
            const c = clean(n);
            if (!c || c.length > 160 || seen.has(c)) return;
            if (/^(?:添加附件|上传附件|上传文件|选择文件|上传图片|删除|预览|下载)$/.test(c)) return;
            seen.add(c);
            names.push(c);
        };
        for (const inp of card.querySelectorAll('input[type="file"]')) {
            if (inp.files && inp.files.length > 0) {
                for (const f of inp.files) pushName(f.name);
            }
        }
        const isLikelyUploadedFileName = (text) => {
            const c = clean(text);
            if (!c || c.length > 160) return false;
            if (/支持|格式|大小|不超过|限制|点击上传|选择文件|请上传|允许上传|附件要求|上传说明/.test(c)) return false;
            return MATERIAL_FILE_EXT_RE.test(c) || /[a-zA-Z0-9_\\u4e00-\\u9fa5-]\\.[a-zA-Z][a-zA-Z0-9]{1,4}(?:$|\\s|\\)|）)/.test(c);
        };
        const explicitItemSel = '.file-item, .fileItem, .attachItem, .attach-item, [data-filename], [data-name], a[download], a[href*="download"], a[href*="ananas"]';
        const attachListAreas = Array.from(card.querySelectorAll(
            '.attachList, .fileList, .upload_list, .file-list, .answerAttach, [class*="attachList"], [class*="fileList"], [class*="uploadList"]',
        ));
        for (const area of attachListAreas) {
            for (const item of area.querySelectorAll('li, ' + explicitItemSel)) {
                if (!visible(item)) continue;
                const candidate = item.getAttribute?.('data-filename')
                    || item.getAttribute?.('data-name')
                    || item.getAttribute?.('title')
                    || clean(item.innerText || item.textContent);
                if (candidate && isLikelyUploadedFileName(candidate)) {
                    pushName(candidate.replace(/\\s*(?:删除|移除|预览|下载)\\s*$/g, ''));
                }
            }
        }
        const answerAreas = Array.from(card.querySelectorAll('.stem_answer, .Answer'));
        for (const area of answerAreas) {
            for (const item of area.querySelectorAll(explicitItemSel)) {
                if (!visible(item)) continue;
                const candidate = item.getAttribute?.('data-filename')
                    || item.getAttribute?.('data-name')
                    || item.getAttribute?.('title')
                    || clean(item.innerText || item.textContent);
                if (candidate && isLikelyUploadedFileName(candidate)) {
                    pushName(candidate.replace(/\\s*(?:删除|移除|预览|下载)\\s*$/g, ''));
                }
            }
        }
        return names;
    }

    function extractCardMaterialLinks(card, doc) {
        if (!card) return [];
        const links = [];
        const seen = new Set();
        const stemRoot = card.querySelector('.mark_name, .Zy_TItle, .stem_title, .question-title, .qtContent') || card;
        const baseHref = doc?.baseURI || doc?.location?.href || location.href;
        for (const a of stemRoot.querySelectorAll('a[href], [data-url], [data-href]')) {
            if (a.closest('.stem_answer, .Answer, .divText, .edui-editor, .attachList, .fileList')) continue;
            const rawHref = a.getAttribute('href') || a.getAttribute('data-url') || a.getAttribute('data-href') || '';
            if (!rawHref || /^(?:javascript:|#|mailto:)/i.test(rawHref.trim())) continue;
            let absUrl = '';
            try { absUrl = new URL(rawHref.trim(), baseHref).href; } catch { continue; }
            if (!/^https?:\\/\\//i.test(absUrl) || seen.has(absUrl)) continue;
            const label = clean(a.getAttribute('download') || a.getAttribute('title') || a.innerText || a.textContent);
            const looksLikeFile = MATERIAL_FILE_EXT_RE.test(absUrl)
                || MATERIAL_FILE_EXT_RE.test(label)
                || /download|ananas\\/file|cloud\\.chaoxing\\.com|objectid=/i.test(absUrl);
            if (!looksLikeFile) continue;
            seen.add(absUrl);
            let name = label;
            if (!name || !/\\.[a-z0-9]{1,6}$/i.test(name)) {
                try {
                    const seg = decodeURIComponent(new URL(absUrl).pathname.split('/').pop() || '');
                    if (seg && seg.includes('.')) name = seg;
                } catch { /* ignore */ }
            }
            links.push({ name: name || 'material', url: absUrl });
            if (links.length >= 5) break;
        }
        return links;
    }

    function detectCardUploadInfo(card, doc, titleText = '') {
        if (!card) {
            return {
                hasUploadControl: false,
                hasStandaloneUpload: false,
                stemAsksUpload: false,
                acceptExts: [],
                uploadHints: '',
                uploadedNames: [],
                materialLinks: [],
            };
        }
        const fileInputs = Array.from(card.querySelectorAll('input[type="file"]'))
            .filter((inp) => !inp.disabled && !inp.closest('.edui-toolbar, .edui-dialog'));
        const uploadButtons = Array.from(card.querySelectorAll(
            'button, a, label, span, div, [role="button"], .addAttach, .uploadBtn, .webuploader-pick',
        )).filter((el) => {
            if (!visible(el) || el.closest('.edui-toolbar, .edui-dialog')) return false;
            if (el.children.length > 3) return false;
            const txt = clean(el.innerText || el.textContent || el.getAttribute('title') || el.getAttribute('aria-label'));
            if (UPLOAD_BTN_TEXT_RE.test(txt) && txt.length <= 28) return true;
            const cls = String(el.className || '');
            return /\\b(addAttach|uploadBtn|webuploader-pick|add-attach|upload-attach|exam-upload)\\b/i.test(cls);
        });
        const hasStandaloneUpload = fileInputs.length > 0 || uploadButtons.length > 0;
        const hasUeditorAttach = Boolean(card.querySelector('.edui-for-attachment, .edui-for-insertimage, .edui-for-simpleupload'));
        const hasUploadControl = hasStandaloneUpload || hasUeditorAttach;

        const acceptSet = new Set();
        for (const inp of fileInputs) {
            const acc = String(inp.getAttribute('accept') || '');
            for (const tok of acc.split(/[,\\s]+/)) {
                const c = tok.trim().toLowerCase();
                if (c) acceptSet.add(c);
            }
        }
        const fullText = clean(titleText || card.innerText || '');
        const extMatches = fullText.match(/\\.(?:dwg|dxf|docx?|xlsx?|pdf|zip|rar|py|java|cpp|c|html|png|jpe?g)\\b/gi) || [];
        for (const m of extMatches) acceptSet.add(m.toLowerCase());

        const hintParts = [];
        for (const btn of uploadButtons.slice(0, 3)) {
            const t = clean(btn.innerText || btn.textContent || btn.getAttribute('title'));
            if (t) hintParts.push(t);
        }
        const uploadedNames = detectUploadedAttachments(card);
        const materialLinks = extractCardMaterialLinks(card, doc);
        const stemAsksUpload = UPLOAD_STEM_HINT_RE.test(fullText) || materialLinks.length > 0;

        return {
            hasUploadControl,
            hasStandaloneUpload,
            stemAsksUpload,
            acceptExts: Array.from(acceptSet).slice(0, 12),
            uploadHints: hintParts.join(' / ').slice(0, 120),
            uploadedNames,
            materialLinks,
        };
    }

    function detectCardQuestionKind(card) {
        if (!card) return '';
        const headEl = card.querySelector('.mark_name, .Zy_TItle, .stem_title, .question-title, .colorShallow, h3, h4');
        const headKind = extractNormalizedKind(headEl?.innerText || '')
            || extractNormalizedKind(card.innerText || '');
        if (headKind) return headKind;

        const attrCandidates = [
            card.getAttribute?.('typename'),
            card.getAttribute?.('data-typename'),
            card.getAttribute?.('qtype'),
            card.getAttribute?.('data-type'),
            card.getAttribute?.('type'),
        ];
        for (const holder of card.querySelectorAll('[typename], [qtype], [data-typename]')) {
            attrCandidates.push(
                holder.getAttribute('typename'),
                holder.getAttribute('qtype'),
                holder.getAttribute('data-typename'),
            );
        }
        for (const rawAttr of attrCandidates) {
            const norm = normalizeQuestionKind(rawAttr);
            if (norm) return norm;
        }

        // 查找分组大标题（如 “一、单选题（共20题，40分）”）
        const sectionAliasRe = new RegExp('(' + RAW_KIND_ALTERNATIVES + ')');
        let probe = card;
        for (let up = 0; up < 4 && probe; up++, probe = probe.parentElement) {
            let sib = probe.previousElementSibling;
            let hops = 0;
            while (sib && hops < 4) {
                if (sib.matches('h2, h3, .type_tit, .exam_type, .topicType, .mark_title, .tit')) {
                    const secKind = normalizeQuestionKind(clean(sib.innerText).match(sectionAliasRe)?.[1] || '');
                    if (secKind) return secKind;
                    break;
                }
                sib = sib.previousElementSibling;
                hops++;
            }
            const groupHead = probe.querySelector?.(':scope > h2, :scope > .type_tit, :scope > .exam_type, :scope > .topicType');
            if (groupHead) {
                const secKind = normalizeQuestionKind(clean(groupHead.innerText).match(sectionAliasRe)?.[1] || '');
                if (secKind) return secKind;
            }
        }

        // DOM 控件结构兜底推断（兼容完全无文字题型标签的试卷）
        const fields = editableFields(card);
        if (fields.length > 0) {
            const isLikelyBlank = fields.length > 1
                || Boolean(card.querySelector('.blankItemDiv, .blankItemInp, input[type="text"], .InpDIV'))
                || /_{2,}|（\\s*）|\\(\\s*\\)/.test(clean(headEl?.innerText || ''));
            return isLikelyBlank ? '填空题' : '简答题';
        }
        const tfOpts = optionElements(card, '判断题');
        if (tfOpts.length === 2 && tfOpts.every((o) => /^(对|错|正确|错误|true|false)$/i.test(clean(o.text)))) {
            return '判断题';
        }
        if (card.querySelector('input[type="checkbox"], .num_option_dx, .check_answer_dx')) {
            return '多选题';
        }
        if (optionElements(card, '单选题').length >= 2) {
            return '单选题';
        }
        if (detectCardUploadInfo(card, card.ownerDocument).hasStandaloneUpload) {
            return '操作题';
        }
        return '';
    }

    function extractObjectiveTitle(card, fallbackNode) {
        const stemEl = card.querySelector('.mark_name, .Zy_TItle, .stem_title, .question-title');
        if (stemEl && !stemEl.querySelector('.stem_answer, .Zy_ulTop, .answerBg')) {
            const title = stripTitleMeta(stemEl.innerText || stemEl.textContent);
            if (title) return title;
        }
        const full = card.innerText || '';
        let firstOption = full.search(/(?:^|\\n)\\s*A\\s*(?:[.、．]|\\n|$)/);
        if (firstOption < 0) {
            firstOption = full.search(/(?:^|\\n)\\s*(?:对|正确)(?:\\s|$)/);
        }
        const title = stripTitleMeta(firstOption >= 0 ? full.slice(0, firstOption) : (fallbackNode?.innerText || full));
        if (!title && cardHasContentImage(card)) return '[图片题干]';
        return title;
    }

    function extractQuestions(targetDocs = null) {
        const questions = [];
        const docsToScan = Array.isArray(targetDocs) && targetDocs.length ? targetDocs : courseDocuments();
        for (const doc of docsToScan) {
            if (!doc.body) continue;
            const seenCards = new Set();
            const isInsideSeenCard = (el) => {
                for (const sc of seenCards) {
                    if (sc === el || sc.contains(el)) return true;
                }
                return false;
            };

            // Pass 1：结构化题目容器提取（适配学习通考试 reVersionTestStartNew / mooc2-ans / 整卷及标准测验）
            const cardCandidates = Array.from(doc.querySelectorAll('.questionLi, .singleQuesId, .TiMu, .question-card, [data-qid]'))
                .filter((el) => visible(el));
            const outermostCards = cardCandidates.filter(
                (el) => !cardCandidates.some((other) => other !== el && other.contains(el)),
            );
            for (const card of outermostCards) {
                if (seenCards.has(card)) continue;
                const kind = detectCardQuestionKind(card);
                if (!kind) continue;

                if (OBJECTIVE_KINDS.has(kind)) {
                    const options = optionElements(card, kind);
                    if (options.length < 2 || options.length > 8) continue;
                    const title = extractObjectiveTitle(card, null);
                    if (!title || title.length > 2000 || options.some((option) => !option.text || option.text.length > 1000)) continue;
                    seenCards.add(card);
                    questions.push({ kind, category: 'objective', title, options, fields: [], card, doc });
                } else {
                    const fields = editableFields(card);
                    const title = extractNonObjectiveTitle(card, card.querySelector('.mark_name, .Zy_TItle, h3, h4'));
                    const uploadInfo = detectCardUploadInfo(card, doc, title);
                    if (!fields.length && !uploadInfo.hasStandaloneUpload) continue;
                    if (!title || title.length > 2000) continue;
                    seenCards.add(card);
                    const category = !fields.length
                        ? 'upload'
                        : (BLANK_KINDS.has(kind) ? 'blank' : 'subjective');
                    questions.push({
                        kind: kind || (category === 'upload' ? '操作题' : '简答题'),
                        category,
                        title,
                        options: [],
                        fields: category === 'upload' ? [] : (category === 'blank' ? fields.slice(0, 20) : [fields[0]]),
                        uploadInfo,
                        card,
                        doc,
                    });
                }
            }

            // Pass 2：文本节点兜底扫描（兼容无标准外层容器的页面）
            const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
                const kind = extractNormalizedKind(node.textContent);
                if (!kind || !visible(node.parentElement) || isInsideSeenCard(node.parentElement)) continue;

                if (OBJECTIVE_KINDS.has(kind)) {
                    let card = node.parentElement;
                    let options = [];
                    for (let depth = 0; card && depth < 9; depth++, card = card.parentElement) {
                        if (seenCards.has(card) || isInsideSeenCard(card)) { card = null; break; }
                        const cardText = clean(card.innerText);
                        const kinds = cardText.match(new RegExp(kindPattern.source, 'g')) || [];
                        if (kinds.length > 1) break;
                        options = optionElements(card, kind);
                        if (options.length >= 2 && options.length <= 8) break;
                    }
                    if (!card || options.length < 2 || options.length > 8 || seenCards.has(card)) continue;
                    seenCards.add(card);
                    const title = extractObjectiveTitle(card, node.parentElement);
                    if (!title || title.length > 2000 || options.some((option) => !option.text || option.text.length > 1000)) continue;
                    questions.push({ kind, category: 'objective', title, options, fields: [], card, doc });
                } else {
                    // 填空题 / 简答题 / 主观题
                    let card = node.parentElement;
                    let bestCard = null;
                    let bestFields = [];
                    let bestUploadCard = null;
                    for (let depth = 0; card && card !== doc.body && card.tagName !== 'FORM' && depth < 10; depth++, card = card.parentElement) {
                        if (seenCards.has(card) || isInsideSeenCard(card)) break;
                        const cardText = clean(card.innerText);
                        const kinds = cardText.match(new RegExp(kindPattern.source, 'g')) || [];
                        if (kinds.length > 1) break;
                        const fields = editableFields(card);
                        if (fields.length > bestFields.length) {
                            bestCard = card;
                            bestFields = fields;
                        }
                        if (!bestUploadCard && detectCardUploadInfo(card, doc).hasStandaloneUpload) {
                            bestUploadCard = card;
                        }
                        if (bestCard && card.matches('.questionLi, .TiMu, .singleQuesId, .question-card, [data-qid]')) {
                            break;
                        }
                        if (bestCard && depth >= 2 && fields.length === bestFields.length) {
                            // 继续向上再窥探 1 层看是否有更多填空（如多空填空题）
                            const nextParent = card.parentElement;
                            if (!nextParent || nextParent === doc.body || nextParent.tagName === 'FORM') break;
                            const nextKinds = clean(nextParent.innerText).match(new RegExp(kindPattern.source, 'g')) || [];
                            if (nextKinds.length > 1 || editableFields(nextParent).length <= bestFields.length) break;
                        }
                    }
                    const chosenCard = bestCard || bestUploadCard;
                    if (!chosenCard || seenCards.has(chosenCard)) continue;
                    const title = extractNonObjectiveTitle(chosenCard, node.parentElement);
                    if (!title || title.length > 2000) continue;
                    const uploadInfo = detectCardUploadInfo(chosenCard, doc, title);
                    if (!bestFields.length && !uploadInfo.hasStandaloneUpload) continue;
                    seenCards.add(chosenCard);
                    const category = !bestFields.length
                        ? 'upload'
                        : (BLANK_KINDS.has(kind) ? 'blank' : 'subjective');
                    questions.push({
                        kind,
                        category,
                        title,
                        options: [],
                        fields: category === 'upload' ? [] : (category === 'blank' ? bestFields.slice(0, 20) : [bestFields[0]]),
                        uploadInfo,
                        card: chosenCard,
                        doc,
                    });
                }
            }
        }
        return questions;
    }

    function examQuestionSignature(q) {
        const qid = clean(
            q.card?.getAttribute?.('data-qid') ||
            q.card?.getAttribute?.('data') ||
            q.card?.id ||
            q.card?.querySelector?.('input[name]')?.getAttribute?.('name') ||
            '',
        );
        const optPart = q.category === 'objective'
            ? q.options.map((o) => o.letter + ':' + o.text.slice(0, 30)).join(',')
            : ('fields:' + (q.fields?.length || 0));
        return (qid ? ('qid:' + qid + '|') : '') + q.kind + '|' + q.title.slice(0, 200) + '|' + optPart;
    }

    function extractExamQuestionNo(q, fallbackSeq) {
        try {
            const titleEl = q.card?.querySelector?.('.mark_name, .Zy_TItle, .stem_title, .question-title, h3, h4');
            const raw = clean(titleEl?.innerText || q.card?.innerText || '').slice(0, 48);
            const m = raw.match(/^(?:第\\s*)?(\\d{1,4})\\s*(?:[.、．\\s【\\[（(]|题)/);
            if (m) {
                const n = Number(m[1]);
                if (Number.isInteger(n) && n >= 1 && n <= 9999) return n;
            }
        } catch { /* ignore */ }
        return fallbackSeq;
    }

    function detectExamDraft(q) {
        if (q.category === 'objective') {
            const letters = q.options.filter((o) => isOptionSelected(o.element)).map((o) => o.letter);
            if (letters.length > 0) {
                return { hasDraft: true, answer: letters.join(''), letters };
            }
            return { hasDraft: false };
        }
        if (q.category === 'blank') {
            const blanks = q.fields.map((f) => readEditableFieldText(f));
            if (blanks.some((b) => Boolean(b))) {
                return { hasDraft: true, answer: blanks.map((b) => b || '(空)').join(' | '), blanks };
            }
            return { hasDraft: false };
        }
        if (q.category === 'upload') {
            const files = detectUploadedAttachments(q.card);
            if (files.length > 0) {
                return { hasDraft: true, answer: '已传附件：' + files.join(', '), files };
            }
            return { hasDraft: false };
        }
        const text = readEditableFieldText(q.fields[0]);
        const uploaded = q.uploadInfo?.hasUploadControl ? detectUploadedAttachments(q.card) : [];
        if (text || uploaded.length > 0) {
            const combined = uploaded.length > 0
                ? (text ? (text.slice(0, 48) + ' + 附件:' + uploaded.join(', ')) : ('已传附件：' + uploaded.join(', ')))
                : (text.length > 80 ? (text.slice(0, 77) + '...') : text);
            return {
                hasDraft: true,
                answer: combined,
                text,
            };
        }
        return { hasDraft: false };
    }

    function formatExamLocalAnswer(ans) {
        if (!ans) return '';
        if (Array.isArray(ans.letters) && ans.letters.length) return ans.letters.join('');
        if (Array.isArray(ans.blanks) && ans.blanks.length) {
            const joined = ans.blanks.join(' | ');
            return joined.length > 80 ? (joined.slice(0, 77) + '...') : joined;
        }
        if (typeof ans.text === 'string' && ans.text.trim()) {
            const flat = clean(ans.text);
            return flat.length > 80 ? (flat.slice(0, 77) + '...') : flat;
        }
        return '';
    }

    function startWhenReady() {
        if (INITIAL_OPTIONS.mode === 'exam') {
            // 考试辅助模式取消 40 秒等待上限：立即初始化控制器并持续待命，等待用户自由进入考场
            initializeAgent();
            return;
        }
        let attempts = 0;
        const maxAttempts = 45;
        PAGE[BOOT_KEY] = setInterval(() => {
            const tree = document.querySelector('#coursetree');
            const hasTreeItems = Boolean(tree && tree.querySelector('.posCatalog_select'));
            const hasCards = Boolean(document.querySelector('iframe[src*="/knowledge/cards"]'));
            if (tree && (hasTreeItems || hasCards || attempts >= 8)) {
                clearInterval(PAGE[BOOT_KEY]);
                PAGE[BOOT_KEY] = null;
                initializeAgent();
                return;
            }
            attempts++;
            if (attempts >= maxAttempts) {
                clearInterval(PAGE[BOOT_KEY]);
                PAGE[BOOT_KEY] = null;
                emitLog('error', '未检测到课程目录（#coursetree），请确认当前处于学习通课程播放页');
            }
        }, 1000);
    }

    function initializeAgent() {
        const attemptedQuizzes = new Set();
        let quizBusy = false;
        let stopped = false;

        const agent = {
            configs: {
                mode: INITIAL_OPTIONS.mode,
                playbackRate: INITIAL_OPTIONS.playbackRate,
                autoplay: true,
                retryInterval: 2000,
                maxRetries: 45,
                videoCheckInterval: 1000,
                guardNoProgressMs: 7000,
                guardResumeCooldownMs: 1500,
                autoAdvanceNoVideo: INITIAL_OPTIONS.autoAdvanceNoVideo,
                autoCompleteDocAudio: INITIAL_OPTIONS.autoCompleteDocAudio !== false,
                docStepMs: Number(INITIAL_OPTIONS.docStepMs) || 1400,
                autoSubmit: INITIAL_OPTIONS.autoSubmit,
                confirmSubjective: INITIAL_OPTIONS.confirmSubjective,
                osMuted: Boolean(INITIAL_OPTIONS.osMuted),
                examBatchSize: Math.max(1, Math.min(25, Number(INITIAL_OPTIONS.examBatchSize) || 12)),
                examAutoNext: Boolean(INITIAL_OPTIONS.examAutoNext),
                examAutoSubmit: Boolean(INITIAL_OPTIONS.examAutoSubmit),
                examSubmitRequireNoError: INITIAL_OPTIONS.examSubmitRequireNoError !== false,
                examHasDoubtReview: Boolean(INITIAL_OPTIONS.examHasDoubtReview),
                examAutoEnter: Boolean(INITIAL_OPTIONS.examAutoEnter),
            },
            _state: 'idle',
            _manualPaused: false,
            _videoEl: null,
            _activeAudioEl: null,
            _completedVideos: new WeakSet(),
            _completedAudio: new WeakSet(),
            _completedDocs: new WeakSet(),
            _forceMutedMedia: new WeakSet(),
            _videoQuizAttempts: new WeakMap(),
            _docAudioTaskGen: 0,
            _navGen: 0,
            _liveTaskBusy: false,
            _pageGuards: null,
            _treeContainerEl: null,
            _isPlaying: false,
            _checkInterval: null,
            _telemetryInterval: null,
            _eventVideoEl: null,
            _boundVideoHandlers: null,
            _nextUnitPending: false,
            _chapterAdvanceTimes: 0,
            _tryTimes: 0,
            _stepSwitchAt: 0,
            _stepSwitchPending: false,
            _stepSwitchAttempts: 0,
            _lastStepSwitchKey: '',
            _delayedNextUnitTimer: null,
            _timers: new Set(),
            _playInFlight: false,
            _guardLastTime: 0,
            _guardLastWallTs: 0,
            _guardLastResumeTs: 0,
            _pauseWithoutProgressCount: 0,
            _lastPauseVideoTime: -1,
            _rateResetCount: 0,
            _rateResetWindowStart: 0,
            _lastRateApplyTs: 0,
            _frameGuards: [],
            _activeQuizQuestions: null,
            _videoQuizBusy: false,
            _examSolvedSignatures: new Set(INITIAL_OPTIONS.examSolvedSignatures || []),
            _examAttachmentCards: new Map(),
            _examBatchBusy: false,
            _examPollBusy: false,
            _examEnteredOnce: false,
            _examWaitLogged: false,
            _examEmptyDiagUrl: '',
            _examSeqCounter: 0,
            _examMonitorInterval: null,
            _examSubmitted: Boolean(INITIAL_OPTIONS.examAlreadySubmitted),
            _examLastNextClickSig: '',
            _examLastNextClickAt: 0,
            _examSameSigClickCount: 0,
            _examSubmitBlockedWarnedSig: '',
            _examAutoEnterAttempts: 0,
            _examAntiCheatBlocked: false,
            _examPendingUploads: new Set(),
            _examUploadPauseWarnedSig: '',
            _cellData: {
                cells: 0,
                nCells: 0,
                completedUnits: 0,
                currentUnitGlobalIndex: 0,
                currentCellIndex: 0,
                currentNCellIndex: 0,
                currentVideoTitle: '',
                currentParentChapterTitle: '',
                chapterOutline: '',
            },

            _scheduleTimer(fn, ms) {
                const id = setTimeout(() => {
                    this._timers.delete(id);
                    if (stopped) return;
                    fn();
                }, ms);
                this._timers.add(id);
                return id;
            },

            _clearAllTimers() {
                for (const id of this._timers) {
                    clearTimeout(id);
                }
                this._timers.clear();
                if (this._delayedNextUnitTimer) {
                    clearTimeout(this._delayedNextUnitTimer);
                    this._delayedNextUnitTimer = null;
                }
            },

            _setState(nextState) {
                if (stopped) return;
                this._state = nextState;
                this._pushTelemetry();
            },

            getSnapshot() {
                const isExam = this.configs.mode === 'exam';
                if (!isExam) {
                    try { this._initCellData(true); } catch { /* ignore */ }
                }
                const video = isExam ? null : (this._getVideoEl() || (this._activeAudioEl?.isConnected ? this._activeAudioEl : null));
                const totalUnits = this._cellData.nCells || 0;
                const completedUnits = this._cellData.completedUnits || 0;
                const coursePercent = totalUnits > 0
                    ? Math.min(100, Math.round((completedUnits / totalUnits) * 100))
                    : 0;
                return {
                    type: 'telemetry',
                    mode: this.configs.mode,
                    state: this._state,
                    stepTitle: this.configs.mode === 'exam'
                        ? (this._state === 'exam_waiting'
                            ? '等待进入考场'
                            : (this._state === 'exam_submitting'
                                ? '复核达标，自动交卷中'
                                : (this._state === 'exam_submitted'
                                    ? '已完成交卷'
                                    : (this._state === 'exam_ready'
                                        ? (this.configs.examAutoSubmit ? '当前屏已审核完成' : '等待人工核对交卷')
                                        : '考试辅助'))))
                        : (this._currentStepTitle() || ''),
                    chapterIndex: this._cellData.currentCellIndex + 1,
                    totalChapters: this._cellData.cells,
                    unitIndex: this._cellData.currentUnitGlobalIndex || (this._cellData.currentNCellIndex + 1),
                    totalUnits,
                    completedUnits,
                    coursePercent,
                    title: this._cellData.currentVideoTitle || document.title || '',
                    playbackRate: this.configs.playbackRate,
                    autoAdvanceNoVideo: this.configs.autoAdvanceNoVideo,
                    autoSubmit: this.configs.autoSubmit,
                    manualPaused: this._manualPaused,
                    url: this._getCurrentStudyUrl(),
                    video: video ? {
                        found: true,
                        paused: Boolean(video.paused),
                        ended: Boolean(video.ended),
                        readyState: Number(video.readyState || 0),
                        currentTime: Number(video.currentTime || 0),
                        duration: Number.isFinite(video.duration) ? Number(video.duration) : 0,
                        playbackRate: Number(video.playbackRate || this.configs.playbackRate),
                        muted: Boolean(video.muted),
                    } : {
                        found: false,
                        paused: true,
                        ended: false,
                        readyState: 0,
                        currentTime: 0,
                        duration: 0,
                        playbackRate: this.configs.playbackRate,
                        muted: true,
                    },
                };
            },

            _pushTelemetry() {
                sendToHost(this.getSnapshot());
            },

            _startTelemetry() {
                if (this._telemetryInterval) clearInterval(this._telemetryInterval);
                this._pushTelemetry();
                this._telemetryInterval = setInterval(() => {
                    if (!stopped) this._pushTelemetry();
                }, 1000);
            },

            run() {
                stopped = false;
                this._navGen++;
                this._docAudioTaskGen = 0;
                this._stepSwitchAttempts = 0;
                this._lastStepSwitchKey = '';
                this._clearAllTimers();
                this._playInFlight = false;
                this._liveTaskBusy = false;
                this._manualPaused = false;
                this._nextUnitPending = false;
                this._chapterAdvanceTimes = 0;
                this._tryTimes = 0;
                this._rateResetCount = 0;
                this._rateResetWindowStart = 0;
                this._videoQuizAttempts = new WeakMap();
                if (this.configs.mode !== 'exam') {
                    try { this._getTreeContainer(); this._initCellData(); } catch (err) { throw err; }
                    this._videoEl = null;
                    this._getVideoEl();
                } else {
                    this._videoEl = null;
                }
                this._clearCheckInterval();
                this._startTelemetry();
                emitLog('success', '页面控制器已接管（模式：' + (this.configs.mode === 'exam' ? '考试辅助' : this.configs.mode === 'full' ? '完整版 V3+DeepSeek' : 'V3 纯视频模式') + '）');
                if (this.configs.mode !== 'exam') {
                    emitLog('info', '当前学习步骤：' + (this._currentStepTitle() || '识别中'));
                }
                this.play();
            },

            setSpeed(rate) {
                const num = Number(rate);
                if (!Number.isFinite(num) || num < 0.5 || num > 16) return false;
                this.configs.playbackRate = num;
                const video = this._getVideoEl();
                if (video) {
                    this._applyPlaybackRate(video);
                }
                emitLog('info', '已调整播放倍速为 ' + num + 'x');
                this._pushTelemetry();
                return true;
            },

            _applyPlaybackRate(video) {
                if (!video) return;
                const rate = Number(this.configs.playbackRate) || 1.0;
                try {
                    video.defaultPlaybackRate = rate;
                    if (Math.abs((video.playbackRate || 1) - rate) > 0.05) {
                        video.playbackRate = rate;
                    }
                } catch {
                    // ignore
                }
            },

            _getVideoFramePopupText(video) {
                try {
                    const doc = video?.ownerDocument;
                    if (!doc) return '';
                    const els = Array.from(doc.querySelectorAll('.vjs-error-display, .toolTipBox, .toolTipBox1, .ans-videoquiz, .maskDiv, .vjs-modal-dialog'));
                    for (const el of els) {
                        if (!visible(el)) continue;
                        const txt = clean(el.innerText);
                        if (txt && txt !== 'This is a modal window.') return txt.slice(0, 100);
                    }
                } catch {
                    // ignore
                }
                return '';
            },

            _currentChapterId() {
                try {
                    const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
                        .find((frame) => frame.getClientRects().length > 0);
                    if (cardsFrame) {
                        const kid = new URL(cardsFrame.getAttribute('src'), location.href).searchParams.get('knowledgeid');
                        if (kid && /^\\d+$/.test(kid)) return kid;
                    }
                    const activeId = document.querySelector('#coursetree .posCatalog_active')?.id || '';
                    const m = activeId.match(/(\\d{5,})/);
                    if (m) return m[1];
                    const inpVal = document.querySelector('#chapterIdid, input[name="chapterId"]')?.value || '';
                    if (/^\\d+$/.test(inpVal)) return inpVal;
                } catch {
                    // ignore
                }
                return '';
            },

            _getCurrentStudyUrl() {
                try {
                    const u = new URL(location.href);
                    const cid = this._currentChapterId();
                    if (cid && u.searchParams.has('chapterId')) {
                        u.searchParams.set('chapterId', cid);
                    }
                    return u.href;
                } catch {
                    return location.href;
                }
            },

            _inspectCardsAttachments() {
                const cardsFrame = getVisibleCardsFrame();
                if (!cardsFrame) {
                    return {
                        hasCardsFrame: false,
                        ready: false,
                        hasMArg: false,
                        hasVideo: false,
                        hasWork: false,
                        hasUnfinishedJob: false,
                        allVideosPassed: false,
                        allWorksPassed: false,
                        isEmptyCards: false,
                        nonVideoLabel: '',
                    };
                }
                try {
                    const cd = cardsFrame.contentDocument;
                    const cw = cardsFrame.contentWindow;
                    if (!cd || cd.readyState === 'loading' || cd.location?.href === 'about:blank') {
                        return {
                            hasCardsFrame: true,
                            ready: false,
                            hasMArg: false,
                            hasVideo: false,
                            hasWork: false,
                            hasUnfinishedJob: false,
                            allVideosPassed: false,
                            allWorksPassed: false,
                            isEmptyCards: false,
                            nonVideoLabel: '',
                        };
                    }
                    const mArg = cw?.mArg;
                    const hasMArg = Boolean(mArg && typeof mArg === 'object');
                    if (cd.readyState !== 'complete' && !hasMArg) {
                        return {
                            hasCardsFrame: true,
                            ready: false,
                            hasMArg: false,
                            hasVideo: false,
                            hasWork: false,
                            hasUnfinishedJob: false,
                            allVideosPassed: false,
                            allWorksPassed: false,
                            isEmptyCards: false,
                            nonVideoLabel: '',
                        };
                    }
                    const atts = Array.isArray(mArg?.attachments) ? mArg.attachments : [];
                    const hasVideo = atts.some((a) => a?.type === 'video') ||
                        Boolean(cd.querySelector('iframe.ans-insertvideo-online, iframe[src*="/video/"], video'));
                    const workAtts = atts.filter((a) => /^(workid|work)$/i.test(String(a?.type || '')));
                    const hasWorkDom = Boolean(
                        cd.querySelector('iframe[src*="/work/"], iframe[src*="work-do-home"], iframe[src*="dowork"], .questionLi, .TiMu, .singleQuesId, .question-card') ||
                        findQuizSubmitButton(cd),
                    );
                    const hasWork = workAtts.length > 0 || hasWorkDom;
                    const attachCards = Array.from(cd.querySelectorAll('.ans-attach-ct'));
                    const allDomCardsFinished = attachCards.length > 0 && attachCards.every((c) => c.classList.contains('ans-job-finished'));
                    const hasUnfinishedJob = !allDomCardsFinished && atts.some((a) => Boolean(a?.job) && !a?.isPassed);
                    const videoAtts = atts.filter((a) => a?.type === 'video');
                    const allVideosPassed = videoAtts.length > 0 && videoAtts.every((a) => Boolean(a?.isPassed));
                    const workDomCards = attachCards.filter((c) =>
                        Boolean(c.querySelector('iframe[src*="/work/"], iframe[src*="work-do-home"], iframe[src*="dowork"]')),
                    );
                    const allWorksPassed = (workAtts.length > 0 && workAtts.every((a) => Boolean(a?.isPassed))) ||
                        (workDomCards.length > 0 && workDomCards.every((c) => c.classList.contains('ans-job-finished')));

                    const cardsText = clean(cd.body?.innerText || '');
                    const hasAnySubFrame = Boolean(cd.querySelector('iframe'));
                    const isEmptyCards = Boolean(
                        !hasVideo &&
                        !hasWork &&
                        attachCards.length === 0 &&
                        !hasAnySubFrame &&
                        (
                            (hasMArg && atts.length === 0) ||
                            /^(?:暂无内容|暂无数据|暂无题目|无内容|空|)$/.test(cardsText)
                        ),
                    );

                    let nonVideoLabel = '';
                    if (!hasVideo && !hasWork) {
                        const types = atts.map((a) => String(a?.type || '').toLowerCase());
                        if (isEmptyCards) {
                            nonVideoLabel = cardsText ? ('空白页（' + cardsText.slice(0, 20) + '）') : '空白页';
                        } else if (types.includes('vote') || cd.querySelector('iframe[src*="/vote/"]')) {
                            nonVideoLabel = '调查问卷';
                        } else if (types.some((t) => /^(document|ppt|pptx|pdf)$/.test(t)) || cd.querySelector('iframe[src*="/pdf/"], iframe[src*="/doc/"]')) {
                            nonVideoLabel = '文档/PPT';
                        } else if (types.includes('audio') || cd.querySelector('iframe[src*="/audio/"]')) {
                            nonVideoLabel = '音频';
                        } else if (types.some((t) => /^(read|book|chapter)$/.test(t))) {
                            nonVideoLabel = '阅读材料';
                        } else if (types.includes('live')) {
                            nonVideoLabel = '直播';
                        } else {
                            nonVideoLabel = '图文/阅读页';
                        }
                    }
                    return {
                        hasCardsFrame: true,
                        ready: true,
                        hasMArg,
                        hasVideo,
                        hasWork,
                        hasUnfinishedJob,
                        allVideosPassed,
                        allWorksPassed,
                        isEmptyCards,
                        nonVideoLabel,
                    };
                } catch {
                    return {
                        hasCardsFrame: true,
                        ready: false,
                        hasMArg: false,
                        hasVideo: false,
                        hasWork: false,
                        hasUnfinishedJob: false,
                        allVideosPassed: false,
                        allWorksPassed: false,
                        isEmptyCards: false,
                        nonVideoLabel: '',
                    };
                }
            },

            _isDoubleSpeedForbidden() {
                try {
                    const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
                        .find((frame) => frame.getClientRects().length > 0);
                    const mArg = cardsFrame?.contentWindow?.mArg;
                    if (!mArg) return false;
                    const atts = Array.isArray(mArg.attachments) ? mArg.attachments : [];
                    const unfinishedVideo = atts.find((a) => a?.type === 'video' && !a?.isPassed);
                    if (unfinishedVideo && Number(unfinishedVideo.property?.doublespeed) === 0) return true;
                } catch {
                    // ignore
                }
                return false;
            },

            _prepareQuestionShot(questionId, sliceIndex = 0) {
                const list = this._activeQuizQuestions;
                if (!Array.isArray(list)) return null;
                const q = list[Number(questionId) - 1];
                if (!q?.card?.isConnected) return null;
                try {
                    const card = q.card;
                    const slice = Math.max(0, Number(sliceIndex) || 0);
                    const fixedTop = getFixedTopBarHeight();
                    const topSafeMargin = Math.max(16, fixedTop + 14);
                    const topBottomMargin = 16;

                    // 逐层向上仅滚动真正存在纵向滚动条的容器与窗口，绝不对自动增高的整块 iframe 调用 frameElement.scrollIntoView
                    let curNode = card;
                    let curWin = card.ownerDocument?.defaultView;
                    while (curWin) {
                        const isTop = curWin === window.top;
                        const safeTop = isTop ? topSafeMargin : 12;
                        const safeBottom = Math.max(safeTop + 100, (curWin.innerHeight || 720) - (isTop ? topBottomMargin : 12));
                        const usableH = Math.max(120, safeBottom - safeTop);

                        let p = curNode.parentElement;
                        while (p && p !== curWin.document.body && p !== curWin.document.documentElement) {
                            const cs = curWin.getComputedStyle(p);
                            if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 5) {
                                const pr = p.getBoundingClientRect();
                                const cr = rectInWindow(card, curWin);
                                const boxUsable = Math.max(100, pr.height - 24);
                                const step = Math.max(160, boxUsable - 70);
                                let desiredTop;
                                if (slice > 0) {
                                    desiredTop = pr.top + 12 - slice * step;
                                } else if (cr.height <= boxUsable) {
                                    desiredTop = pr.top + 12 + Math.floor((boxUsable - cr.height) / 2);
                                } else {
                                    desiredTop = pr.top + 12;
                                }
                                const delta = cr.top - desiredTop;
                                const nextTop = Math.max(0, Math.min(p.scrollHeight - p.clientHeight, p.scrollTop + delta));
                                if (Math.abs(nextTop - p.scrollTop) >= 1) {
                                    p.scrollTop = nextTop;
                                }
                            }
                            p = p.parentElement;
                        }

                        const se = curWin.document.scrollingElement || curWin.document.documentElement || curWin.document.body;
                        if (se && se.scrollHeight > se.clientHeight + 5) {
                            const cr = rectInWindow(card, curWin);
                            const step = Math.max(180, usableH - 70);
                            let desiredTop;
                            if (slice > 0) {
                                desiredTop = safeTop - slice * step;
                            } else if (cr.height <= usableH) {
                                desiredTop = safeTop + Math.floor((usableH - cr.height) / 2);
                            } else {
                                desiredTop = safeTop;
                            }
                            const delta = cr.top - desiredTop;
                            const maxScroll = Math.max(0, se.scrollHeight - se.clientHeight);
                            const nextScroll = Math.max(0, Math.min(maxScroll, se.scrollTop + delta));
                            if (Math.abs(nextScroll - se.scrollTop) >= 1) {
                                se.scrollTop = nextScroll;
                            }
                        }

                        if (isTop) break;
                        curNode = curWin.frameElement;
                        if (!curNode) break;
                        curWin = curWin.parent;
                    }

                    const shotRect = getTopViewportRect(card, fixedTop > 0 ? fixedTop + 2 : 0);
                    if (!shotRect) return null;
                    const unclipped = rectInWindow(card, window.top);
                    const visibleBottom = shotRect.y + shotRect.height;
                    const hasMoreBelow = (unclipped.bottom > visibleBottom + 12) && slice < 2;
                    return {
                        ...shotRect,
                        fixedTop,
                        sliceIndex: slice,
                        unclippedTop: Math.round(unclipped.top),
                        unclippedBottom: Math.round(unclipped.bottom),
                        hasMoreBelow,
                    };
                } catch {
                    return null;
                }
            },

            async _handleInVideoQuiz(vqEl, video) {
                if (this._videoQuizBusy || stopped || !vqEl) return;
                const rawText = clean(vqEl.innerText);
                let prev = this._videoQuizAttempts.get(vqEl);
                if (!prev || (rawText && prev.text && prev.text !== rawText)) {
                    prev = { count: 0, lastAt: 0, alerted: false, text: rawText };
                }
                if (prev.count >= 2) {
                    if (!prev.alerted) {
                        prev.alerted = true;
                        this._videoQuizAttempts.set(vqEl, prev);
                        this._isPlaying = false;
                        this._clearCheckInterval();
                        this._setState('stopped');
                        const msg = '视频中途弹题连续 2 次未能通过，已停止自动重试以防重复消耗 Token，请人工处理后继续';
                        emitLog('error', msg);
                        sendToHost({ type: 'alert', alertType: 'pausedOrError', message: msg });
                    }
                    return;
                }
                if (prev.lastAt > 0 && Date.now() - prev.lastAt < 4000) return;
                prev.count++;
                prev.lastAt = Date.now();
                prev.text = rawText;
                this._videoQuizAttempts.set(vqEl, prev);
                this._videoQuizBusy = true;
                try {
                    const doc = vqEl.ownerDocument;
                    emitLog('info', '检测到视频中途弹题：' + rawText.slice(0, 80));

                    const inputs = Array.from(vqEl.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
                    const submitBtn = vqEl.querySelector('.ans-videoquiz-submit')
                        || findButton(doc, '提交')
                        || findButton(doc, 'Submit')
                        || Array.from(vqEl.querySelectorAll('button, a, input[type="button"]')).find((el) => visible(el) && /提交|Submit/i.test(clean(el.innerText || el.value)));

                    if (!inputs.length || !submitBtn) {
                        emitLog('warn', '视频弹题未找到可点击选项或提交按钮，尝试直接恢复播放');
                        this._tryResumePlayback('videoquiz-fallback');
                        return;
                    }

                    const isMulti = inputs.some((inp) => inp.type === 'checkbox');
                    const options = inputs.map((inp, idx) => {
                        const row = inp.closest('li, label, div') || inp.parentElement;
                        const letter = String.fromCharCode(65 + idx);
                        const txt = clean(row?.innerText || '').replace(/^[A-H][.、．]?\\s*/i, '') || letter;
                        return { letter, text: txt, input: inp, row };
                    });

                    // 先尝试请求 DeepSeek 作答（若未配置或出错则自动顺序试错，视频弹题支持有限次重试）
                    let triedFirst = [];
                    try {
                        const titleText = rawText.replace(/(?:^|\\s)A[.、．][\\s\\S]*$/, '').replace(/^(True or false|单选题|多选题|判断题)\\s*/i, '').trim() || rawText.slice(0, 200);
                        const qType = isMulti ? '多选题' : (options.length === 2 ? '判断题' : '单选题');
                        const dsRes = await askHost('askDeepSeek', {
                            questions: [{
                                id: 1,
                                type: qType,
                                question: titleText,
                                options: options.map((o) => ({ letter: o.letter, text: o.text })),
                            }],
                            hasEncryptedFont: false,
                            needsVision: false,
                            isVideoQuiz: true,
                        }, 30000);
                        const letters = dsRes?.answers?.[0]?.letters;
                        if (Array.isArray(letters) && letters.length) {
                            triedFirst = letters;
                        }
                    } catch {
                        // ignore and fallback to sequential try
                    }

                    const tryLetters = async (letters) => {
                        for (const o of options) {
                            if (o.input.checked) {
                                o.input.checked = false;
                            }
                        }
                        for (const l of letters) {
                            const opt = options.find((o) => o.letter === l);
                            if (opt) {
                                opt.input.click();
                                if (!opt.input.checked) opt.input.checked = true;
                            }
                        }
                        await sleep(150);
                        submitBtn.click();
                        await sleep(900);
                        return !visible(vqEl);
                    };

                    if (triedFirst.length && await tryLetters(triedFirst)) {
                        this._videoQuizAttempts.delete(vqEl);
                        emitLog('success', '视频中途弹题已通过（答案：' + triedFirst.join('') + '），继续播放');
                        this._tryResumePlayback('videoquiz-passed');
                        return;
                    }

                    // 顺序尝试备选选项直到答对关闭弹题（多选题自动枚举全部非空组合，防止 AB/ABC 漏试）
                    const candidates = [];
                    if (isMulti && options.length >= 2 && options.length <= 5) {
                        const lettersAll = options.map((o) => o.letter);
                        const totalMasks = (1 << lettersAll.length) - 1;
                        for (let mask = 1; mask <= totalMasks; mask++) {
                            const combo = [];
                            for (let b = 0; b < lettersAll.length; b++) {
                                if (mask & (1 << b)) combo.push(lettersAll[b]);
                            }
                            candidates.push(combo);
                        }
                        candidates.sort((a, b) => a.length - b.length);
                    } else {
                        for (const o of options) candidates.push([o.letter]);
                        if (isMulti && options.length >= 2) {
                            candidates.push(options.map((o) => o.letter));
                        }
                    }
                    for (const cand of candidates) {
                        if (stopped || !visible(vqEl)) break;
                        if (triedFirst.length && cand.join('') === triedFirst.join('')) continue;
                        if (await tryLetters(cand)) {
                            this._videoQuizAttempts.delete(vqEl);
                            emitLog('success', '视频中途弹题已通过（答案：' + cand.join('') + '），继续播放');
                            this._tryResumePlayback('videoquiz-passed');
                            return;
                        }
                    }
                    if (!stopped && !visible(vqEl)) {
                        this._videoQuizAttempts.delete(vqEl);
                        this._tryResumePlayback('videoquiz-resume');
                    } else if (!stopped && prev.count >= 2) {
                        prev.alerted = true;
                        this._videoQuizAttempts.set(vqEl, prev);
                        this._isPlaying = false;
                        this._clearCheckInterval();
                        this._setState('stopped');
                        const msg = '视频中途弹题未能自动关闭，已暂停以防无限重试，请人工处理后继续';
                        emitLog('error', msg);
                        sendToHost({ type: 'alert', alertType: 'pausedOrError', message: msg });
                    }
                } catch (err) {
                    if (!stopped) emitLog('warn', '视频弹题处理异常：' + (err?.message || err));
                } finally {
                    this._videoQuizBusy = false;
                }
            },

            _spoofDocVisible(doc) {
                if (!doc) return;
                try {
                    Object.defineProperty(doc, 'hidden', { configurable: true, get: () => false });
                    Object.defineProperty(doc, 'webkitHidden', { configurable: true, get: () => false });
                    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'visible' });
                } catch {
                    // ignore
                }
            },

            _bindIframeGuards(video) {
                const targets = [];
                try {
                    const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
                        .find((frame) => frame.getClientRects().length > 0);
                    if (cardsFrame?.contentDocument) {
                        targets.push({ doc: cardsFrame.contentDocument, win: cardsFrame.contentWindow });
                    }
                    if (video?.ownerDocument && video.ownerDocument !== document) {
                        targets.push({ doc: video.ownerDocument, win: video.ownerDocument.defaultView });
                    }
                } catch {
                    // ignore
                }
                for (const t of targets) {
                    if (!t.doc || this._frameGuards.some((g) => g.doc === t.doc)) continue;
                    this._spoofDocVisible(t.doc);
                    const preventPause = (e) => {
                        e.stopImmediatePropagation();
                        e.stopPropagation();
                        e.preventDefault();
                    };
                    const resumeNow = (e) => {
                        if (e) {
                            e.stopImmediatePropagation();
                            e.stopPropagation();
                        }
                        const v = this._getVideoEl();
                        if (v && v.paused && this._isPlaying && !v.ended) {
                            this._tryResumePlayback('iframe-event');
                        }
                    };
                    try {
                        t.doc.addEventListener('mouseleave', preventPause, true);
                        t.doc.addEventListener('mouseout', preventPause, true);
                        t.doc.addEventListener('visibilitychange', resumeNow, true);
                        if (t.win) {
                            t.win.addEventListener('mouseleave', preventPause, true);
                            t.win.addEventListener('mouseout', preventPause, true);
                            t.win.addEventListener('blur', resumeNow, true);
                        }
                        this._frameGuards.push({ doc: t.doc, win: t.win, preventPause, resumeNow });
                    } catch {
                        // ignore
                    }
                }
            },

            _unbindIframeGuards() {
                for (const g of this._frameGuards) {
                    try {
                        g.doc.removeEventListener('mouseleave', g.preventPause, true);
                        g.doc.removeEventListener('mouseout', g.preventPause, true);
                        g.doc.removeEventListener('visibilitychange', g.resumeNow, true);
                        if (g.win) {
                            g.win.removeEventListener('mouseleave', g.preventPause, true);
                            g.win.removeEventListener('mouseout', g.preventPause, true);
                            g.win.removeEventListener('blur', g.resumeNow, true);
                        }
                    } catch {
                        // ignore
                    }
                }
                this._frameGuards = [];
            },

            _isPageStillLoading() {
                if (document.readyState === 'loading') return true;
                const tree = document.querySelector('#coursetree');
                if (tree && tree.querySelectorAll('.posCatalog_select').length === 0) return true;
                const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
                    .find((frame) => frame.getClientRects().length > 0);
                if (!cardsFrame) return true;
                try {
                    const cd = cardsFrame.contentDocument;
                    if (!cd || cd.readyState === 'loading' || cd.location?.href === 'about:blank') return true;
                    if (cd.readyState !== 'complete' && !cardsFrame.contentWindow?.mArg) return true;
                    if (!(cd.body?.innerHTML || '').trim()) return true;
                    const nestedFrames = Array.from(cd.querySelectorAll('iframe.ans-insertvideo-online, iframe[src*="video"]'));
                    for (const nf of nestedFrames) {
                        const nd = nf.contentDocument;
                        if (!nd || nd.readyState === 'loading' || nd.location?.href === 'about:blank') return true;
                        if (!(nd.body?.innerHTML || '').trim()) return true;
                    }
                } catch {
                    // cross-origin frame cannot be inspected
                }
                return false;
            },

            setMode(mode) {
                if (mode !== 'v3' && mode !== 'full') return false;
                this.configs.mode = mode;
                emitLog('info', '已切换运行模式为：' + (mode === 'full' ? '完整版（视频 + DeepSeek 测验）' : 'V3 稳定模式（仅视频 + 跳过测验）'));
                this._pushTelemetry();
                return true;
            },

            setAutoAdvanceNoVideo(flag) {
                this.configs.autoAdvanceNoVideo = Boolean(flag);
                emitLog('info', '无视频小节自动跳过：' + (this.configs.autoAdvanceNoVideo ? '开启' : '关闭'));
                this._pushTelemetry();
            },

            setAutoSubmit(flag) {
                this.configs.autoSubmit = Boolean(flag);
                emitLog('info', '章节测验自动提交：' + (this.configs.autoSubmit ? '开启' : '关闭（提交前需人工确认）'));
                this._pushTelemetry();
            },

            setConfirmSubjective(flag) {
                this.configs.confirmSubjective = Boolean(flag);
                emitLog('info', '含填空/简答题提交前人工确认：' + (this.configs.confirmSubjective ? '开启' : '关闭（自动直交）'));
                this._pushTelemetry();
            },

            setAutoCompleteDocAudio(flag) {
                this.configs.autoCompleteDocAudio = Boolean(flag);
                emitLog('info', '自动完成 PPT/PDF 文档与音频任务点：' + (this.configs.autoCompleteDocAudio ? '开启' : '关闭'));
                this._pushTelemetry();
            },

            _findPendingAudio() {
                const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
                    .find((frame) => frame.getClientRects().length > 0);
                if (!cardsFrame) return null;
                let cd;
                let cw;
                try {
                    cd = cardsFrame.contentDocument;
                    cw = cardsFrame.contentWindow;
                } catch { return null; }
                if (!cd) return null;
                const mArg = cw?.mArg;
                const hasMArg = Boolean(mArg && typeof mArg === 'object');
                const atts = Array.isArray(mArg?.attachments) ? mArg.attachments : [];
                const hasAudioAttachment = atts.some((a) => String(a?.type || '').toLowerCase() === 'audio' && !a?.isPassed);

                const checkAudio = (audio, container, fromAudioFrame) => {
                    if (!audio || this._completedAudio.has(audio) || audio.ended) return null;
                    // 排除学习通 /knowledge/cards 内置隐藏试听占位标签 <audio id="auditionAudio" src="">
                    if (audio.id === 'auditionAudio') return null;
                    if (!container && !fromAudioFrame) return null;
                    if (container?.classList?.contains('ans-job-finished')) return null;
                    const rawSrc = String(audio.getAttribute('src') || audio.currentSrc || audio.src || '').trim();
                    if (!rawSrc || /\\/knowledge\\/cards/i.test(rawSrc)) return null;
                    return { audio, container: container || audio.closest('.ans-attach-ct') || null };
                };

                if (!hasMArg || hasAudioAttachment) {
                    for (const a of cd.querySelectorAll('.ans-attach-ct audio')) {
                        const hit = checkAudio(a, a.closest('.ans-attach-ct'), false);
                        if (hit) return hit;
                    }
                }
                for (const fr of cd.querySelectorAll('iframe')) {
                    const box = fr.closest('.ans-attach-ct');
                    if (box?.classList?.contains('ans-job-finished')) continue;
                    const frSrc = String(fr.getAttribute('src') || '');
                    const isAudioFrame = /\\/audio\\//i.test(frSrc);
                    if (!isAudioFrame && hasMArg && !hasAudioAttachment) continue;
                    try {
                        const fd = fr.contentDocument;
                        const a = fd?.querySelector('audio#audio_html5_api, audio');
                        const hit = checkAudio(a, box, isAudioFrame);
                        if (hit) return hit;
                    } catch { /* ignore */ }
                }
                return null;
            },

            async _handleAudioTask(audio, container) {
                if (this._docAudioTaskGen || stopped || !audio) return;
                const gen = ++this._navGen;
                this._docAudioTaskGen = gen;
                this._activeAudioEl = audio;
                try {
                    this._forceMute(audio);
                    const rate = Math.min(2.0, Math.max(1.0, Number(this.configs.playbackRate) || 1.0));
                    try { audio.playbackRate = rate; } catch { /* ignore */ }
                    this._setState('playing');
                    emitLog('info', '检测到音频任务点，开始后台自动播放（倍速：' + (audio.playbackRate || 1) + 'x）...');
                    try {
                        await Promise.race([
                            audio.play(),
                            sleep(10000).then(() => { throw new Error('音频起播超时'); }),
                        ]);
                    } catch (err) {
                        if (stopped || this._manualPaused || gen !== this._navGen || !audio.isConnected) return;
                        this._forceMute(audio, true);
                        await Promise.race([
                            audio.play(),
                            sleep(8000),
                        ]).catch(() => {});
                    }
                    let waited = 0;
                    let zeroProgressTicks = 0;
                    while (!stopped && !this._manualPaused && gen === this._navGen && audio.isConnected) {
                        if (audio.ended || container?.classList?.contains('ans-job-finished')) {
                            break;
                        }
                        if (Number(audio.readyState || 0) === 0 && Number(audio.currentTime || 0) === 0 && !(audio.duration > 0)) {
                            zeroProgressTicks++;
                            if (zeroProgressTicks >= 20) {
                                emitLog('warn', '音频资源 20 秒未能加载（疑似非有效音频任务），已自动跳过该元素并继续检测');
                                this._completedAudio.add(audio);
                                this._scheduleTimer(() => this.play(), 1000);
                                return;
                            }
                        } else {
                            zeroProgressTicks = 0;
                        }
                        if (audio.paused) {
                            this._forceMute(audio);
                            audio.play().catch(() => {});
                        }
                        await sleep(1000);
                        waited++;
                        if (waited > 7200) break;
                    }
                    if (stopped || this._manualPaused || gen !== this._navGen || !audio.isConnected) {
                        if (this._manualPaused) {
                            try { audio.pause(); } catch { /* ignore */ }
                        }
                        return;
                    }
                    this._completedAudio.add(audio);
                    emitLog('success', '音频任务点已完成，准备继续下一步...');
                    this._tryTimes = 0;
                    this._scheduleTimer(() => this.play(), 1000);
                } catch (err) {
                    if (stopped || gen !== this._navGen) return;
                    emitLog('warn', '音频任务点处理异常：' + (err?.message || err));
                    this._setState('stopped');
                    sendToHost({ type: 'alert', alertType: 'pausedOrError', message: '音频任务点异常暂停：' + (err?.message || err) });
                } finally {
                    if (this._docAudioTaskGen === gen && this._activeAudioEl === audio) this._activeAudioEl = null;
                    if (this._docAudioTaskGen === gen) this._docAudioTaskGen = 0;
                }
            },

            _findPendingDocument() {
                const cardsFrame = getVisibleCardsFrame();
                if (!cardsFrame) return null;
                let cd;
                let cw;
                try {
                    cd = cardsFrame.contentDocument;
                    cw = cardsFrame.contentWindow;
                } catch { return null; }
                if (!cd) return null;
                const mArg = cw?.mArg;
                const hasMArg = Boolean(mArg && typeof mArg === 'object');
                const atts = Array.isArray(mArg?.attachments) ? mArg.attachments : [];
                const hasDocJobAttachment = atts.some((a) => /^(document|ppt|pptx|pdf)$/i.test(String(a?.type || '')) && Boolean(a?.job) && !a?.isPassed);
                // 若 mArg 已加载且明确没有任何未完成的文档任务点（job:true），绝不误扫非任务点参考课件
                if (hasMArg && !hasDocJobAttachment) return null;

                const docFrames = new Set(Array.from(cd.querySelectorAll(
                    'iframe[src*="/pdf/"], iframe[src*="/doc/"], iframe[src*="/ppt/"], iframe[src*="doc-viewer"], iframe.insertdoc-online-ppt, iframe.insertdoc-online-pdf',
                )));
                if (hasDocJobAttachment) {
                    for (const fr of cd.querySelectorAll('.ans-attach-ct:not(.ans-job-finished) iframe')) {
                        const src = String(fr.getAttribute('src') || '');
                        if (/\\/(video|work|vote|audio)\\//i.test(src)) continue;
                        docFrames.add(fr);
                    }
                }
                const pageHasJobIcons = Boolean(cd.querySelector('.ans-attach-ct .ans-job-icon'));
                for (const fr of docFrames) {
                    const box = fr.closest('.ans-attach-ct');
                    if (box?.classList?.contains('ans-job-finished')) continue;
                    // 若页面中任务点卡片普遍带 .ans-job-icon，则跳过无任务点图标的可选参考文档
                    if (pageHasJobIcons && box && !box.querySelector('.ans-job-icon')) continue;
                    const keyEl = box || fr;
                    if (this._completedDocs.has(keyEl)) continue;
                    let fd = null;
                    try { fd = fr.contentDocument; } catch { fd = null; }
                    if (!fd || fd.readyState === 'loading' || !(fd.body?.innerHTML || '').trim()) continue;
                    return { container: box, frame: fr, doc: fd, keyEl };
                }
                return null;
            },

            async _handleDocumentTask(docTask) {
                if (this._docAudioTaskGen || stopped || !docTask) return;
                const gen = ++this._navGen;
                this._docAudioTaskGen = gen;
                try {
                    this._setState('reading');
                    emitLog('info', '检测到 PPT/PDF 文档任务点，开始模拟逐页阅读...');
                    try { docTask.container?.scrollIntoView?.({ block: 'center' }); } catch { /* ignore */ }
                    const stepMs = Math.max(150, Number(this.configs.docStepMs) || 1400);
                    const collectViewerDocs = () => {
                        const list = [];
                        const add = (d, dep) => {
                            if (!d || dep > 2 || list.includes(d)) return;
                            list.push(d);
                            for (const nf of d.querySelectorAll('iframe')) {
                                try { add(nf.contentDocument, dep + 1); } catch { /* ignore */ }
                            }
                        };
                        add(docTask.doc, 0);
                        return list;
                    };
                    const isFinished = () => Boolean(docTask.container?.classList?.contains('ans-job-finished'));

                    let idleSteps = 0;
                    for (let step = 0; step < 120; step++) {
                        if (stopped || this._manualPaused || gen !== this._navGen || !docTask.frame?.isConnected) return;
                        if (isFinished()) break;
                        const docs = collectViewerDocs();
                        let progressed = false;

                        // 0. 若存在遮罩完成层且可见，点击触发完成
                        for (const d of docs) {
                            const mask = d.querySelector('#maskLayer');
                            if (mask && visible(mask)) {
                                try { mask.click(); progressed = true; } catch { /* ignore */ }
                            }
                        }

                        // 1. 优先点击文档查看器的“下一页”按钮
                        for (const d of docs) {
                            const nextBtn = d.querySelector('.mkeRiu_next, .nextBtn:not(.disabled), #nextBtn:not(.disabled), button[title*="下一页"], a[title*="下一页"]')
                                || findButton(d, '下一页')
                                || findButton(d, '下页');
                            if (nextBtn && visible(nextBtn) && !nextBtn.disabled && !/disabled|end/i.test(nextBtn.className || '')) {
                                try {
                                    nextBtn.click();
                                    progressed = true;
                                    break;
                                } catch { /* ignore */ }
                            }
                        }

                        // 2. 同时平滑向下滚动文档主容器，兼容滚屏触发完成的 PDF/PPT（含 screen/file 视图）
                        for (const d of docs) {
                            const scrollers = [
                                ...Array.from(d.querySelectorAll('.fileBox, .panView, #img, #pdfContainer, .mkeRiu_box, .viewerContainer')),
                                d.scrollingElement || d.documentElement || d.body,
                            ].filter(Boolean);
                            for (const sc of scrollers) {
                                if (sc.scrollHeight > sc.clientHeight + 8) {
                                    const before = sc.scrollTop;
                                    const delta = Math.max(240, Math.floor(sc.clientHeight * 0.85));
                                    sc.scrollTop = Math.min(sc.scrollHeight - sc.clientHeight, before + delta);
                                    try {
                                        sc.dispatchEvent(new Event('scroll', { bubbles: true }));
                                        d.defaultView?.dispatchEvent?.(new Event('scroll'));
                                    } catch { /* ignore */ }
                                    if (sc.scrollTop > before + 2) progressed = true;
                                }
                            }
                        }

                        await sleep(stepMs);
                        if (stopped || this._manualPaused || gen !== this._navGen || !docTask.frame?.isConnected) return;
                        if (isFinished()) break;
                        idleSteps = progressed ? 0 : (idleSteps + 1);
                        if (idleSteps >= 3) break;
                    }

                    // 翻到底后最多再等待 5 秒确认学习通是否上报完成标记
                    for (let w = 0; w < 10 && !stopped && !this._manualPaused && gen === this._navGen && docTask.frame?.isConnected && !isFinished(); w++) {
                        await sleep(500);
                    }
                    if (stopped || this._manualPaused || gen !== this._navGen || !docTask.frame?.isConnected) return;

                    if (isFinished()) {
                        this._completedDocs.add(docTask.keyEl);
                        emitLog('success', 'PPT/PDF 文档任务点已完成，准备继续下一步...');
                        this._tryTimes = 0;
                        this._scheduleTimer(() => this.play(), 1000);
                        return;
                    }

                    this._completedDocs.add(docTask.keyEl);
                    const cardsInfo = this._inspectCardsAttachments();
                    const hasMoreSameTab = Boolean(
                        this._findPendingDocument() ||
                        this._findPendingAudio() ||
                        (this.configs.mode === 'full' && cardsInfo.ready && cardsInfo.hasWork && !cardsInfo.allWorksPassed && !quizCompleted()),
                    );
                    if (hasMoreSameTab) {
                        emitLog('warn', '当前 PPT/PDF 文档已翻阅到底部但未检测到完成标记，继续处理本页后续任务点...');
                        this._tryTimes = 0;
                        this._scheduleTimer(() => this.play(), 1000);
                    } else if (this.configs.autoAdvanceNoVideo || cardsInfo.hasVideo) {
                        emitLog('warn', 'PPT/PDF 文档已翻阅到底部但未检测到平台完成标记，自动继续进入下一节');
                        this.nextUnit(true);
                    } else {
                        this._setState('stopped');
                        const msg = 'PPT/PDF 文档已翻阅到底部但未检测到平台完成标记，已安全暂停（可手动核查或点「下一节」继续）';
                        emitLog('warn', msg);
                        sendToHost({ type: 'alert', alertType: 'pausedOrError', message: msg });
                    }
                } catch (err) {
                    if (stopped || gen !== this._navGen) return;
                    emitLog('warn', '文档任务点处理异常：' + (err?.message || err));
                    this._setState('stopped');
                    sendToHost({ type: 'alert', alertType: 'pausedOrError', message: '文档任务点异常暂停：' + (err?.message || err) });
                } finally {
                    if (this._docAudioTaskGen === gen) this._docAudioTaskGen = 0;
                }
            },

            togglePause() {
                const video = this._getVideoEl();
                this._manualPaused = !this._manualPaused;
                if (this._manualPaused) {
                    this._navGen++;
                    this._docAudioTaskGen = 0;
                    this._isPlaying = false;
                    this._clearAllTimers();
                    if (video && !video.paused) {
                        try { video.pause(); } catch { /* ignore */ }
                    }
                    if (this._activeAudioEl && !this._activeAudioEl.paused) {
                        try { this._activeAudioEl.pause(); } catch { /* ignore */ }
                    }
                    this._setState('paused');
                    emitLog('warn', '已手动暂停播放（再按 p 继续）');
                } else {
                    emitLog('info', '已恢复自动运行');
                    this.play();
                }
                return this._manualPaused;
            },

            inspectQuiz() {
                return extractQuestions().map((q, i) => ({
                    id: i + 1,
                    type: q.kind,
                    question: q.title,
                    options: q.options.map((o) => o.letter + '. ' + o.text),
                    blankCount: q.category === 'blank' ? q.fields.length : 0,
                }));
            },

            _clearCheckInterval() {
                if (this._checkInterval) {
                    clearInterval(this._checkInterval);
                    this._checkInterval = null;
                }
            },

            _startVideoMonitoring() {
                this._clearCheckInterval();
                this._guardLastTime = 0;
                this._guardLastWallTs = 0;
                this._guardLastResumeTs = 0;
                this._checkInterval = setInterval(() => {
                    this._checkVideoStatus();
                }, this.configs.videoCheckInterval);
            },

            _forceMute(video, forceElementMute = false) {
                if (!video) return;
                if (forceElementMute) {
                    this._forceMutedMedia.add(video);
                }
                const mustMute = forceElementMute || this._forceMutedMedia.has(video);
                try {
                    if (this.configs.osMuted && !mustMute) {
                        // 无头浏览器已启用进程级 --mute-audio 静音；保留元素有声轨道使 Chromium 后台页签自动关闭 H.264 画面软解（CPU 降 85%）
                        video.muted = false;
                        video.defaultMuted = false;
                        if (!Number.isFinite(video.volume) || video.volume < 0.05) {
                            video.volume = 0.05;
                        }
                        return;
                    }
                    video.muted = true;
                    video.defaultMuted = true;
                    video.volume = 0;
                } catch {
                    // ignore
                }
            },

            _tryResumePlayback(reason) {
                if (stopped || this._manualPaused) return;
                const now = Date.now();
                if (now - this._guardLastResumeTs < this.configs.guardResumeCooldownMs) return;
                this._guardLastResumeTs = now;
                const video = this._getVideoEl();
                if (!video || !this._isPlaying) return;
                this._forceMute(video);
                this._applyPlaybackRate(video);
                emitLog('info', '触发视频保活恢复（' + reason + '）');
                video.play().catch((err) => {
                    emitLog('warn', '恢复播放失败：' + (err?.message || err));
                });
            },

            _checkVideoStatus() {
                if (stopped || this._manualPaused) return;
                try {
                    const video = this._getVideoEl();
                    if (!video) return;
                    this._forceMute(video);
                    this._applyPlaybackRate(video);
                    if (video.paused && this._isPlaying && !video.ended) {
                        const vqEl = video.ownerDocument?.querySelector?.('.ans-videoquiz');
                        if (vqEl && visible(vqEl)) {
                            if (!this._videoQuizBusy) {
                                this._handleInVideoQuiz(vqEl, video);
                            }
                            return;
                        }
                        const curT = Number(video.currentTime || 0);
                        const popupTxt = this._getVideoFramePopupText(video);
                        if (this._lastPauseVideoTime >= 0 && Math.abs(curT - this._lastPauseVideoTime) < 1.0) {
                            this._pauseWithoutProgressCount++;
                        } else {
                            this._pauseWithoutProgressCount = 1;
                        }
                        this._lastPauseVideoTime = curT;

                        if (popupTxt) {
                            emitLog('warn', '检测到视频暂停（播放器提示：' + popupTxt + '）');
                        } else {
                            emitLog('warn', '检测到视频暂停（进度 ' + curT.toFixed(1) + 's, rs=' + video.readyState + '），尝试恢复...');
                        }

                        // 若课程禁止倍速导致反复在原地暂停，自动降回 1x 保证任务点正常推进
                        if (this._pauseWithoutProgressCount >= 2 && this.configs.playbackRate > 1.01) {
                            this.configs.playbackRate = 1.0;
                            this._pauseWithoutProgressCount = 0;
                            emitLog('warn', '检测到该视频在高倍速下反复被暂停（课程可能开启了禁止倍速），已自动降回 1x 播放');
                        }
                        this._tryResumePlayback('paused');
                    } else if (this._isPlaying && !video.ended) {
                        const now = Date.now();
                        const current = Number(video.currentTime || 0);
                        if (this._guardLastWallTs === 0) {
                            this._guardLastWallTs = now;
                            this._guardLastTime = current;
                        } else {
                            const stalled = Math.abs(current - this._guardLastTime) < 0.01;
                            if (stalled && now - this._guardLastWallTs >= this.configs.guardNoProgressMs) {
                                this._tryResumePlayback('no-progress');
                                this._guardLastWallTs = now;
                                this._guardLastTime = Number(video.currentTime || 0);
                            } else if (!stalled) {
                                this._guardLastWallTs = now;
                                this._guardLastTime = current;
                                this._pauseWithoutProgressCount = 0;
                            }
                        }
                    }
                    const cardFinished = Boolean(
                        video.closest?.('.ans-attach-ct.ans-job-finished') ||
                        video.ownerDocument?.defaultView?.frameElement?.closest?.('.ans-attach-ct.ans-job-finished'),
                    );
                    const nearEnd = Number.isFinite(video.duration) && video.duration > 10 && Number(video.currentTime || 0) >= video.duration - 1.5;
                    if ((video.ended || (cardFinished && nearEnd && video.paused)) && this._isPlaying) {
                        this._onCurrentVideoFinished(video);
                    }
                } catch (err) {
                    emitLog('error', '视频状态检查异常：' + (err?.message || err));
                }
            },

            async play() {
                if (stopped || this._manualPaused) return;
                if (this._playInFlight) {
                    if (this._state === 'switching') {
                        this._scheduleTimer(() => this.play(), 500);
                    }
                    return;
                }
                if (this.configs.mode === 'exam') {
                    if (!this._examMonitorInterval) this._runExamAssist();
                    return;
                }
                this._playInFlight = true;
                try {
                    if (this._cellData.cells === 0 || !this._cellData.currentVideoTitle) {
                        try { this._initCellData(true); } catch { /* ignore */ }
                    }

                    const cardsInfo = this._inspectCardsAttachments();

                    if (this._isChapterTest()) {
                        this._videoEl = null;
                        this._isPlaying = false;
                        this._clearCheckInterval();
                        this._advanceChapterTest();
                        return;
                    }

                    const allVideos = this._findAllCourseVideos();
                    const allVideosFinished = Boolean(
                        (allVideos.length > 0 && allVideos.every((item) => item.finished)) ||
                        (cardsInfo.ready && cardsInfo.allVideosPassed),
                    );
                    const el = allVideosFinished ? null : this._getVideoEl();
                    if (!el) {
                        const stepTitle = this._currentStepTitle();
                        const stillLoading = this._isPageStillLoading();
                        if (!allVideosFinished && stepTitle && stepTitle !== '视频' && !isChapterTestTitle(stepTitle) && this._advanceLearningStep()) {
                            this._setState('switching');
                            emitLog('info', '当前页签为「' + stepTitle + '」，已自动切换到“视频”页签');
                            this._scheduleTimer(() => this.play(), 2000);
                            return;
                        }
                        if (cardsInfo.ready && (!cardsInfo.hasVideo || allVideosFinished) && this.configs.autoCompleteDocAudio && !this._docAudioTaskGen) {
                            const audioTask = this._findPendingAudio();
                            if (audioTask) {
                                this._handleAudioTask(audioTask.audio, audioTask.container);
                                return;
                            }
                            const docTask = this._findPendingDocument();
                            if (docTask) {
                                this._handleDocumentTask(docTask);
                                return;
                            }
                        }
                        if (allVideosFinished) {
                            if (this._docAudioTaskGen) return;
                            if (this.configs.mode === 'full' && cardsInfo.ready && cardsInfo.hasWork && !cardsInfo.allWorksPassed && !quizCompleted()) {
                                this._videoEl = null;
                                this._isPlaying = false;
                                this._clearCheckInterval();
                                emitLog('info', '当前小节视频已全部完成，检测到同页签待完成测验，准备作答...');
                                this._advanceChapterTest();
                                return;
                            }
                            this._videoEl = null;
                            this._isPlaying = false;
                            this._clearCheckInterval();
                            const hasNextNode = this._hasNextTabInCurrentUnit() || this._hasNextCourseUnit();
                            if (!hasNextNode) {
                                this._setState('completed');
                                emitLog('success', '本课程全部章节任务点已学习完成！');
                                sendToHost({ type: 'courseCompleted' });
                            } else {
                                emitLog('info', '检测到当前小节视频及相关任务点均已完成，直接进入下一步...');
                                this.nextUnit();
                            }
                            return;
                        }
                        if (cardsInfo.ready && !cardsInfo.hasVideo) {
                            if (cardsInfo.hasWork) {
                                this._advanceChapterTest();
                                return;
                            }
                            if (this._advanceLearningStep()) {
                                this._setState('switching');
                                emitLog('info', '当前页签为「' + (cardsInfo.nonVideoLabel || stepTitle || '图文页') + '」，已尝试切换到下一视频/测验页签');
                                this._scheduleTimer(() => this.play(), 2000);
                                return;
                            }
                            const minConfirmTries = cardsInfo.hasMArg ? 1 : 4;
                            if (this._tryTimes < minConfirmTries) {
                                this._setState('loading');
                                throw new Error('等待页面内容稳定后确认当前小节类型');
                            }
                            this._isPlaying = false;
                            this._clearCheckInterval();
                            const label = cardsInfo.nonVideoLabel || stepTitle || '图文/阅读页';
                            if (!cardsInfo.hasUnfinishedJob) {
                                // 阅读页、空白页、调查问卷等非任务点页面无需死等视频：有下一节/页签则自动跳过，已是末节则标记课程完成
                                const hasNextNode = this._hasNextTabInCurrentUnit() || this._hasNextCourseUnit();
                                if (!hasNextNode) {
                                    this._setState('completed');
                                    emitLog('success', '全部课程任务点已学习完成！（末节为「' + label + '」，无待完成任务点）');
                                    sendToHost({ type: 'courseCompleted' });
                                } else {
                                    emitLog('info', '当前小节为「' + label + '」（无视频且无待完成任务点），自动进入下一节...');
                                    this.nextUnit(true);
                                }
                                return;
                            }
                            let liveReason = '';
                            if (label === '直播' && !this._liveTaskBusy) {
                                this._liveTaskBusy = true;
                                try {
                                    const liveRes = await this._prepareLiveReplayTask();
                                    if (liveRes?.alreadyCompleted) {
                                        this._liveTaskBusy = false;
                                        const hasNextNode = this._hasNextCourseUnit();
                                        if (!hasNextNode) {
                                            this._setState('completed');
                                            emitLog('success', '直播回放「' + (liveRes.title || '当前小节') + '」观看进度已达 ' + liveRes.percentValue + '%，全部课程已完成！');
                                            sendToHost({ type: 'courseCompleted' });
                                        } else {
                                            emitLog('success', '直播回放「' + (liveRes.title || '当前小节') + '」观看进度已达 ' + liveRes.percentValue + '%（≥ ' + liveRes.targetPercent + '%），自动进入下一节...');
                                            this.nextUnit();
                                        }
                                        return;
                                    }
                                    if (liveRes?.supported && liveRes.payload) {
                                        this._clearAllTimers();
                                        this._setState('switching');
                                        sendToHost({ type: 'startLiveReplay', ...liveRes.payload });
                                        return;
                                    }
                                    liveReason = liveRes?.reason ? '（' + liveRes.reason + '）' : '';
                                } catch (liveErr) {
                                    liveReason = '（' + (liveErr?.message || liveErr) + '）';
                                }
                                this._liveTaskBusy = false;
                            }
                            if (this.configs.autoAdvanceNoVideo) {
                                emitLog('warn', '当前小节为「' + label + '」类非视频任务点' + liveReason + '，按配置自动跳过进入下一节');
                                this.nextUnit();
                            } else {
                                this._setState('stopped');
                                const pauseMsg = '当前小节为「' + label + '」类非视频任务点' + liveReason + '，已安全暂停（可手动完成，或点「下一节」跳过）';
                                emitLog('warn', pauseMsg);
                                sendToHost({ type: 'alert', alertType: 'pausedOrError', message: pauseMsg });
                            }
                            return;
                        }
                        if (stillLoading || stepTitle === '视频' || (!stepTitle && this._tryTimes < 20)) {
                            this._setState('loading');
                            throw new Error(stillLoading ? '页面与视频框架仍在加载中' : '视频组件尚未加载完成');
                        }
                        if (this._advanceLearningStep()) {
                            this._setState('switching');
                            emitLog('info', '当前不在视频页，已尝试切换到“视频”页签，2秒后重试');
                            this._scheduleTimer(() => this.play(), 2000);
                            return;
                        }
                        if (this._isChapterTest()) {
                            this._advanceChapterTest();
                            return;
                        }
                        if (this._tryTimes < 5) {
                            this._setState('loading');
                            throw new Error('等待页面内容稳定后再确认是否存在视频');
                        }
                        this._isPlaying = false;
                        this._clearCheckInterval();
                        if (this.configs.autoAdvanceNoVideo) {
                            emitLog('warn', '当前小节未发现视频，按配置自动切换到下一小节');
                            this.nextUnit();
                        } else {
                            this._setState('stopped');
                            emitLog('warn', '当前小节未发现视频或可识别步骤，已安全暂停（按 n 手动跳到下一节，或开启无视频自动跳过）');
                        }
                        return;
                    }

                    // 若本页全部视频任务点已通过且当前处于末尾重载空帧，或同小节还有后续页签（如章节测验），直接进入下一步避免重复看已完视频
                    if (
                        el.ended ||
                        (cardsInfo.allVideosPassed && ((el.readyState === 0 && Number(el.currentTime || 0) > 10) || this._hasNextTabInCurrentUnit()))
                    ) {
                        emitLog('info', '检测到当前小节视频任务点已完成，直接进入下一步...');
                        this._onCurrentVideoFinished(el);
                        return;
                    }

                    // 等待视频源地址挂载完成再起播，避免与 VideoJS 初始化 load() 冲突产生 interrupted by pause/load
                    if (!el.currentSrc && !el.src && el.readyState === 0 && this._tryTimes < 25) {
                        this._setState('loading');
                        throw new Error('视频流地址尚未就绪');
                    }

                    // 若课程明确禁止倍速（doublespeed=0），直接以 1x 平稳起播，避免起播被中断折腾
                    if (this._isDoubleSpeedForbidden() && this.configs.playbackRate > 1.01) {
                        this.configs.playbackRate = 1.0;
                        emitLog('info', '提示：该课程教师设置了禁止倍速（doublespeed=0），已自动切换为 1x 平稳播放');
                        this._pushTelemetry();
                    }

                    this._isPlaying = true;
                    this._pauseWithoutProgressCount = 0;
                    this._lastPauseVideoTime = -1;
                    this._bindIframeGuards(el);
                    this._videoEventHandle();
                    this._forceMute(el);
                    if (Number(el.readyState || 0) < 2 || !(el.duration > 0)) {
                        this._setState('loading');
                    }

                    try {
                        await Promise.race([
                            el.play(),
                            sleep(12000).then(() => { throw new Error('视频 play() 响应超时（12秒）'); }),
                        ]);
                        if (stopped || this._manualPaused || !el.isConnected || this._videoEl !== el) return;
                        // 先成功起播，再设置倍速，避免起播前改动倍速被 VideoJS 重置或拦截
                        this._applyPlaybackRate(el);
                        this._tryTimes = 0;
                        this._chapterAdvanceTimes = 0;
                        this._stepSwitchAttempts = 0;
                        this._setState('playing');
                        emitLog('success', '视频开始后台静音播放（倍速：' + el.playbackRate + 'x）');
                        this._startVideoMonitoring();
                    } catch (playError) {
                        emitLog('warn', '视频启动播放遇到中断，尝试重试：' + (playError?.message || playError));
                        await this._handlePlayError(playError);
                    }
                } catch (error) {
                    if (this._tryTimes >= this.configs.maxRetries) {
                        this._setState('stopped');
                        const errMsg = '视频加载/播放达到最大重试次数：' + (error?.message || error);
                        emitLog('error', errMsg);
                        sendToHost({ type: 'alert', alertType: 'pausedOrError', message: errMsg });
                        this._clearCheckInterval();
                        return;
                    }
                    this._tryTimes++;
                    if (this._tryTimes === 1 || this._tryTimes % 3 === 0) {
                        emitLog('info', '等待加载 (' + this._tryTimes + '/' + this.configs.maxRetries + ')：' + (error?.message || error));
                    }
                    this._scheduleTimer(() => this.play(), this.configs.retryInterval);
                } finally {
                    this._playInFlight = false;
                }
            },

            async _handlePlayError(error) {
                if (stopped || this._manualPaused) return;
                this._isPlaying = false;
                this._setState('loading');
                const video = this._getVideoEl();
                if (!video) {
                    if (this._tryTimes >= this.configs.maxRetries) {
                        this._setState('stopped');
                        const msg = '视频元素丢失且达到最大重试次数：' + (error?.message || error);
                        emitLog('error', msg);
                        sendToHost({ type: 'alert', alertType: 'pausedOrError', message: msg });
                        return;
                    }
                    this._tryTimes++;
                    this._scheduleTimer(() => this.play(), this.configs.retryInterval);
                    return;
                }
                const needElMute = /NotAllowedError|interact|autoplay/i.test(String(error?.name || error?.message || ''));
                this._forceMute(video, needElMute);
                try {
                    const bigBtn = video.ownerDocument?.querySelector?.('.vjs-big-play-button');
                    if (bigBtn && visible(bigBtn)) bigBtn.click();
                } catch {
                    // ignore
                }
                try {
                    await Promise.race([
                        video.play(),
                        sleep(10000).then(() => { throw new Error('静音恢复 play() 响应超时（10秒）'); }),
                    ]);
                    if (stopped || this._manualPaused || !video.isConnected || this._videoEl !== video) return;
                    this._isPlaying = true;
                    this._applyPlaybackRate(video);
                    emitLog('success', '静音恢复播放成功（倍速：' + video.playbackRate + 'x）');
                    this._tryTimes = 0;
                    this._chapterAdvanceTimes = 0;
                    this._stepSwitchAttempts = 0;
                    this._setState('playing');
                    this._startVideoMonitoring();
                } catch (err) {
                    if (stopped || this._manualPaused) return;
                    this._isPlaying = false;
                    if (this._tryTimes >= this.configs.maxRetries) {
                        this._setState('stopped');
                        const errMsg = '静音播放仍失败，已达最大重试次数：' + (err?.message || error?.message || err);
                        emitLog('error', errMsg);
                        sendToHost({ type: 'alert', alertType: 'pausedOrError', message: errMsg });
                        return;
                    }
                    this._tryTimes++;
                    this._scheduleTimer(() => this.play(), this.configs.retryInterval);
                }
            },

            _currentCardsSrc() {
                const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
                    .find((frame) => frame.getClientRects().length > 0);
                return cardsFrame ? (cardsFrame.getAttribute('src') || '') : '';
            },

            _currentActiveNodeTitle() {
                const active = document.querySelector('#coursetree .posCatalog_active .posCatalog_name');
                return active ? clean(active.getAttribute('title') || active.textContent) : '';
            },

            _hasNextCourseUnit() {
                try {
                    const tree = this._getTreeContainer();
                    const nodes = Array.from(tree.querySelectorAll('.posCatalog_select:not(.firstLayer)'));
                    const idx = nodes.findIndex((n) => n.classList.contains('posCatalog_active'));
                    if (idx < 0) return Boolean(findNextButton());
                    return idx + 1 < nodes.length;
                } catch {
                    return Boolean(findNextButton());
                }
            },

            _currentStepTitle() {
                const activeTabTitle = getActiveTabStepTitle();
                if (activeTabTitle) return activeTabTitle;
                const prevTitle = document.getElementsByClassName('prev_title')[0];
                const prevText = prevTitle ? clean(prevTitle.title || prevTitle.textContent).replace(/^\\d+(?:\\.\\d+)*\\s*[.、．]?\\s*/, '') : '';
                if (prevText) return prevText;
                const cardsInfo = this._inspectCardsAttachments();
                if (cardsInfo.ready) {
                    if (cardsInfo.hasVideo) return '视频';
                    if (cardsInfo.hasWork) return '章节测验';
                    if (cardsInfo.hasMArg && cardsInfo.nonVideoLabel) return cardsInfo.nonVideoLabel;
                }
                const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
                    .find((frame) => frame.getClientRects().length > 0);
                if (cardsFrame) {
                    try {
                        const num = new URL(cardsFrame.getAttribute('src'), location.href).searchParams.get('num');
                        if (num === '0') return '视频';
                        if (num === '1') return '章节测验';
                    } catch {
                        // ignore
                    }
                }
                return cardsInfo.nonVideoLabel || '';
            },

            _isChapterTest() {
                if (!isChapterTestTitle(this._currentStepTitle())) return false;
                const cardsInfo = this._inspectCardsAttachments();
                // cards 框架仍在加载时先等待就绪，避免读取旧页签或空框架状态误判
                if (cardsInfo.hasCardsFrame && !cardsInfo.ready) return false;
                if (cardsInfo.ready && cardsInfo.hasVideo && !cardsInfo.allVideosPassed) return false;
                // 结构化判定：mArg 已加载且明确不含任何 work 附件（如“小节测验 -> 暂无内容”空页签或纯文档页），绝不误入测验作答
                if (cardsInfo.ready && (cardsInfo.isEmptyCards || (cardsInfo.hasMArg && !cardsInfo.hasWork))) return false;
                return true;
            },

            _advanceLearningStep() {
                const currentStepTitle = this._currentStepTitle();
                if (isChapterTestTitle(currentStepTitle) || currentStepTitle === '视频') return false;
                const stepKey = location.href + '|' + this._currentCardsSrc() + '|' + currentStepTitle;
                if (stepKey !== this._lastStepSwitchKey) {
                    this._lastStepSwitchKey = stepKey;
                    this._stepSwitchAttempts = 0;
                }
                if (this._stepSwitchAttempts >= 3) return false;
                if (this._stepSwitchPending && Date.now() - this._stepSwitchAt < 4000) return true;

                const tabs = Array.from(document.querySelectorAll('.prev_white, .prev_ul li')).filter(visible);
                const videoTab = tabs.find((el) => {
                    const text = clean(el.getAttribute('title') || el.textContent).replace(/\\s+/g, '');
                    return /^\\d*视频$/.test(text);
                });
                if (videoTab) {
                    this._stepSwitchPending = true;
                    this._stepSwitchAt = Date.now();
                    this._stepSwitchAttempts++;
                    emitLog('info', '点击顶部“视频”页签');
                    videoTab.click();
                    return true;
                }
                return false;
            },

            _hasNextTabInCurrentUnit() {
                const tabs = Array.from(document.querySelectorAll('.prev_ul li, .tabtags span')).filter(visible);
                if (tabs.length <= 1) return false;
                const activeIdx = tabs.findIndex((el) => el.classList.contains('active'));
                return activeIdx >= 0 && activeIdx + 1 < tabs.length;
            },

            async _prepareLiveReplayTask() {
                const cardsFrame = Array.from(document.querySelectorAll('iframe[src*="/knowledge/cards"]'))
                    .find((frame) => frame.getClientRects().length > 0);
                if (!cardsFrame) return { supported: false, reason: '未找到任务点框架' };
                const cd = cardsFrame.contentDocument;
                const cw = cardsFrame.contentWindow;
                const mArg = cw?.mArg;
                const atts = Array.isArray(mArg?.attachments) ? mArg.attachments : [];
                const liveAtt = atts.find((a) => String(a?.type || '').toLowerCase() === 'live' && Boolean(a?.job) && !a?.isPassed);
                if (!liveAtt) return { supported: false, reason: '未检测到待完成的直播任务点' };

                const liveFrame = cd?.querySelector('iframe[src*="/live/"]') || null;
                const liveCard = liveFrame?.closest?.('.ans-attach-ct') || null;
                if (liveCard && liveCard.classList.contains('ans-job-finished')) {
                    return { alreadyCompleted: true, percentValue: 100, targetPercent: 90, title: liveAtt.property?.title || '' };
                }

                let dataObj = liveAtt.property || {};
                if (liveFrame) {
                    const rawAttr = liveFrame.getAttribute('data');
                    if (rawAttr) {
                        try { dataObj = { ...dataObj, ...JSON.parse(rawAttr) }; } catch { /* ignore */ }
                    }
                }
                const def = mArg?.defaults || {};
                const jobid = String(liveAtt.jobid || dataObj.jobid || dataObj._jobid || '').trim();
                let liveId = String(dataObj.liveId || (jobid.includes('live-') ? jobid.split('live-')[1] : '') || '').trim();
                if (!liveId) return { supported: false, reason: '缺少 liveId 参数' };

                const courseid = String(def.courseid || dataObj.courseid || '').trim();
                const clazzId = String(def.clazzId || '').trim();
                const knowledgeid = String(def.knowledgeid || '').trim();
                const userId = String(def.userid || '').trim();
                const aId = String(liveAtt.aid || '').trim();
                const rt = Number(dataObj.rt ?? 0.9) || 0.9;
                const targetPercent = Math.max(1, Math.min(100, Math.round(rt * 100)));
                const isNotDrag = (typeof dataObj.fastforward === 'undefined' || String(dataObj.fastforward) === 'true') ? 1 : 0;
                const sw = String(dataObj.switchwindow) === 'true' ? 1 : 0;
                const ds = Number(dataObj.doublespeed) === 1 ? 1 : 0;
                const liveSetEnc = String(liveAtt.liveSetEnc || '');
                const authEnc = String(liveAtt.authEnc || '');
                const liveSwDsEnc = String(liveAtt.liveSwDsEnc || '');
                const liveDragEnc = String(liveAtt.liveDragEnc || '');

                if (liveId.length < 16 && /^\\d+$/.test(liveId)) {
                    try {
                        const rNew = await fetch('/ananas/live/getnewliveid?oliveid=' + encodeURIComponent(liveId), { credentials: 'include' });
                        const dNew = await rNew.json().catch(() => null);
                        if (dNew && dNew.status && dNew.newLiveId) {
                            liveId = String(dNew.newLiveId);
                        }
                    } catch {
                        // ignore and try original liveId
                    }
                }

                const liveInfoPath = '/ananas/live/liveinfo?liveid=' + encodeURIComponent(liveId)
                    + '&userid=' + encodeURIComponent(userId)
                    + '&clazzid=' + encodeURIComponent(clazzId)
                    + '&knowledgeid=' + encodeURIComponent(knowledgeid)
                    + '&courseid=' + encodeURIComponent(courseid)
                    + '&jobid=' + encodeURIComponent(jobid)
                    + '&ut=s';
                const infoResp = await fetch(liveInfoPath, { credentials: 'include' });
                if (!infoResp.ok) {
                    return { supported: false, reason: '查询直播状态失败（HTTP ' + infoResp.status + '）' };
                }
                const infoJson = await infoResp.json().catch(() => null);
                const liveDetail = infoJson?.temp?.data;
                if (!infoJson?.status || !liveDetail) {
                    return { supported: false, reason: '直播元数据为空' };
                }

                const liveStatus = Number(liveDetail.liveStatus);
                const ifReview = Number(liveDetail.ifReview);
                const percentValue = Number(liveDetail.percentValue || 0);
                const durationSec = Number(liveDetail.duration || 0);
                const title = clean(liveDetail.title || dataObj.title || this._cellData.currentVideoTitle || '直播回放');

                if (percentValue >= targetPercent) {
                    return { alreadyCompleted: true, percentValue, targetPercent, title };
                }
                if (liveStatus === 0) {
                    return { supported: false, reason: '直播尚未开播' };
                }
                if (liveStatus === 1) {
                    return { supported: false, reason: '当前正在实时直播中，结束后可自动观看回放' };
                }
                if (!(liveStatus === 4 && ifReview === 0)) {
                    return { supported: false, reason: '直播已结束且未开放回放' };
                }

                // 与点击直播卡片一致：上报直播与课程任务点关联关系
                if (jobid && knowledgeid && clazzId && courseid) {
                    const relationUrl = '/mooc-ans/live/relation?courseid=' + encodeURIComponent(courseid)
                        + '&knowledgeid=' + encodeURIComponent(knowledgeid)
                        + '&ut=s&jobid=' + encodeURIComponent(jobid)
                        + '&aid=' + encodeURIComponent(aId);
                    await fetch(relationUrl, { credentials: 'include' }).catch(() => {});
                }

                const getCk = (name) => {
                    const parts = String(document.cookie || '').split('; ');
                    for (const part of parts) {
                        const eq = part.indexOf('=');
                        if (eq > 0 && part.slice(0, eq) === name) return decodeURIComponent(part.slice(eq + 1));
                    }
                    return '';
                };
                const fid = getCk('fid');
                const sh = liveFrame?.contentWindow?.ServerHosts || {};
                let hrefHost = (fid === '179952' && sh.ZHIBO_HOST2)
                    ? sh.ZHIBO_HOST2
                    : (sh.ZHIBO_HOST || 'https://zhibo.chaoxing.com');
                hrefHost = String(hrefHost).replace(/\\/+$/, '');

                const courseEndStateFlag = cd?.getElementById('courseEndStateFlag')?.value || 0;
                const courseEndState = infoJson.courseEndState || 0;
                const customPara1 = clazzId + '_' + courseid;
                let href = hrefHost + '/' + encodeURIComponent(liveId)
                    + '?' + ((courseEndState == 1 || courseEndStateFlag == 1) ? '' : ('courseId=' + encodeURIComponent(courseid) + '&'))
                    + 'classId=' + encodeURIComponent(clazzId)
                    + '&knowledgeId=' + encodeURIComponent(knowledgeid)
                    + '&jobId=' + encodeURIComponent(jobid)
                    + '&userId=' + encodeURIComponent(userId)
                    + '&rt=' + encodeURIComponent(rt)
                    + '&livesetenc=' + encodeURIComponent(liveSetEnc)
                    + '&isjob=true&watchingInCourse=1'
                    + '&customPara1=' + encodeURIComponent(customPara1)
                    + '&customPara2=' + encodeURIComponent(authEnc)
                    + '&jobfs=0'
                    + '&isNotDrag=' + isNotDrag
                    + '&livedragenc=' + encodeURIComponent(liveDragEnc)
                    + '&sw=' + sw
                    + '&ds=' + ds
                    + '&liveswdsenc=' + encodeURIComponent(liveSwDsEnc);
                if (document.domain !== 'chaoxing.com' && fid !== '179952' && userId && infoJson.u) {
                    href += '&u=' + encodeURIComponent(infoJson.u);
                }

                const snap = this.getSnapshot();
                const cardsUrl = new URL(cardsFrame.getAttribute('src'), location.href).href;
                const liveInfoUrl = new URL(liveInfoPath, location.href).href;
                return {
                    supported: true,
                    payload: {
                        studyUrl: this._getCurrentStudyUrl(),
                        liveUrl: href,
                        liveInfoUrl,
                        cardsUrl,
                        jobid,
                        title,
                        chapterTitle: this._cellData.currentVideoTitle || title,
                        durationSec,
                        rt,
                        targetPercent,
                        percentValue,
                        timeLongValue: Number(liveDetail.timeLongValue || 0),
                        chapterIndex: snap.chapterIndex,
                        totalChapters: snap.totalChapters,
                        unitIndex: snap.unitIndex,
                        totalUnits: snap.totalUnits,
                        completedUnits: snap.completedUnits,
                        coursePercent: snap.coursePercent,
                    },
                };
            },

            async _goToNextStepFullMode(manualSkip = false) {
                const visibleTabs = Array.from(document.querySelectorAll('.prev_ul li, .tabtags span')).filter(visible);
                const atLastTab = visibleTabs.length > 0
                    ? !this._hasNextTabInCurrentUnit()
                    : (this._isChapterTest() || !findNextButton());
                const next = findNextButton();
                if (!next) {
                    if (atLastTab && !this._hasNextCourseUnit()) {
                        this._nextUnitPending = false;
                        this._clearCheckInterval();
                        this._videoEl = null;
                        this._isPlaying = false;
                        this._setState('completed');
                        emitLog('success', '本课程全部章节已学习完成！');
                        sendToHost({ type: 'courseCompleted' });
                        return;
                    }
                    emitLog('warn', '未找到“下一节”按钮，回退使用左侧目录树切换');
                    this._nextUnitPending = false;
                    this._nextUnitByTree();
                    return;
                }
                const previousStep = this._currentStepTitle();
                const previousCardsSrc = this._currentCardsSrc();
                const previousActiveTitle = this._currentActiveNodeTitle();
                const previousVideo = this._videoEl;

                this._clearCheckInterval();
                this._videoEl = null;
                this._isPlaying = false;
                this._setState('switching');
                next.scrollIntoView({ block: 'center' });
                emitLog('info', (previousStep || '当前步骤') + '完成，点击页面“下一节”...');
                next.click();

                let currentStep = '';
                let stepReady = false;
                let changedAtAttempt = -1;
                let softPopupClickedAt = -1;
                for (let attempt = 0; attempt < 240; attempt++) {
                    if (stopped) return;
                    await sleep(500);
                    currentStep = this._currentStepTitle();
                    const cardsSrc = this._currentCardsSrc();
                    const activeTitle = this._currentActiveNodeTitle();
                    const hasChanged = Boolean(
                        (cardsSrc && cardsSrc !== previousCardsSrc) ||
                        (activeTitle && activeTitle !== previousActiveTitle) ||
                        (currentStep && currentStep !== previousStep),
                    );
                    if (hasChanged && changedAtAttempt < 0) {
                        changedAtAttempt = attempt;
                    }
                    if (!hasChanged) {
                        if (attempt >= 2) {
                            const endNotice = courseDocuments().some((doc) =>
                                /已经是最后一节|没有下一节|已是最后一节|已经到最后一节/.test(clean(doc.body?.innerText)),
                            );
                            if (endNotice && !this._hasNextCourseUnit()) {
                                this._nextUnitPending = false;
                                this._setState('completed');
                                emitLog('success', '本课程全部章节已学习完成！');
                                sendToHost({ type: 'courseCompleted' });
                                return;
                            }
                            const popup = detectAdvancePopup();
                            if (!popup && attempt >= 7 && atLastTab && !this._hasNextCourseUnit()) {
                                this._nextUnitPending = false;
                                this._setState('completed');
                                emitLog('success', '本课程全部章节已学习完成！');
                                sendToHost({ type: 'courseCompleted' });
                                return;
                            }
                            if (popup) {
                                const catalogDone = Boolean(document.querySelector('#coursetree .posCatalog_active .icon_Completed, #coursetree .posCatalog_active .icon_yiwanc'));
                                const canAutoConfirm = Boolean(popup.nextBtn) && (
                                    Boolean(manualSkip) ||
                                    catalogDone ||
                                    isChapterTestTitle(previousStep) ||
                                    quizCompleted() ||
                                    !this._findAllCourseVideos().some((item) => !item.finished)
                                );
                                if (canAutoConfirm && softPopupClickedAt < 0) {
                                    softPopupClickedAt = attempt;
                                    emitLog('info', '检测到学习通任务点提示弹窗（' + popup.text + '），自动点击弹窗内“下一节”继续推进...');
                                    popup.nextBtn.click();
                                    continue;
                                }
                                if (softPopupClickedAt >= 0 && attempt - softPopupClickedAt < 6) {
                                    continue;
                                }
                                this._nextUnitPending = false;
                                this._setState('stopped');
                                const lockMsg = '学习通拦截进入下一节：' + popup.text + '（已安全暂停，请完成当前任务点或按 r 重试）';
                                emitLog('warn', lockMsg);
                                sendToHost({ type: 'alert', alertType: 'pausedOrError', message: lockMsg });
                                return;
                            }
                        }
                        if (attempt > 0 && attempt % 30 === 0) {
                            emitLog('info', '等待下一步加载（已等待 ' + (attempt / 2) + ' 秒，当前页签：' + (currentStep || '加载中') + '）');
                        }
                        continue;
                    }
                    if (isChapterTestTitle(currentStep)) {
                        const cardsInfo = this._inspectCardsAttachments();
                        const cardsNavigated = !cardsInfo.hasCardsFrame || !previousCardsSrc || cardsSrc !== previousCardsSrc;
                        if ((cardsNavigated && (!cardsInfo.hasCardsFrame || cardsInfo.ready)) || (changedAtAttempt >= 0 && attempt - changedAtAttempt >= 6)) {
                            stepReady = true;
                            break;
                        }
                        continue;
                    }
                    this._videoEl = null;
                    const nextVideo = this._getVideoEl();
                    if (nextVideo && nextVideo !== previousVideo) {
                        stepReady = true;
                        break;
                    }
                    // 页面已明确切换（如切到“学习目标”页或无视频页），等待 2.5 秒后交由 play() 处理
                    if (changedAtAttempt >= 0 && attempt - changedAtAttempt >= 5) {
                        stepReady = true;
                        break;
                    }
                }
                if (!stepReady) {
                    emitLog('warn', '点击“下一节”等待超时，尝试使用目录树切换');
                    this._nextUnitPending = false;
                    this._nextUnitByTree();
                    return;
                }
                this._nextUnitPending = false;
                this._liveTaskBusy = false;
                this._completedVideos = new WeakSet();
                this._completedAudio = new WeakSet();
                this._completedDocs = new WeakSet();
                this._tryTimes = 0;
                this._chapterAdvanceTimes = 0;
                this._videoEl = null;
                try { this._initCellData(); } catch { /* ignore */ }
                this.play();
            },

            _nextUnitByTree() {
                if (this._nextUnitPending) return;
                this._nextUnitPending = true;
                this._clearCheckInterval();
                this._setState('switching');
                try {
                    const el = this._getTreeContainer();
                    const cells = Array.from(el.children).filter((c) => c.tagName === 'UL')
                        .flatMap((ul) => Array.from(ul.children).filter((li) => li.tagName === 'LI'));
                    const currentCell = cells[this._cellData.currentCellIndex];
                    const nCells = currentCell
                        ? Array.from(currentCell.querySelectorAll('.posCatalog_select:not(.firstLayer)'))
                        : [];

                    if (nCells.length > this._cellData.currentNCellIndex + 1) {
                        const nextNIndex = this._cellData.currentNCellIndex + 1;
                        this._cellData.currentNCellIndex = nextNIndex;
                        emitLog('info', '切换到同章节下一小节 (' + (nextNIndex + 1) + '/' + nCells.length + ')');
                        this._playCatalogNode(nCells[nextNIndex]);
                    } else {
                        let nextIndex = this._cellData.currentCellIndex + 1;
                        let nextNodes = [];
                        while (nextIndex < cells.length) {
                            nextNodes = Array.from(cells[nextIndex].querySelectorAll('.posCatalog_select:not(.firstLayer)'));
                            if (nextNodes.length > 0) break;
                            nextIndex++;
                        }
                        if (nextIndex >= cells.length || !nextNodes.length) {
                            this._nextUnitPending = false;
                            this._setState('completed');
                            emitLog('success', '本课程全部章节已学习完成！');
                            sendToHost({ type: 'courseCompleted' });
                            return;
                        }
                        emitLog('info', '切换到下一章节 (' + (nextIndex + 1) + '/' + cells.length + ')');
                        this._cellData.currentCellIndex = nextIndex;
                        this._cellData.currentNCellIndex = 0;
                        this._playCatalogNode(nextNodes[0]);
                    }
                } catch (err) {
                    this._nextUnitPending = false;
                    emitLog('error', '切换下一小节失败：' + (err?.message || err));
                }
            },

            _playCatalogNode(nCell) {
                const clickable = nCell?.querySelector('.posCatalog_name');
                if (!clickable) {
                    this._nextUnitPending = false;
                    emitLog('error', '找不到可点击的课程目录节点，无法切换');
                    this._setState('stopped');
                    return;
                }
                const title = clickable.getAttribute('title') || clean(clickable.textContent) || '未知小节';
                const prevUrl = location.href;
                const prevCardsSrc = this._currentCardsSrc();
                const prevNodeTitle = this._currentActiveNodeTitle();
                this._navGen++;
                this._docAudioTaskGen = 0;
                emitLog('info', '点击切换到：' + title);
                clickable.click();
                this._completedVideos = new WeakSet();
                this._completedAudio = new WeakSet();
                this._completedDocs = new WeakSet();
                this._liveTaskBusy = false;
                this._tryTimes = 0;
                this._chapterAdvanceTimes = 0;
                this._stepSwitchAttempts = 0;
                this._videoEl = null;
                this._isPlaying = false;
                this._scheduleTimer(() => {
                    this._nextUnitPending = false;
                    if (stopped) return;
                    const popup = detectAdvancePopup();
                    const moved = location.href !== prevUrl
                        || this._currentCardsSrc() !== prevCardsSrc
                        || this._currentActiveNodeTitle() !== prevNodeTitle
                        || Boolean(nCell.classList?.contains('posCatalog_active'));
                    if (popup && !moved) {
                        const msg = '切换目录节点「' + title + '」被学习通限制拦截（' + (popup.text || '任务点未完成或章节锁定') + '），已安全暂停';
                        emitLog('error', msg);
                        this._setState('stopped');
                        sendToHost({ type: 'alert', alertType: 'pausedOrError', message: msg });
                        return;
                    }
                    this._initCellData();
                    if (this.configs.autoplay && !this._manualPaused) {
                        this.play();
                    }
                }, 3000);
            },

            nextUnit(manualSkip = false) {
                if (stopped) return;
                if (this.configs.mode === 'exam') {
                    emitLog('warn', '考试辅助模式不允许自动切换下一节');
                    return;
                }
                if (this._nextUnitPending) {
                    emitLog('warn', '已有切换任务正在进行，请稍候');
                    return;
                }
                this._navGen++;
                this._docAudioTaskGen = 0;
                this._manualPaused = false;
                this._liveTaskBusy = false;
                this._clearAllTimers();
                if (this.configs.mode === 'full') {
                    this._nextUnitPending = true;
                    this._goToNextStepFullMode(Boolean(manualSkip)).catch((err) => {
                        this._nextUnitPending = false;
                        emitLog('error', '切换下一步失败：' + (err?.message || err));
                    });
                } else {
                    this._nextUnitByTree();
                }
            },

            _advanceChapterTest() {
                if (this.configs.mode === 'v3') {
                    if (!this._hasNextTabInCurrentUnit() && !this._hasNextCourseUnit()) {
                        this._setState('completed');
                        emitLog('success', 'V3 模式：本课程全部视频章节已学习完成（末节为章节测验）！');
                        sendToHost({ type: 'courseCompleted' });
                        return;
                    }
                    if (this._chapterAdvanceTimes >= 3) {
                        this._setState('stopped');
                        emitLog('error', '章节测验连续跳过失败（已尝试3次），已停止以防循环。可切换完整模式或按 n 手动跳节。');
                        return;
                    }
                    const nextButton = findNextButton();
                    if (!nextButton) {
                        this._setState('stopped');
                        emitLog('warn', '未找到章节测验的下一步按钮，已停止');
                        return;
                    }
                    this._chapterAdvanceTimes++;
                    this._setState('switching');
                    emitLog('info', 'V3 模式：检测到章节测验，跳过进入下一步（第 ' + this._chapterAdvanceTimes + ' 次）');
                    nextButton.click();
                    this._scheduleTimer(() => this.play(), 2000);
                    return;
                }

                // Full mode: DeepSeek quiz workflow
                if (stopped) return;
                if (quizBusy) {
                    // 竞态兜底：若仍处于切换态，延迟重试避免静默吞掉导致永久停在“切换步骤中”
                    if (this._state === 'switching') {
                        this._scheduleTimer(() => this.play(), 1000);
                    }
                    return;
                }
                quizBusy = true;
                this._runDeepSeekQuiz()
                    .then((res) => {
                        quizBusy = false;
                        if (!stopped && res?.advance) {
                            this.nextUnit(Boolean(res.manualSkip));
                        }
                    })
                    .catch((err) => {
                        quizBusy = false;
                        this._nextUnitPending = false;
                        if (stopped) return;
                        this._setState('stopped');
                        const errMsg = '章节测验自动作答停止：' + (err?.message || err);
                        emitLog('error', errMsg);
                        sendToHost({ type: 'alert', alertType: 'pausedOrError', message: errMsg });
                    })
                    .finally(() => {
                        quizBusy = false;
                    });
            },

            async _revealQuizQuestions() {
                const submit = quizContentDocuments().map((doc) => findQuizSubmitButton(doc)).find(Boolean);
                if (!submit) return;
                let scroller = submit.parentElement;
                while (scroller && scroller !== submit.ownerDocument.body) {
                    const style = scroller.ownerDocument.defaultView.getComputedStyle(scroller);
                    if (/(auto|scroll)/.test(style.overflowY) && scroller.scrollHeight > scroller.clientHeight + 100) break;
                    scroller = scroller.parentElement;
                }
                if (!scroller || scroller === submit.ownerDocument.body) {
                    scroller = submit.ownerDocument.scrollingElement;
                }
                if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 100) return;
                scroller.scrollTop = 0;
                await sleep(150);
                for (let step = 0; step < 50; step++) {
                    const bottom = scroller.scrollHeight - scroller.clientHeight;
                    if (scroller.scrollTop >= bottom - 2) break;
                    scroller.scrollTop = Math.min(bottom, scroller.scrollTop + Math.max(300, scroller.clientHeight * 0.75));
                    await sleep(120);
                }
            },

            async _waitForQuizQuestions() {
                let submitDoc = null;
                let unavailableHits = 0;
                let lastSettledSig = '';
                let settledStableTicks = 0;
                for (let attempt = 0; attempt < 240; attempt++) {
                    if (stopped) throw new Error('脚本已停止');
                    if (quizCompleted()) return null;
                    submitDoc = quizContentDocuments().find((doc) => findQuizSubmitButton(doc));
                    if (submitDoc) break;
                    const unavailableReason = detectQuizUnavailableReason();
                    if (unavailableReason) {
                        unavailableHits++;
                        if (unavailableHits >= 3) {
                            return { unavailableReason };
                        }
                    } else {
                        unavailableHits = 0;
                    }
                    // 结构化兜底：若页面及子框架全部加载完成、同源可读且无加载中指示，但内容长时间静止且始终无提交按钮，直接识别为不可作答测验并跳过
                    const readiness = inspectQuizFrameReadiness();
                    if (readiness.allAccessible && readiness.allComplete && !readiness.hasLoadingHint) {
                        if (readiness.signature === lastSettledSig) {
                            settledStableTicks++;
                        } else {
                            lastSettledSig = readiness.signature;
                            settledStableTicks = 1;
                        }
                        const preview = readiness.previewText ? ('（页面显示：' + readiness.previewText + '）') : '';
                        if (!readiness.hasWorkFrame && settledStableTicks >= 12) {
                            return { unavailableReason: '测验页已加载完成但未包含测验框架' + preview };
                        }
                        if (readiness.hasWorkFrame && settledStableTicks >= 30) {
                            return { unavailableReason: '测验框架已加载完成但无可提交按钮' + preview };
                        }
                    } else {
                        lastSettledSig = '';
                        settledStableTicks = 0;
                    }
                    if (attempt > 0 && attempt % 30 === 0) {
                        emitLog('info', '测验提交按钮仍在加载（已等待 ' + (attempt / 2) + ' 秒）');
                    }
                    await sleep(500);
                }
                if (!submitDoc) {
                    const lastReadiness = inspectQuizFrameReadiness();
                    const detail = !lastReadiness.allAccessible
                        ? '（存在跨源测验框架无法读取）'
                        : (!lastReadiness.allComplete ? '（测验框架仍在加载未完成）' : '');
                    throw new Error('等待 120 秒未找到测验“提交”按钮' + detail);
                }

                await this._revealQuizQuestions();
                let previousSignature = '';
                let stableCount = 0;
                for (let attempt = 0; attempt < 240; attempt++) {
                    if (stopped) throw new Error('脚本已停止');
                    if (quizCompleted()) return null;
                    const scoped = extractQuestions([submitDoc]);
                    const questions = scoped.length ? scoped : extractQuestions();
                    const countText = clean(submitDoc.body.innerText).match(/题量\\s*[:：]\\s*(\\d+)/);
                    const expected = countText ? Number(countText[1]) : null;
                    if (questions.length && (!expected || questions.length === expected)) {
                        const signature = questions.map((q) => q.kind + ':' + q.title + ':' + q.options.length + ':' + q.fields.length).join('|');
                        stableCount = signature === previousSignature ? stableCount + 1 : 0;
                        previousSignature = signature;
                        if (stableCount >= 3) return questions;
                    } else {
                        stableCount = 0;
                        previousSignature = '';
                    }
                    if (attempt > 0 && attempt % 30 === 0) {
                        emitLog('info', '测验题目加载中（已等待 ' + (attempt / 2) + ' 秒，当前识别 ' + questions.length + ' 道）');
                    }
                    await sleep(500);
                }
                throw new Error('等待 120 秒仍未识别完整题目');
            },

            _validateAnswers(questions, answers) {
                if (!Array.isArray(answers) || answers.length !== questions.length) {
                    throw new Error('AI 返回题目数量不匹配');
                }
                const result = new Map();
                for (const item of answers) {
                    if (!Number.isInteger(item?.id) || result.has(item.id)) {
                        throw new Error('AI 答案编号格式错误');
                    }
                    const q = questions[item.id - 1];
                    if (!q) throw new Error('AI 返回未知题号');

                    if (q.category === 'objective') {
                        if (!Array.isArray(item.letters)) throw new Error('第 ' + item.id + ' 题缺少选项列表');
                        const letters = item.letters.map((l) => clean(l).toUpperCase()).filter(Boolean);
                        if (!letters.length) throw new Error('第 ' + item.id + ' 题未给出选项');
                        if (new Set(letters).size !== letters.length) throw new Error('第 ' + item.id + ' 题存在重复选项');
                        if (!isMultiKind(q.kind) && letters.length !== 1) {
                            throw new Error('第 ' + item.id + ' 题为' + q.kind + '，但返回了 ' + letters.length + ' 个选项');
                        }
                        const invalid = letters.filter((l) => !q.options.some((o) => o.letter === l));
                        if (invalid.length) throw new Error('第 ' + item.id + ' 题包含不存在选项：' + invalid.join('、'));
                        result.set(item.id, { letters });
                    } else if (q.category === 'blank') {
                        const rawBlanks = Array.isArray(item.blanks)
                            ? item.blanks.map((b) => String(b ?? '').trim()).filter(Boolean)
                            : (typeof item.text === 'string' && item.text.trim() && q.fields.length === 1 ? [item.text.trim()] : []);
                        if (rawBlanks.length !== q.fields.length) {
                            throw new Error('第 ' + item.id + ' 题为填空题（' + q.fields.length + ' 空），但 AI 返回了 ' + rawBlanks.length + ' 个答案');
                        }
                        result.set(item.id, { blanks: rawBlanks });
                    } else {
                        const text = String(item.text || '').trim();
                        if (!text) throw new Error('第 ' + item.id + ' 题（' + q.kind + '）AI 返回内容为空');
                        result.set(item.id, { text });
                    }
                }
                return result;
            },

            async _selectAnswers(questions, answersMap) {
                for (let i = 0; i < questions.length; i++) {
                    const q = questions[i];
                    const ans = answersMap.get(i + 1) || {};

                    if (q.category === 'objective') {
                        const targetLetters = ans.letters || [];
                        // 多选题先取消草稿中残留的非目标勾选项，防止多选错选
                        if (isMultiKind(q.kind)) {
                            for (const opt of q.options) {
                                if (stopped) throw new Error('脚本已停止');
                                if (!targetLetters.includes(opt.letter) && isOptionSelected(opt.element)) {
                                    opt.element.scrollIntoView({ block: 'center' });
                                    opt.element.click();
                                    await sleep(120);
                                }
                            }
                        }
                        for (const letter of targetLetters) {
                            if (stopped) throw new Error('脚本已停止');
                            const option = q.options.find((o) => o.letter === letter);
                            if (!option?.element?.isConnected) throw new Error('第 ' + (i + 1) + ' 题选项元素已变化');
                            if (isOptionSelected(option.element)) continue;
                            option.element.scrollIntoView({ block: 'center' });
                            const before = q.card.outerHTML;
                            option.element.click();
                            await sleep(150);
                            let after = q.card.outerHTML;
                            if (before === after && !isOptionSelected(option.element)) {
                                const innerBtn = option.element.querySelector('[onclick], .num_option, .num_option_dx, input, label, a, span');
                                if (innerBtn && innerBtn !== option.element) {
                                    innerBtn.click();
                                    await sleep(150);
                                    after = q.card.outerHTML;
                                }
                            }
                            if (before === after && !isOptionSelected(option.element)) {
                                throw new Error('第 ' + (i + 1) + ' 题 ' + letter + ' 选项未确认选中，已停止提交');
                            }
                        }
                    } else if (q.category === 'blank') {
                        const blanks = ans.blanks || [];
                        for (let b = 0; b < q.fields.length; b++) {
                            if (stopped) throw new Error('脚本已停止');
                            const field = q.fields[b];
                            field.root?.scrollIntoView?.({ block: 'center' });
                            const ok = fillEditableField(field, blanks[b]);
                            await sleep(150);
                            if (!ok) {
                                throw new Error('第 ' + (i + 1) + ' 题第 ' + (b + 1) + ' 空未能成功填入，已停止提交');
                            }
                        }
                    } else {
                        if (stopped) throw new Error('脚本已停止');
                        const field = q.fields[0];
                        field.root?.scrollIntoView?.({ block: 'center' });
                        const ok = fillEditableField(field, ans.text);
                        await sleep(180);
                        if (!ok) {
                            throw new Error('第 ' + (i + 1) + ' 题（' + q.kind + '）未能成功填入编辑器，已停止提交');
                        }
                    }
                }
            },

            async _confirmSubmitDialog() {
                for (let i = 0; i < 20; i++) {
                    if (stopped) throw new Error('脚本已停止');
                    const dialogs = courseDocuments().flatMap((doc) =>
                        Array.from(doc.querySelectorAll('#popok,[role="dialog"],[role="alertdialog"],.layui-layer-dialog,.el-message-box,.modal')),
                    );
                    const platformBtn = dialogs.find((el) => el.id === 'popok' && visible(el));
                    if (platformBtn) {
                        const message = clean(platformBtn.ownerDocument.querySelector('#popcontent')?.innerText);
                        if (/未作答|请选择|请作答|答完/.test(message) && !/确定提交|确认提交/.test(message)) {
                            throw new Error('平台拒绝提交：' + message);
                        }
                        emitLog('info', '确认平台提交弹窗：' + (message || '确定提交'));
                        platformBtn.click();
                        return;
                    }
                    const dialog = dialogs.find((el) => el.id !== 'popok' && visible(el) && /提交|交卷/.test(clean(el.innerText)));
                    if (dialog) {
                        const confirmBtn = findButton(dialog, '确定') || findButton(dialog, '确认') || findButton(dialog, '提交');
                        if (!confirmBtn) throw new Error('提交确认弹窗未找到确认按钮');
                        confirmBtn.click();
                        return;
                    }
                    await sleep(250);
                }
            },

            async _submitQuiz(doc) {
                if (stopped) throw new Error('脚本已停止');
                if (this.configs.mode === 'exam') throw new Error('考试辅助模式禁止自动交卷');
                const submit = findQuizSubmitButton(doc);
                if (!submit) throw new Error('未找到测验提交按钮');
                submit.scrollIntoView({ block: 'center' });
                emitLog('info', '所有选项已勾选，正在提交章节测验...');
                submit.click();
                await this._confirmSubmitDialog();
                emitLog('info', '提交已确认，等待学习通出分或完成标记...');
                let halfSeconds = 0;
                while (!stopped) {
                    await sleep(500);
                    halfSeconds++;
                    if (quizCompleted()) {
                        // 等待顶层目录树 .icon_Completed 同步（最多 2 秒），减少立刻点“下一节”触发假未完成弹窗
                        for (let wait = 0; wait < 8; wait++) {
                            if (stopped) break;
                            if (document.querySelector('#coursetree .posCatalog_active .icon_Completed, #coursetree .posCatalog_active .icon_yiwanc')) {
                                await sleep(300);
                                break;
                            }
                            await sleep(250);
                        }
                        return;
                    }
                    if (halfSeconds >= 240) {
                        throw new Error('提交后等待 120 秒仍未检测到成绩或待批阅状态，请查看诊断截图核实');
                    }
                    if (halfSeconds % 30 === 0) {
                        emitLog('info', '等待成绩页加载（已等待 ' + (halfSeconds / 2) + ' 秒）');
                    }
                }
                throw new Error('脚本已停止');
            },

            async _runDeepSeekQuiz() {
                if (quizCompleted()) {
                    emitLog('success', '当前章节测验已完成，自动进入下一节');
                    return { advance: true, manualSkip: false };
                }
                this._setState('quiz_loading');
                emitLog('info', '进入章节测验，正在识别题目...');
                const questions = await this._waitForQuizQuestions();
                if (questions === null) {
                    emitLog('success', '当前章节测验已完成，自动进入下一节');
                    return { advance: true, manualSkip: false };
                }
                if (questions && typeof questions === 'object' && !Array.isArray(questions) && questions.unavailableReason) {
                    emitLog('warn', '当前章节测验无法作答（' + questions.unavailableReason + '），自动跳过进入下一节...');
                    return { advance: true, manualSkip: true };
                }
                if (questions.length > 50) throw new Error('题目数量超过 50，已停止自动提交');
                const docs = new Set(questions.map((q) => q.doc));
                if (docs.size !== 1) throw new Error('题目跨多个框架，已停止自动提交');
                const countText = clean(questions[0].doc.body.innerText).match(/题量\\s*[:：]\\s*(\\d+)/);
                if (countText && Number(countText[1]) !== questions.length) {
                    throw new Error('页面显示 ' + countText[1] + ' 道题，但只识别到 ' + questions.length + ' 道，已停止提交');
                }
                const signature = questions.map((q) => q.kind + ':' + q.title).join('|');
                if (attemptedQuizzes.has(signature)) throw new Error('本次测验已尝试过，防止重复提交');

                const hasEncryptedFont = detectDocEncryptedFont(questions[0].doc);
                const payload = questions.map((q, i) => {
                    const item = { id: i + 1, type: q.kind, question: q.title, hasImage: cardHasContentImage(q.card) };
                    if (q.category === 'objective') {
                        item.options = q.options.map((o) => ({ letter: o.letter, text: o.text }));
                    } else if (q.category === 'blank') {
                        item.blankCount = q.fields.length;
                    }
                    return item;
                });

                const hasSubjectiveOrBlank = questions.some((q) => q.category !== 'objective');
                const needsVision = hasEncryptedFont || payload.some((item) => item.hasImage);
                this._activeQuizQuestions = questions;

                this._setState('quiz_thinking');
                emitLog(
                    'info',
                    '识别到 ' + questions.length + ' 道题' +
                    (hasSubjectiveOrBlank ? '（含填空/简答题）' : '') +
                    (hasEncryptedFont ? '（检测到字体加密，准备视觉识题）' : (needsVision ? '（含图片题，准备视觉识题）' : '')) +
                    '，正在请求 DeepSeek 作答...',
                );
                let hostResult;
                try {
                    hostResult = await askHost('askDeepSeek', {
                        questions: payload,
                        hasEncryptedFont,
                        needsVision,
                        chapterTitle: this._cellData.currentVideoTitle || '',
                        parentChapterTitle: this._cellData.currentParentChapterTitle || '',
                        chapterOutline: this._cellData.chapterOutline || '',
                    }, 240000);
                } finally {
                    this._activeQuizQuestions = null;
                }
                const answersMap = this._validateAnswers(questions, hostResult?.answers);

                const answerSummary = questions.map((q, i) => {
                    const ans = answersMap.get(i + 1) || {};
                    return {
                        id: i + 1,
                        type: q.kind,
                        question: q.title,
                        letters: ans.letters || [],
                        blanks: ans.blanks || [],
                        text: ans.text || '',
                    };
                });
                sendToHost({ type: 'quizAnswers', answers: answerSummary, model: hostResult?.model || '' });

                await this._selectAnswers(questions, answersMap);

                const needConfirm = !this.configs.autoSubmit || (hasSubjectiveOrBlank && this.configs.confirmSubjective);
                if (needConfirm) {
                    this._setState('waiting_confirm');
                    emitLog(
                        'warn',
                        hasSubjectiveOrBlank && this.configs.autoSubmit
                            ? '本测验含填空/简答题，答案已全部填入页面，请在控制台确认答案后点击提交（或跳过）'
                            : '已在页面填好全部答案，等待你确认是否提交（按 y / 点击确认提交，或跳过）',
                    );
                    const confirm = await askHost('confirmQuizSubmit', { answers: answerSummary }, 0);
                    if (!confirm?.submit) {
                        emitLog('warn', '已按你的选择跳过本次提交，进入下一步');
                        return { advance: true, manualSkip: true };
                    }
                }

                this._setState('quiz_submitting');
                await this._submitQuiz(questions[0].doc);
                attemptedQuizzes.add(signature);
                const gradeText = detectQuizGradeText();
                const scoreMatch = String(gradeText || '').match(/(\\d+(?:\\.\\d+)?)/);
                const score = scoreMatch ? Number(scoreMatch[1]) : null;
                emitLog('success', '章节测验已完成' + (gradeText ? '（' + gradeText + '）' : '') + '，准备进入下一节');
                sendToHost({
                    type: 'quizResult',
                    gradeText,
                    score,
                    count: questions.length,
                    chapterTitle: this._cellData.currentVideoTitle || '',
                });
                return { advance: true, manualSkip: false };
            },

            _validateSingleExamAnswer(q, item) {
                if (!item || typeof item !== 'object') {
                    return { ok: false, error: 'AI 未返回该题答案' };
                }
                if (q.category === 'objective') {
                    const rawLetters = Array.isArray(item.letters)
                        ? item.letters
                        : (typeof item.letters === 'string' && item.letters.trim()
                            ? item.letters.trim().split(/[\\s,、]+/)
                            : []);
                    const letters = rawLetters.map((l) => clean(l).toUpperCase()).filter(Boolean);
                    if (!letters.length) return { ok: false, error: '未给出有效选项字母' };
                    if (new Set(letters).size !== letters.length) return { ok: false, error: '存在重复选项字母' };
                    if (!isMultiKind(q.kind) && letters.length !== 1) {
                        return { ok: false, error: q.kind + '仅允许单选，但返回了 ' + letters.length + ' 项' };
                    }
                    const invalid = letters.filter((l) => !q.options.some((o) => o.letter === l));
                    if (invalid.length) {
                        return { ok: false, error: '包含页面不存在的选项：' + invalid.join('、') };
                    }
                    return { ok: true, answer: { letters } };
                }
                if (q.category === 'blank') {
                    const rawBlanks = Array.isArray(item.blanks)
                        ? item.blanks.map((b) => String(b ?? '').trim()).filter(Boolean)
                        : (typeof item.text === 'string' && item.text.trim() && q.fields.length === 1 ? [item.text.trim()] : []);
                    if (rawBlanks.length !== q.fields.length) {
                        return { ok: false, error: '需填 ' + q.fields.length + ' 空，但返回了 ' + rawBlanks.length + ' 个答案' };
                    }
                    return { ok: true, answer: { blanks: rawBlanks } };
                }
                const text = String(item.text || '').trim();
                if (!text) return { ok: false, error: '主观题返回内容为空' };
                return { ok: true, answer: { text } };
            },

            async _fillSingleExamAnswer(q, ans) {
                try {
                    if (stopped) return { ok: false, error: '会话已停止' };
                    if (q.category === 'objective') {
                        const targetLetters = ans.letters || [];
                        for (const letter of targetLetters) {
                            if (stopped) return { ok: false, error: '会话已停止' };
                            const option = q.options.find((o) => o.letter === letter);
                            if (!option?.element?.isConnected) {
                                return { ok: false, error: '选项 ' + letter + ' 元素已失效' };
                            }
                            if (isOptionSelected(option.element)) continue;
                            try { option.element.scrollIntoView({ block: 'nearest' }); } catch { /* ignore */ }
                            const before = q.card.outerHTML;
                            option.element.click();
                            await sleep(150);
                            let after = q.card.outerHTML;
                            if (before === after && !isOptionSelected(option.element)) {
                                const innerBtn = option.element.querySelector('[onclick], .num_option, .num_option_dx, input, label, a, span');
                                if (innerBtn && innerBtn !== option.element) {
                                    innerBtn.click();
                                    await sleep(150);
                                    after = q.card.outerHTML;
                                }
                            }
                            if (before === after && !isOptionSelected(option.element)) {
                                return { ok: false, error: '选项 ' + letter + ' 点击后未确认选中' };
                            }
                        }
                        return { ok: true };
                    }
                    if (q.category === 'blank') {
                        const blanks = ans.blanks || [];
                        for (let b = 0; b < q.fields.length; b++) {
                            if (stopped) return { ok: false, error: '会话已停止' };
                            const field = q.fields[b];
                            try { field.root?.scrollIntoView?.({ block: 'nearest' }); } catch { /* ignore */ }
                            const ok = fillEditableField(field, blanks[b]);
                            await sleep(150);
                            if (!ok) {
                                return { ok: false, error: '第 ' + (b + 1) + ' 空未能成功写入输入框' };
                            }
                        }
                        return { ok: true };
                    }
                    const field = q.fields[0];
                    if (!field) return { ok: false, error: '未找到主观题输入框' };
                    try { field.root?.scrollIntoView?.({ block: 'nearest' }); } catch { /* ignore */ }
                    const ok = fillEditableField(field, ans.text);
                    await sleep(180);
                    if (!ok) return { ok: false, error: '主观题编辑器未能成功写入' };
                    return { ok: true };
                } catch (err) {
                    return { ok: false, error: String(err?.message || err) };
                }
            },

            async _processExamQuestions(unseenQuestions) {
                if (this._examBatchBusy || stopped || this.configs.mode !== 'exam') return;
                this._examBatchBusy = true;
                try {
                    const deduped = [];
                    const batchSeen = new Set();
                    for (const q of unseenQuestions) {
                        const sig = examQuestionSignature(q);
                        if (this._examSolvedSignatures.has(sig) || batchSeen.has(sig)) continue;
                        batchSeen.add(sig);
                        q._examSig = sig;
                        q._examSeq = ++this._examSeqCounter;
                        q._examNo = extractExamQuestionNo(q, q._examSeq);
                        deduped.push(q);
                    }
                    if (!deduped.length) return;

                    // 1. 已有草稿保护：检测到已有选项或非空输入的题目直接跳过锁定，绝不覆写且不消耗 Token
                    const draftReportItems = [];
                    const blankQuestions = [];
                    for (const q of deduped) {
                        const draft = detectExamDraft(q);
                        if (draft.hasDraft) {
                            this._examSolvedSignatures.add(q._examSig);
                            draftReportItems.push({
                                signature: q._examSig,
                                seq: q._examSeq,
                                questionNo: q._examNo,
                                type: q.kind,
                                question: q.title,
                                tier: 'skipped_draft',
                                status: 'skipped_draft',
                                answer: draft.answer,
                                voteSummary: '已有草稿/已跳过',
                                analysis: '检测到考场已有作答内容，已跳过保护（绝不覆写、未消耗 Token）',
                                error: '',
                                candidates: [],
                            });
                        } else {
                            blankQuestions.push(q);
                        }
                    }

                    if (draftReportItems.length > 0) {
                        emitLog('info', '检测到 ' + draftReportItems.length + ' 道已有草稿题目，已跳过锁定（绝不覆写、不消耗 Token）');
                        sendToHost({
                            type: 'examReviewReport',
                            examTitle: document.title || '',
                            items: draftReportItems,
                            done: blankQuestions.length === 0,
                        });
                    }

                    if (!blankQuestions.length) return;

                    // 1.5 分离常规题与疑似附件上传题（纯上传题必分离；文字+上传题仅在题干明显要求上传/带素材链接时进入双重判定）
                    const attachmentCandidates = [];
                    const regularQuestions = [];
                    for (const q of blankQuestions) {
                        const isPureUpload = q.category === 'upload';
                        const isHintedUpload = Boolean(
                            q.uploadInfo?.hasUploadControl
                            && q.uploadInfo?.stemAsksUpload
                            && (q.category !== 'blank' || q.uploadInfo?.hasStandaloneUpload),
                        );
                        if (isPureUpload || isHintedUpload) {
                            attachmentCandidates.push(q);
                            this._examAttachmentCards.set(q._examSig, q);
                        } else {
                            regularQuestions.push(q);
                        }
                    }

                    // 2. 先分批边算边填常规题（默认 12 题/批，突破 50 题硬截断且避免 max_tokens 截断）
                    const batchSize = Math.max(1, Math.min(25, Number(this.configs.examBatchSize) || 12));
                    const batches = [];
                    for (let start = 0; start < regularQuestions.length; start += batchSize) {
                        batches.push(regularQuestions.slice(start, start + batchSize));
                    }
                    if (regularQuestions.length > 0) {
                        emitLog(
                            'info',
                            '本次识别到 ' + regularQuestions.length + ' 道常规空白新题' +
                            (batches.length > 1 ? ('（分 ' + batches.length + ' 批，每批最多 ' + batchSize + ' 题）') : '') +
                            '：' + regularQuestions.slice(0, 12).map((q) => q.kind).join('/') +
                            (regularQuestions.length > 12 ? '...' : ''),
                        );
                    }

                    for (let b = 0; b < batches.length; b++) {
                        if (stopped || this.configs.mode !== 'exam' || !isExamPage()) break;
                        const rawBatch = batches[b];
                        const lateDraftItems = [];
                        const batch = [];
                        for (const q of rawBatch) {
                            const lateDraft = detectExamDraft(q);
                            if (lateDraft.hasDraft) {
                                this._examSolvedSignatures.add(q._examSig);
                                lateDraftItems.push({
                                    signature: q._examSig,
                                    seq: q._examSeq,
                                    questionNo: q._examNo,
                                    type: q.kind,
                                    question: q.title,
                                    tier: 'skipped_draft',
                                    status: 'skipped_draft',
                                    answer: lateDraft.answer,
                                    voteSummary: '已有草稿/已跳过',
                                    analysis: '检测到你在等待批次期间已手动填写，已跳过保护（绝不覆写、未消耗 Token）',
                                    error: '',
                                    candidates: [],
                                });
                            } else {
                                batch.push(q);
                            }
                        }
                        if (lateDraftItems.length > 0) {
                            emitLog('info', '第 ' + (b + 1) + '/' + batches.length + ' 批检测到 ' + lateDraftItems.length + ' 道人工已填题目，已跳过保护');
                            sendToHost({
                                type: 'examReviewReport',
                                batchIndex: b + 1,
                                totalBatches: batches.length,
                                examTitle: document.title || '',
                                items: lateDraftItems,
                                done: batch.length === 0 && b === batches.length - 1,
                            });
                        }
                        if (!batch.length) continue;
                        const hasEncryptedFont = batch.some((q) => detectDocEncryptedFont(q.doc));
                        const payload = batch.map((q, i) => {
                            const item = { id: i + 1, type: q.kind, question: q.title, hasImage: cardHasContentImage(q.card) };
                            if (q.category === 'objective') {
                                item.options = q.options.map((o) => ({ letter: o.letter, text: o.text }));
                            } else if (q.category === 'blank') {
                                item.blankCount = q.fields.length;
                            }
                            return item;
                        });
                        const needsVision = hasEncryptedFont || payload.some((item) => item.hasImage);
                        const batchLabel = (b + 1) + '/' + batches.length;
                        this._setState('exam_assist');
                        emitLog(
                            'info',
                            '正在请求 AI' +
                            (this.configs.examHasDoubtReview ? '（DeepSeek 初选 + 存疑双模型复核）' : ' 3 路共识') +
                            '作答（第 ' + batchLabel + ' 批，共 ' + batch.length + ' 题' +
                            (hasEncryptedFont ? ' · 加密字体视觉识题' : (needsVision ? ' · 含图视觉识题' : '')) + '）...',
                        );

                        let hostResult = null;
                        let batchError = '';
                        this._activeQuizQuestions = batch;
                        try {
                            hostResult = await askHost('askDeepSeek', {
                                questions: payload,
                                isVideoQuiz: false,
                                examMode: true,
                                hasEncryptedFont,
                                needsVision,
                                batchLabel,
                                examTitle: document.title || '',
                                chapterTitle: document.title || '在线考试',
                            }, 360000);
                        } catch (err) {
                            batchError = String(err?.message || err);
                        } finally {
                            this._activeQuizQuestions = null;
                        }
                        if (stopped) break;

                        if (batchError) {
                            const isFatalConfig = /未配置 DeepSeek API Key/i.test(batchError);
                            const errItems = batch.map((q) => {
                                this._examSolvedSignatures.add(q._examSig);
                                return {
                                    signature: q._examSig,
                                    seq: q._examSeq,
                                    questionNo: q._examNo,
                                    type: q.kind,
                                    question: q.title,
                                    tier: 'error',
                                    status: 'error',
                                    answer: '',
                                    voteSummary: 'AI 请求失败',
                                    analysis: '',
                                    error: batchError,
                                    candidates: [],
                                };
                            });
                            if (isFatalConfig) {
                                // 缺少 API Key 时同步锁定后续批次，防止被动轮询反复刷错
                                for (let rem = b + 1; rem < batches.length; rem++) {
                                    for (const rq of batches[rem]) {
                                        this._examSolvedSignatures.add(rq._examSig);
                                    }
                                }
                            }
                            sendToHost({
                                type: 'examReviewReport',
                                batchIndex: b + 1,
                                totalBatches: batches.length,
                                examTitle: document.title || '',
                                items: errItems,
                                done: isFatalConfig || b === batches.length - 1,
                            });
                            emitLog('error', '第 ' + batchLabel + ' 批作答失败（' + batchError + '），已标异常跳过');
                            if (isFatalConfig) break;
                            continue;
                        }

                        const rawAnswers = Array.isArray(hostResult?.answers) ? hostResult.answers : [];
                        const rawMeta = Array.isArray(hostResult?.questionMeta) ? hostResult.questionMeta : [];
                        const batchReportItems = [];
                        const filledSummary = [];
                        let filledCount = 0;
                        let failedCount = 0;

                        // 3. 单题容错校验与回填：单题异常仅跳过标异常，绝不中断其余题目
                        for (let i = 0; i < batch.length; i++) {
                            if (stopped) break;
                            const q = batch[i];
                            const localId = i + 1;
                            // 写入永久锁定集合：此后绝不打断或覆写人工修改
                            this._examSolvedSignatures.add(q._examSig);

                            const rawAns = rawAnswers.find((a) => Number(a?.id) === localId);
                            const meta = rawMeta.find((m) => Number(m?.id) === localId) || null;
                            const displayQuestion = (meta?.transcribedQuestion && meta.transcribedQuestion.length >= 3)
                                ? meta.transcribedQuestion
                                : q.title;
                            const metaCandidates = Array.isArray(meta?.candidates) ? meta.candidates : [];

                            const checked = this._validateSingleExamAnswer(q, rawAns);
                            if (!checked.ok) {
                                failedCount++;
                                emitLog('warn', '第 ' + q._examNo + ' 题答案校验失败（' + checked.error + '），已跳过并标异常');
                                batchReportItems.push({
                                    signature: q._examSig,
                                    seq: q._examSeq,
                                    questionNo: q._examNo,
                                    type: q.kind,
                                    question: displayQuestion,
                                    tier: 'error',
                                    status: 'error',
                                    answer: '',
                                    voteSummary: '答案校验失败',
                                    analysis: meta?.analysis || '',
                                    error: checked.error,
                                    reviewChain: meta?.reviewChain || '',
                                    escalated: Boolean(meta?.escalated),
                                    overturned: Boolean(meta?.overturned),
                                    stillDisputed: Boolean(meta?.stillDisputed),
                                    candidates: metaCandidates,
                                });
                                continue;
                            }

                            // 回填前二次核查：若学生在 AI 思考期间已手动填写本题，绝不覆写人工改动
                            const midDraft = detectExamDraft(q);
                            if (midDraft.hasDraft) {
                                emitLog('info', '第 ' + q._examNo + ' 题检测到你已手动填写，已跳过保护（绝不覆写）');
                                batchReportItems.push({
                                    signature: q._examSig,
                                    seq: q._examSeq,
                                    questionNo: q._examNo,
                                    type: q.kind,
                                    question: displayQuestion,
                                    tier: 'skipped_draft',
                                    status: 'skipped_draft',
                                    answer: midDraft.answer,
                                    voteSummary: '人工已填/已跳过',
                                    analysis: '检测到 AI 作答期间你已手动填写本题，已保留人工答案（绝不覆写）',
                                    error: '',
                                    candidates: metaCandidates,
                                });
                                continue;
                            }

                            const filled = await this._fillSingleExamAnswer(q, checked.answer);
                            const brief = formatExamLocalAnswer(checked.answer);
                            if (!filled.ok) {
                                failedCount++;
                                emitLog('warn', '第 ' + q._examNo + ' 题页面回填失败（' + filled.error + '），已跳过并标异常');
                                batchReportItems.push({
                                    signature: q._examSig,
                                    seq: q._examSeq,
                                    questionNo: q._examNo,
                                    type: q.kind,
                                    question: displayQuestion,
                                    tier: 'error',
                                    status: 'error',
                                    answer: brief,
                                    voteSummary: '页面填写失败',
                                    analysis: meta?.analysis || '',
                                    error: filled.error,
                                    reviewChain: meta?.reviewChain || '',
                                    escalated: Boolean(meta?.escalated),
                                    overturned: Boolean(meta?.overturned),
                                    stillDisputed: Boolean(meta?.stillDisputed),
                                    candidates: metaCandidates,
                                });
                                continue;
                            }

                            filledCount++;
                            const validTiers = new Set(['arbitrated', 'majority', 'subjective', 'unanimous']);
                            const tier = (q.category === 'subjective' && !meta?.escalated)
                                ? 'subjective'
                                : (validTiers.has(meta?.tier) ? meta.tier : 'unanimous');
                            batchReportItems.push({
                                signature: q._examSig,
                                seq: q._examSeq,
                                questionNo: q._examNo,
                                type: q.kind,
                                question: displayQuestion,
                                tier,
                                status: 'filled',
                                answer: brief,
                                voteSummary: meta?.voteSummary || (tier === 'subjective' ? '主观题' : '已完成'),
                                analysis: meta?.analysis || '',
                                error: '',
                                reviewChain: meta?.reviewChain || '',
                                escalated: Boolean(meta?.escalated),
                                overturned: Boolean(meta?.overturned),
                                stillDisputed: Boolean(meta?.stillDisputed),
                                candidates: metaCandidates,
                            });
                            filledSummary.push({
                                id: q._examNo,
                                type: q.kind,
                                question: displayQuestion,
                                letters: checked.answer.letters || [],
                                blanks: checked.answer.blanks || [],
                                text: checked.answer.text || '',
                            });
                        }
                        if (stopped) break;

                        if (filledSummary.length > 0) {
                            sendToHost({
                                type: 'quizAnswers',
                                mode: 'examAssist',
                                answers: filledSummary,
                                model: hostResult?.model || '',
                            });
                        }
                        sendToHost({
                            type: 'examReviewReport',
                            batchIndex: b + 1,
                            totalBatches: batches.length,
                            model: hostResult?.model || '',
                            usedVision: Boolean(hostResult?.usedVision),
                            examTitle: document.title || '',
                            items: batchReportItems,
                            done: b === batches.length - 1,
                        });
                            emitLog(
                                failedCount > 0 ? 'warn' : 'success',
                                '第 ' + batchLabel + ' 批已自动填写 ' + filledCount + ' 题' +
                                (failedCount > 0 ? ('，异常跳过 ' + failedCount + ' 题') : '') +
                                (this.configs.examAutoSubmit ? '（审核无误将自动推进与交卷）' : '（交卷需你本人操作）'),
                            );
                        }

                        // 4. 逐题处理附件上传题（双重判定 + AI 生成预览 + 安全拦截不自动交白卷）
                        if (attachmentCandidates.length > 0 && !stopped && this.configs.mode === 'exam' && isExamPage()) {
                            emitLog('warn', '检测到 ' + attachmentCandidates.length + ' 道疑似附件/图纸上传题，正在生成预览并锁住自动交卷以防漏传...');
                            for (const aq of attachmentCandidates) {
                                if (stopped || this.configs.mode !== 'exam' || !isExamPage()) break;
                                const lateDraft = detectExamDraft(aq);
                                if (lateDraft.hasDraft) {
                                    this._examSolvedSignatures.add(aq._examSig);
                                    sendToHost({
                                        type: 'examReviewReport',
                                        examTitle: document.title || '',
                                        items: [{
                                            signature: aq._examSig,
                                            seq: aq._examSeq,
                                            questionNo: aq._examNo,
                                            type: aq.kind,
                                            question: aq.title,
                                            tier: 'skipped_draft',
                                            status: 'skipped_draft',
                                            answer: lateDraft.answer,
                                            voteSummary: '已有草稿/已跳过',
                                            analysis: '检测到本题已填写或已上传附件，已跳过保护',
                                            error: '',
                                            candidates: [],
                                        }],
                                        done: false,
                                    });
                                    continue;
                                }

                                this._examSolvedSignatures.add(aq._examSig);
                                this._activeQuizQuestions = [aq];
                                let prepRes = null;
                                let prepErr = '';
                                try {
                                    prepRes = await askHost('prepareExamAttachment', {
                                        signature: aq._examSig,
                                        seq: aq._examSeq,
                                        questionNo: aq._examNo,
                                        questionType: aq.kind,
                                        question: aq.title,
                                        hasTextField: aq.fields.length > 0,
                                        hasImage: cardHasContentImage(aq.card),
                                        hasUploadControl: Boolean(aq.uploadInfo?.hasUploadControl),
                                        hasStandaloneUpload: Boolean(aq.uploadInfo?.hasStandaloneUpload),
                                        acceptExts: aq.uploadInfo?.acceptExts || [],
                                        uploadHints: aq.uploadInfo?.uploadHints || '',
                                        materialLinks: aq.uploadInfo?.materialLinks || [],
                                        examTitle: document.title || '',
                                    }, 360000);
                                } catch (err) {
                                    prepErr = String(err?.message || err);
                                } finally {
                                    this._activeQuizQuestions = null;
                                }
                                if (stopped) break;

                                if (prepErr || !prepRes) {
                                    this._examPendingUploads.add(aq._examSig);
                                    sendToHost({
                                        type: 'examReviewReport',
                                        examTitle: document.title || '',
                                        items: [{
                                            signature: aq._examSig,
                                            seq: aq._examSeq,
                                            questionNo: aq._examNo,
                                            type: aq.kind,
                                            question: aq.title,
                                            tier: 'upload_manual',
                                            status: 'upload_manual',
                                            answer: '',
                                            voteSummary: '附件生成异常 · 请人工上传',
                                            analysis: prepErr || '附件生成失败，请在考场手动上传文件',
                                            error: prepErr || '附件生成失败',
                                            candidates: [],
                                            attachment: {
                                                status: 'manual',
                                                needsManual: true,
                                                manualReason: prepErr || '附件自动生成失败，请手动上传',
                                                canAutoUpload: Boolean(aq.uploadInfo?.hasStandaloneUpload),
                                            },
                                        }],
                                        done: true,
                                    });
                                    continue;
                                }

                                // 双重判定确认：带文字框的普通主观题，其实不需要上传附件
                                if (prepRes.requiresUpload === false && aq.fields.length > 0) {
                                    const textAns = String(prepRes.companionText || '').trim();
                                    let fillRes = { ok: false, error: '未生成有效文字答案' };
                                    if (textAns) {
                                        if (detectExamDraft(aq).hasDraft) {
                                            fillRes = { ok: true, error: '' };
                                        } else {
                                            fillRes = await this._fillSingleExamAnswer(aq, { text: textAns })
                                                .catch((err) => ({ ok: false, error: String(err?.message || err) }));
                                        }
                                    }
                                    sendToHost({
                                        type: 'examReviewReport',
                                        examTitle: document.title || '',
                                        items: [{
                                            signature: aq._examSig,
                                            seq: aq._examSeq,
                                            questionNo: aq._examNo,
                                            type: aq.kind,
                                            question: aq.title,
                                            tier: fillRes.ok ? 'subjective' : 'error',
                                            status: fillRes.ok ? 'filled' : 'error',
                                            answer: textAns ? (textAns.length > 80 ? textAns.slice(0, 77) + '...' : textAns) : '',
                                            voteSummary: fillRes.ok ? '主观题（确认无需上传附件）' : '页面填写失败',
                                            analysis: prepRes.summary || '双重判定为普通文字主观题，已填写文字答案',
                                            error: fillRes.ok ? '' : (fillRes.error || '页面填写失败'),
                                            candidates: [],
                                        }],
                                        done: true,
                                    });
                                    continue;
                                }

                                // 确认为附件题：若有配套文本框说明则先填入，但不自动上传，推送预览卡片给副窗
                                this._examPendingUploads.add(aq._examSig);
                                if (prepRes.companionText && aq.fields.length > 0 && !detectExamDraft(aq).hasDraft) {
                                    await this._fillSingleExamAnswer(aq, { text: prepRes.companionText }).catch(() => {});
                                }
                                sendToHost({
                                    type: 'examReviewReport',
                                    examTitle: document.title || '',
                                    items: [{
                                        signature: aq._examSig,
                                        seq: aq._examSeq,
                                        questionNo: aq._examNo,
                                        type: aq.kind,
                                        question: aq.title,
                                        tier: prepRes.tier === 'upload_manual' ? 'upload_manual' : 'upload_pending',
                                        status: prepRes.tier === 'upload_manual' ? 'upload_manual' : 'upload_pending',
                                        answer: prepRes.attachment?.fileName || (prepRes.tier === 'upload_manual' ? '需人工上传' : '附件已就绪待确认'),
                                        voteSummary: prepRes.voteSummary || (prepRes.tier === 'upload_manual' ? '复杂图纸/素材 · 建议人工上传' : '附件已生成 · 请在副窗预览确认'),
                                        analysis: prepRes.attachment?.summary || prepRes.attachment?.manualReason || '',
                                        error: prepRes.tier === 'upload_manual' ? (prepRes.attachment?.manualReason || '') : '',
                                        candidates: [],
                                        attachment: {
                                            ...(prepRes.attachment || {}),
                                            canAutoUpload: Boolean(aq.uploadInfo?.hasStandaloneUpload),
                                        },
                                    }],
                                    done: true,
                                });
                            }
                        }
                } finally {
                    this._activeQuizQuestions = null;
                    this._examBatchBusy = false;
                }
            },

            _resolveExamAttachmentCard(signature) {
                const cached = this._examAttachmentCards.get(signature);
                if (cached?.card?.isConnected) return cached;
                const live = extractQuestions();
                for (const q of live) {
                    const sig = examQuestionSignature(q);
                    if (sig === signature) {
                        this._examAttachmentCards.set(signature, q);
                        return q;
                    }
                }
                return null;
            },

            _findExamAttachmentFileInput(signature) {
                const q = this._resolveExamAttachmentCard(signature);
                if (!q?.card) return null;
                const inputs = Array.from(q.card.querySelectorAll('input[type="file"]'))
                    .filter((inp) => !inp.disabled && !inp.closest('.edui-toolbar, .edui-dialog'));
                return inputs[0] || null;
            },

            _clickExamAttachmentTrigger(signature) {
                const q = this._resolveExamAttachmentCard(signature);
                if (!q?.card) return false;
                try { q.card.scrollIntoView({ block: 'center' }); } catch { /* ignore */ }
                const btns = Array.from(q.card.querySelectorAll(
                    'button, a, label, span, div, [role="button"], .addAttach, .uploadBtn, .webuploader-pick',
                )).filter((el) => {
                    if (!visible(el) || el.closest('.edui-toolbar, .edui-dialog')) return false;
                    if (el.children.length > 3) return false;
                    const txt = clean(el.innerText || el.textContent || el.getAttribute('title') || el.getAttribute('aria-label'));
                    if (UPLOAD_BTN_TEXT_RE.test(txt) && txt.length <= 28) return true;
                    return /\\b(addAttach|uploadBtn|webuploader-pick|add-attach|upload-attach|exam-upload)\\b/i.test(String(el.className || ''));
                });
                if (btns.length > 0) {
                    btns[0].click();
                    return true;
                }
                const inp = this._findExamAttachmentFileInput(signature);
                if (inp) {
                    inp.click();
                    return true;
                }
                return false;
            },

            _markExamAttachmentAutoUploaded(signature) {
                const sig = String(signature || '').trim();
                if (!sig) return false;
                this._examPendingUploads.delete(sig);
                const cached = this._examAttachmentCards.get(sig);
                if (cached) cached._manualUploadReported = true;
                return true;
            },

            _detectExamAttachmentUploaded(signature) {
                const q = this._resolveExamAttachmentCard(signature);
                if (!q?.card) return [];
                return detectUploadedAttachments(q.card);
            },

            async _resumeExamAutoSubmitNow() {
                if (stopped || this.configs.mode !== 'exam' || this._examSubmitted) {
                    return { submitted: false, reason: '当前不处于可交卷状态' };
                }
                this._examSubmitBlockedWarnedSig = '';
                const submitDoc = courseDocuments().find((d) => Boolean(findExamSubmitButton(d)));
                if (!submitDoc) {
                    return { submitted: false, reason: '当前页面未找到交卷按钮（若为分屏试卷请先翻到最后一页）' };
                }
                return await this._submitExamSafely(submitDoc);
            },

            async _confirmExamSubmitDialog() {
                for (let i = 0; i < 24; i++) {
                    if (stopped) throw new Error('脚本已停止');
                    if (isExamSubmittedPage()) return true;
                    const dialogs = courseDocuments().flatMap((doc) =>
                        Array.from(doc.querySelectorAll('#popok,[role="dialog"],[role="alertdialog"],.layui-layer-dialog,.el-message-box,.modal,.maskDiv,.popDiv')),
                    );
                    const platformBtn = dialogs.find((el) => el.id === 'popok' && visible(el));
                    if (platformBtn) {
                        const message = clean(platformBtn.ownerDocument.querySelector('#popcontent')?.innerText);
                        const hasUnanswered = /还有\\s*\\d+\\s*题未作答|有题目未作答|存在未答题|未答完/.test(message);
                        if (hasUnanswered && this.configs.examSubmitRequireNoError) {
                            const cancelBtn = platformBtn.ownerDocument.querySelector('#popcancel, .popCancel');
                            if (cancelBtn && visible(cancelBtn)) cancelBtn.click();
                            throw new Error('考场交卷提示仍有未作答题（' + message.slice(0, 80) + '），已安全取消自动交卷');
                        }
                        emitLog('info', '确认考场交卷弹窗：' + (message || '确定交卷'));
                        platformBtn.click();
                        return true;
                    }
                    const dialog = dialogs.find((el) => el.id !== 'popok' && visible(el) && /交卷|提交|确认|确定|作答/.test(clean(el.innerText)));
                    if (dialog) {
                        const dText = clean(dialog.innerText);
                        if (/还有\\s*\\d+\\s*题未作答|有题目未作答|存在未答题|未答完/.test(dText) && this.configs.examSubmitRequireNoError) {
                            const cancelBtn = findButton(dialog, '取消') || findButton(dialog, '继续作答');
                            if (cancelBtn) cancelBtn.click();
                            throw new Error('考场交卷提示仍有未作答题（' + dText.slice(0, 80) + '），已安全取消自动交卷');
                        }
                        const confirmBtn = findButton(dialog, '确认交卷')
                            || findButton(dialog, '确定交卷')
                            || findButton(dialog, '确定')
                            || findButton(dialog, '确认')
                            || findButton(dialog, '提交')
                            || findButton(dialog, '交卷');
                        if (confirmBtn) {
                            emitLog('info', '确认考场交卷弹窗：' + clean(confirmBtn.innerText || confirmBtn.value));
                            confirmBtn.click();
                            return true;
                        }
                    }
                    await sleep(250);
                }
                return false;
            },

            async _submitExamSafely(submitDoc) {
                if (stopped || this.configs.mode !== 'exam' || !this.configs.examAutoSubmit || this._examSubmitted || this._examSubmitInFlight) {
                    return { submitted: false, reason: '未触发自动交卷条件' };
                }
                this._examSubmitInFlight = true;
                try {
                    let gate = null;
                    try {
                        gate = await askHost('checkExamReadyToSubmit', {}, 15000);
                    } catch (err) {
                        return { submitted: false, reason: '交卷前状态校验失败：' + (err?.message || err) };
                    }
                    if (!gate?.allowSubmit) {
                        return { submitted: false, reason: gate?.reason || '未通过交卷前准确率守门检查' };
                    }
                    const submitBtn = findExamSubmitButton(submitDoc);
                    if (!submitBtn) {
                        return { submitted: false, reason: '当前页面未找到可点击的交卷按钮' };
                    }

                    this._setState('exam_submitting');
                    const c = gate.counts || {};
                    emitLog(
                        'info',
                        '全部题目已审核并回填完成（共 ' + (c.total || 0) + ' 题，异常 0 题），1.5 秒后自动执行交卷...',
                    );
                    await sleep(1500);
                    if (stopped) return { submitted: false, reason: '脚本已停止' };

                    try {
                        submitBtn.scrollIntoView({ block: 'center' });
                        submitBtn.click();
                        await this._confirmExamSubmitDialog();

                        for (let wait = 0; wait < 40; wait++) {
                            if (stopped) break;
                            await sleep(500);
                            if (isExamSubmittedPage() || !findExamSubmitButton(submitDoc)) {
                                this._examSubmitted = true;
                                this._setState('exam_submitted');
                                sendToHost({
                                    type: 'examSubmitted',
                                    gradeText: detectQuizGradeText(),
                                });
                                return { submitted: true };
                            }
                        }
                        return { submitted: false, reason: '已点击交卷但页面未跳转且交卷按钮仍存在，请人工确认是否交卷成功' };
                    } catch (err) {
                        const msg = String(err?.message || err);
                        emitLog('warn', msg);
                        return { submitted: false, reason: msg };
                    }
                } finally {
                    this._examSubmitInFlight = false;
                }
            },

            _tryExamAutoEnter() {
                if (!this.configs.examAutoEnter || this._examAntiCheatBlocked) return false;
                const pageText = clean(courseDocuments().map((d) => d.body?.innerText || '').join(' '));
                const curHref = String(location.href || '');
                const looksLikePreExamPage = /(?:exam|testStart|reVersion|examNotice|exam-ans)/i.test(curHref)
                    || /考试须知|考生须知|考试说明|考试时间|开始作答|诚信考试|确认进入考试|开始考试|人脸识别|活体检测|摄像头权限/.test(pageText);
                if (!looksLikePreExamPage) return false;
                if (/人脸识别|活体检测|需要开启摄像头|摄像头权限|请使用学习通客户端|仅限移动端考试|滑动拼图验证/.test(pageText)) {
                    this._examAntiCheatBlocked = true;
                    const msg = '检测到本场考试要求人脸识别/摄像头或学习通客户端监考，服务端无头模式无法自动通过，请改用本地电脑桌面端开考';
                    emitLog('error', msg);
                    sendToHost({ type: 'alert', alertType: 'pausedOrError', message: msg });
                    return true;
                }
                if (this._examAutoEnterAttempts >= 3) return false;
                for (const d of courseDocuments()) {
                    for (const cb of d.querySelectorAll('input[type="checkbox"]')) {
                        if (visible(cb) && !cb.checked) {
                            const lbl = clean(cb.closest('label, p, div, li')?.innerText || '');
                            if (/阅读|同意|知晓|承诺|诚信|须知/.test(lbl)) cb.click();
                        }
                    }
                    const startBtn = Array.from(d.querySelectorAll('a, button, input[type="button"], input[type="submit"], span, div')).find((el) => {
                        if (!visible(el) || el.children.length > 2) return false;
                        const t = clean(el.innerText || el.value || el.title);
                        return /^(?:开始考试|进入考试|继续考试|开始作答|立即开始|进入答题|确定开始|确认进入)$/.test(t);
                    });
                    if (startBtn) {
                        this._examAutoEnterAttempts++;
                        emitLog('info', '服务端无头模式检测到开考确认页，自动点击「' + clean(startBtn.innerText || startBtn.value) + '」...');
                        startBtn.click();
                        return true;
                    }
                }
                return false;
            },

            async _examPollTick() {
                if (stopped || this.configs.mode !== 'exam' || this._examBatchBusy || this._examPollBusy || this._examSubmitted) return;
                this._examPollBusy = true;
                try {
                    if (isExamSubmittedPage()) {
                        this._examSubmitted = true;
                        this._setState('exam_submitted');
                        sendToHost({ type: 'examSubmitted', gradeText: detectQuizGradeText() });
                        return;
                    }
                    if (!isExamPage()) {
                        if (this.configs.examAutoEnter && !/passport2\\.chaoxing\\.com\\/login/i.test(String(location.href || ''))) {
                            if (this._tryExamAutoEnter()) return;
                        }
                        if (this._examEnteredOnce) {
                            this._examEnteredOnce = false;
                            this._examEmptyDiagUrl = '';
                            emitLog('info', '已离开考试页面，继续待命等待新考场...');
                        }
                        if (!this._examWaitLogged) {
                            this._examWaitLogged = true;
                            emitLog('info', '正在等待进入考试页面（请在本地浏览器窗口自行登录并进入考场，无超时限制）...');
                        }
                        if (this._state !== 'exam_waiting') {
                            this._setState('exam_waiting');
                        }
                        return;
                    }

                    if (!this._examEnteredOnce) {
                        this._examEnteredOnce = true;
                        this._examWaitLogged = false;
                        this._examEmptyDiagUrl = '';
                        emitLog(
                            'warn',
                            this.configs.examAutoSubmit
                                ? '检测到考试页面：将自动完成初选 + 存疑复核、自动下一题，并在确认无未填异常后自动交卷。'
                                : (this.configs.examAutoNext
                                    ? '检测到考试页面：自动填答并自动下一题，最后交卷需你手动点击。'
                                    : '检测到考试页面：自动填答，绝不自动交卷。'),
                        );
                    }

                    const initialQuestions = extractQuestions();
                    if (!initialQuestions.length) {
                        if (this._tryExamAutoEnter()) return;
                        const diagKey = String(location.href || '');
                        if (this._examEmptyDiagUrl !== diagKey) {
                            this._examEmptyDiagUrl = diagKey;
                            emitLog('warn', '检测到考试页面结构，但暂未提取到可作答题目（可能为开始前确认页、加载中或只读预览页；进入正式答题界面后会自动识别，或点击「重新接管」重试）');
                        }
                    } else {
                        this._examEmptyDiagUrl = '';
                    }
                    const hasUnseen = initialQuestions.some((q) => !this._examSolvedSignatures.has(examQuestionSignature(q)));
                    if (hasUnseen) {
                        // 轻等 350ms 让无刷新翻页的 DOM 渲染稳定，再提取未处理新题
                        this._setState('exam_assist');
                        await sleep(350);
                        if (stopped || this.configs.mode !== 'exam' || !isExamPage()) return;
                        const settledQuestions = extractQuestions();
                        const unseen = settledQuestions.filter((q) => !this._examSolvedSignatures.has(examQuestionSignature(q)));
                        if (unseen.length > 0) {
                            await this._processExamQuestions(unseen);
                        }
                    }
                    if (stopped || this.configs.mode !== 'exam' || !isExamPage() || this._examSubmitted) return;

                    // 被动监听已追踪附件题：若用户在考场浏览器中手动上传了附件，立即通知宿主同步副窗状态
                    if (this._examAttachmentCards.size > 0) {
                        for (const [sig, aq] of this._examAttachmentCards.entries()) {
                            if (aq._manualUploadReported) continue;
                            if (!aq?.card?.isConnected) continue;
                            const files = detectUploadedAttachments(aq.card);
                            if (files.length > 0) {
                                aq._manualUploadReported = true;
                                this._examPendingUploads.delete(sig);
                                sendToHost({
                                    type: 'examAttachmentUploadedManual',
                                    signature: sig,
                                    files,
                                });
                            }
                        }
                    }

                    // 再次提取当前页，确认无待作答新题后再决定：自动下一题 / 自动交卷 / 交还人工
                    const currentQuestions = extractQuestions();
                    const stillUnseen = currentQuestions.some((q) => !this._examSolvedSignatures.has(examQuestionSignature(q)));
                    if (stillUnseen) return;

                    if (this.configs.examAutoNext && currentQuestions.length > 0) {
                        const nextBtn = findExamNextButton();
                        if (nextBtn) {
                            const pendingUploadSigs = currentQuestions
                                .map(examQuestionSignature)
                                .filter((sig) => this._examPendingUploads.has(sig));
                            if (pendingUploadSigs.length > 0) {
                                const pauseKey = pendingUploadSigs.join('|');
                                if (this._examUploadPauseWarnedSig !== pauseKey) {
                                    this._examUploadPauseWarnedSig = pauseKey;
                                    emitLog('warn', '当前题屏存在待确认上传的附件题，已暂停「自动下一题」等待附件上传完成...');
                                }
                                if (this._state !== 'exam_ready') {
                                    this._setState('exam_ready');
                                }
                                return;
                            }
                            const pageSig = currentQuestions.map(examQuestionSignature).join('||') + '@' + String(location.href || '');
                            const sameAsLast = pageSig === this._examLastNextClickSig;
                            const elapsedSinceClick = Date.now() - (this._examLastNextClickAt || 0);
                            if (!sameAsLast || (this._examSameSigClickCount < 2 && elapsedSinceClick >= 8000)) {
                                this._examLastNextClickSig = pageSig;
                                this._examLastNextClickAt = Date.now();
                                this._examSameSigClickCount = sameAsLast ? (this._examSameSigClickCount + 1) : 1;
                                const btnLabel = clean(nextBtn.innerText || nextBtn.value || nextBtn.title) || '下一题';
                                emitLog('info', '当前题屏已审核完成，自动点击「' + btnLabel + '」...');
                                await sleep(500);
                                if (stopped || this.configs.mode !== 'exam') return;
                                nextBtn.scrollIntoView({ block: 'center' });
                                nextBtn.click();
                                return;
                            }
                            if (this._examSameSigClickCount >= 2 && this._examSubmitBlockedWarnedSig !== ('stuck@' + pageSig)) {
                                this._examSubmitBlockedWarnedSig = 'stuck@' + pageSig;
                                emitLog('warn', '点击「下一题/下一页」后题目未切换，请检查是否已到末页或存在未满足的校验规则');
                            }
                        }
                    }

                    if (this.configs.examAutoSubmit && currentQuestions.length > 0) {
                        const submitDoc = courseDocuments().find((d) => Boolean(findExamSubmitButton(d)));
                        if (submitDoc) {
                            const submitSig = 'sub@' + currentQuestions.map(examQuestionSignature).join('||') + '@' + String(location.href || '');
                            if (this._examSubmitBlockedWarnedSig !== submitSig) {
                                const subRes = await this._submitExamSafely(submitDoc);
                                if (!subRes.submitted) {
                                    this._examSubmitBlockedWarnedSig = submitSig;
                                    emitLog('warn', subRes.reason || '未执行自动交卷，已转为等待人工核对交卷');
                                    sendToHost({ type: 'examSubmitAborted', message: subRes.reason || '存在未填异常题，已安全暂停交卷' });
                                    this._setState('exam_ready');
                                }
                                return;
                            }
                        }
                    }

                    if (this._state !== 'exam_ready') {
                        this._setState('exam_ready');
                        emitLog(
                            'success',
                            this.configs.examAutoSubmit
                                ? '本屏题目已审核处理完成，等待满足交卷条件或由你手动核对交卷'
                                : '本屏题目已处理完成，控制权已永久交还：请直接在浏览器内核对并手动交卷（翻页出现新题将自动补答，绝不覆写人工改动）',
                        );
                    }
                } finally {
                    this._examPollBusy = false;
                }
            },

            _runExamAssist() {
                this._isPlaying = false;
                this._clearCheckInterval();
                clearInterval(this._examMonitorInterval);
                this._examMonitorInterval = setInterval(() => {
                    this._examPollTick().catch((err) => {
                        emitLog('error', '考试辅助轮询异常：' + (err?.message || err));
                    });
                }, 2000);
                this._examPollTick().catch((err) => {
                    emitLog('error', '考试辅助异常：' + (err?.message || err));
                });
            },

            _initCellData(silent = false) {
                const el = this._getTreeContainer();
                const cells = Array.from(el.children).filter((c) => c.tagName === 'UL')
                    .flatMap((ul) => Array.from(ul.children).filter((li) => li.tagName === 'LI'));
                this._cellData.cells = cells.length;
                let nCellCounts = 0;
                let completedCount = 0;
                let globalIndex = 0;
                let foundCurrent = false;

                const chapterInfos = cells.map((cell) => {
                    const pEl = cell.querySelector('.firstLayer .posCatalog_name, .posCatalog_select.firstLayer .posCatalog_name');
                    const parentTitle = pEl ? clean(pEl.getAttribute('title') || pEl.textContent) : '';
                    const nCells = Array.from(cell.querySelectorAll('.posCatalog_select:not(.firstLayer)'));
                    const unitTitles = nCells.map((n) => {
                        const s = n.querySelector('.posCatalog_name');
                        return s ? clean(s.getAttribute('title') || s.textContent) : '';
                    }).filter(Boolean);
                    return { parentTitle, nCells, unitTitles };
                });

                chapterInfos.forEach((info, i) => {
                    info.nCells.forEach((node, j) => {
                        nCellCounts++;
                        const isLocked = Boolean(node.querySelector('.catalog_points_sa'));
                        const hasPending = Boolean(node.querySelector('.orangeNew, .catalog_points_yi, input.jobUnfinishCount'));
                        const isCompleted = !isLocked && !hasPending && Boolean(node.querySelector('.icon_Completed, .icon_yiwanc'));
                        if (isCompleted) completedCount++;
                        if (node.classList.contains('posCatalog_active')) {
                            this._cellData.currentCellIndex = i;
                            this._cellData.currentNCellIndex = j;
                            globalIndex = nCellCounts;
                            foundCurrent = true;
                            const titleSpan = node.querySelector('.posCatalog_name');
                            if (titleSpan) {
                                this._cellData.currentVideoTitle = titleSpan.getAttribute('title') || clean(titleSpan.textContent);
                            }
                            this._cellData.currentParentChapterTitle = info.parentTitle || '';
                            const outlineParts = [];
                            if (i > 0 && chapterInfos[i - 1].parentTitle) {
                                outlineParts.push('上一章：' + chapterInfos[i - 1].parentTitle + (chapterInfos[i - 1].unitTitles.length ? '（' + chapterInfos[i - 1].unitTitles.slice(-3).join(' / ') + '）' : ''));
                            }
                            if (info.unitTitles.length) {
                                outlineParts.push('本章小节：' + info.unitTitles.slice(0, 10).join(' / '));
                            }
                            if (i + 1 < chapterInfos.length && chapterInfos[i + 1].parentTitle) {
                                outlineParts.push('下一章：' + chapterInfos[i + 1].parentTitle);
                            }
                            this._cellData.chapterOutline = outlineParts.join('；').slice(0, 420);
                        }
                    });
                });

                this._cellData.nCells = nCellCounts;
                this._cellData.completedUnits = completedCount;
                this._cellData.currentUnitGlobalIndex = globalIndex;
                if (!silent && !foundCurrent && nCellCounts > 0) {
                    emitLog('warn', '未定位到当前激活的目录节点');
                }
                if (!silent) this._pushTelemetry();
            },

            _getTreeContainer() {
                if (!this._treeContainerEl || !this._treeContainerEl.isConnected) {
                    const el = document.querySelector('#coursetree');
                    if (!el) throw new Error('找不到课程目录（#coursetree）');
                    this._treeContainerEl = el;
                }
                return this._treeContainerEl;
            },

            _findAllCourseVideos() {
                const found = [];
                const seen = new Set();
                const pushVideo = (video, containerFinished) => {
                    if (!video || seen.has(video)) return;
                    seen.add(video);
                    const finished = Boolean(containerFinished || video.ended || this._completedVideos.has(video));
                    found.push({ video, finished });
                };

                const walkFrame = (frame, depth, inheritedFinished) => {
                    if (depth > 2) return;
                    let frameDoc = null;
                    try { frameDoc = frame.contentDocument || frame.contentWindow?.document; } catch { return; }
                    if (!frameDoc) return;

                    const parentCardFinished = Boolean(
                        inheritedFinished ||
                        frame.closest?.('.ans-attach-ct.ans-job-finished') ||
                        frame.parentElement?.classList?.contains('ans-job-finished'),
                    );

                    const exactVideos = frameDoc.querySelectorAll('video#video_html5_api, video[id*="video_html5"]');
                    for (const v of exactVideos) {
                        pushVideo(v, parentCardFinished);
                    }
                    if (exactVideos.length === 0) {
                        for (const v of frameDoc.querySelectorAll('video')) {
                            const rect = v.getBoundingClientRect();
                            if ((rect.width >= 100 && rect.height >= 100) || Number(v.duration) > 0) {
                                pushVideo(v, parentCardFinished);
                            }
                        }
                    }

                    const nested = frameDoc.querySelectorAll('iframe.ans-insertvideo-online, iframe[src*="video"], iframe');
                    for (const nf of nested) {
                        walkFrame(nf, depth + 1, parentCardFinished);
                    }
                };

                try {
                    for (const frame of document.querySelectorAll('iframe')) {
                        walkFrame(frame, 0, false);
                    }
                } catch {
                    // ignore cross-origin frames
                }
                return found;
            },

            _getVideoEl() {
                if (this._videoEl && this._videoEl.isConnected && !this._completedVideos.has(this._videoEl)) {
                    return this._videoEl;
                }
                this._videoEl = null;
                const all = this._findAllCourseVideos();
                if (!all.length) return null;
                const candidate = all.find((item) => !item.finished) || all[0];
                this._videoEl = candidate.video;
                this._forceMute(this._videoEl);
                return this._videoEl;
            },

            _onCurrentVideoFinished(el) {
                if (el && this._completedVideos.has(el)) return;
                const title = this._cellData.currentVideoTitle || '当前视频';
                if (el) this._completedVideos.add(el);
                this._isPlaying = false;
                this._clearCheckInterval();
                this._detachVideoEvents();

                const remaining = this._findAllCourseVideos().filter((item) => !item.finished);
                if (remaining.length > 0) {
                    emitLog('success', '「' + title + '」当前视频播放完成，继续播放本节下一个视频任务点（剩余 ' + remaining.length + ' 个）');
                    this._videoEl = remaining[0].video;
                    this._scheduleTimer(() => this.play(), 1000);
                    return;
                }

                if (this.configs.autoCompleteDocAudio && !this._docAudioTaskGen && (this._findPendingAudio() || this._findPendingDocument())) {
                    emitLog('success', '「' + title + '」视频播放完成，继续处理本页剩余文档/音频任务点...');
                    this._videoEl = null;
                    this._tryTimes = 0;
                    this._scheduleTimer(() => this.play(), 1000);
                    return;
                }

                const cardsInfo = this._inspectCardsAttachments();
                if (this.configs.mode === 'full' && cardsInfo.ready && cardsInfo.hasWork && !cardsInfo.allWorksPassed && !quizCompleted()) {
                    emitLog('success', '「' + title + '」播放完成，当前页包含待完成测验，准备作答...');
                    this._videoEl = null;
                    this._advanceChapterTest();
                    return;
                }

                emitLog('success', '「' + title + '」播放完成，准备进入下一步...');
                this._videoEl = null;
                this._scheduleTimer(() => this.nextUnit(), 1000);
            },

            _videoEventHandle() {
                const el = this._videoEl;
                if (!el || this._eventVideoEl === el) return;
                this._detachVideoEvents();
                this._eventVideoEl = el;
                this._boundVideoHandlers = {
                    ended: () => {
                        if (stopped) return;
                        this._onCurrentVideoFinished(el);
                    },
                    loadedmetadata: () => {
                        if (stopped || this._manualPaused) return;
                        this._applyPlaybackRate(el);
                        if (this.configs.autoplay && !this._isPlaying) this.play();
                    },
                    play: () => {
                        this._isPlaying = true;
                        this._stepSwitchPending = false;
                        this._applyPlaybackRate(el);
                        if (Number(el.readyState || 0) >= 2 && Number.isFinite(el.duration) && el.duration > 0) {
                            this._setState('playing');
                        }
                        const v = this._getVideoEl();
                        this._guardLastTime = Number(v?.currentTime || 0);
                        this._guardLastWallTs = Date.now();
                    },
                    playing: () => {
                        this._isPlaying = true;
                        this._stepSwitchPending = false;
                        this._applyPlaybackRate(el);
                        this._setState('playing');
                    },
                    ratechange: () => {
                        if (stopped || this._manualPaused) return;
                        const curRate = Number(el.playbackRate || 1);
                        if (Math.abs(curRate - this.configs.playbackRate) <= 0.05) return;
                        const now = Date.now();
                        if (this.configs.playbackRate > 1.01 && Math.abs(curRate - 1.0) < 0.05) {
                            if (now - this._rateResetWindowStart > 5000) {
                                this._rateResetWindowStart = now;
                                this._rateResetCount = 1;
                            } else {
                                this._rateResetCount++;
                            }
                            if (this._rateResetCount >= 3) {
                                this.configs.playbackRate = 1.0;
                                this._rateResetCount = 0;
                                emitLog('warn', '检测到播放器主动锁定 1x 倍速（课程开启了禁止倍速），已自动切换为 1x 稳定播放');
                                this._pushTelemetry();
                                return;
                            }
                        }
                        if (now - this._lastRateApplyTs >= 500) {
                            this._lastRateApplyTs = now;
                            this._applyPlaybackRate(el);
                        }
                    },
                    pause: () => {
                        if (this._manualPaused) this._setState('paused');
                    },
                };
                el.addEventListener('ended', this._boundVideoHandlers.ended);
                el.addEventListener('loadedmetadata', this._boundVideoHandlers.loadedmetadata);
                el.addEventListener('play', this._boundVideoHandlers.play);
                el.addEventListener('playing', this._boundVideoHandlers.playing);
                el.addEventListener('ratechange', this._boundVideoHandlers.ratechange);
                el.addEventListener('pause', this._boundVideoHandlers.pause);
            },

            _bindPageGuards() {
                if (this._pageGuards) return;
                this._spoofDocVisible(document);
                const preventPause = (e) => {
                    e.stopImmediatePropagation();
                    e.stopPropagation();
                    e.preventDefault();
                };
                const resumePlaybackNow = (e) => {
                    if (e) {
                        e.stopImmediatePropagation();
                        e.stopPropagation();
                    }
                    const v = this._getVideoEl();
                    if (v && v.paused && this._isPlaying && !v.ended) {
                        this._tryResumePlayback('page-event');
                    }
                };
                this._pageGuards = { preventPause, resumePlaybackNow };
                document.addEventListener('mouseleave', preventPause, true);
                window.addEventListener('mouseleave', preventPause, true);
                document.addEventListener('mouseout', preventPause, true);
                window.addEventListener('mouseout', preventPause, true);
                window.addEventListener('blur', resumePlaybackNow, true);
                document.addEventListener('visibilitychange', resumePlaybackNow, true);
            },

            _unbindPageGuards() {
                if (!this._pageGuards) return;
                const { preventPause, resumePlaybackNow } = this._pageGuards;
                document.removeEventListener('mouseleave', preventPause, true);
                window.removeEventListener('mouseleave', preventPause, true);
                document.removeEventListener('mouseout', preventPause, true);
                window.removeEventListener('mouseout', preventPause, true);
                window.removeEventListener('blur', resumePlaybackNow, true);
                document.removeEventListener('visibilitychange', resumePlaybackNow, true);
                this._pageGuards = null;
            },

            _detachVideoEvents() {
                if (!this._eventVideoEl || !this._boundVideoHandlers) return;
                try {
                    this._eventVideoEl.removeEventListener('ended', this._boundVideoHandlers.ended);
                    this._eventVideoEl.removeEventListener('loadedmetadata', this._boundVideoHandlers.loadedmetadata);
                    this._eventVideoEl.removeEventListener('play', this._boundVideoHandlers.play);
                    this._eventVideoEl.removeEventListener('playing', this._boundVideoHandlers.playing);
                    this._eventVideoEl.removeEventListener('ratechange', this._boundVideoHandlers.ratechange);
                    this._eventVideoEl.removeEventListener('pause', this._boundVideoHandlers.pause);
                } catch {
                    // ignore
                }
                this._eventVideoEl = null;
                this._boundVideoHandlers = null;
            },

            destroy() {
                stopped = true;
                this._navGen++;
                this._isPlaying = false;
                this._playInFlight = false;
                this._videoQuizBusy = false;
                this._docAudioTaskGen = 0;
                this._liveTaskBusy = false;
                this._activeAudioEl = null;
                this._activeQuizQuestions = null;
                this._examBatchBusy = false;
                this._examPollBusy = false;
                this._clearAllTimers();
                this._clearCheckInterval();
                clearInterval(this._examMonitorInterval);
                this._examMonitorInterval = null;
                this._unbindPageGuards();
                this._unbindIframeGuards();
                if (this._telemetryInterval) {
                    clearInterval(this._telemetryInterval);
                    this._telemetryInterval = null;
                }
                this._detachVideoEvents();
                for (const [, entry] of hostPending) {
                    if (entry.timer) clearTimeout(entry.timer);
                    entry.reject(new Error('页面控制器已销毁'));
                }
                hostPending.clear();
            },
        };

        PAGE[AGENT_KEY] = agent;
        PAGE.app = agent;

        try {
            if (agent.configs.mode !== 'exam') {
                agent._bindPageGuards();
            }
            agent.run();
        } catch (err) {
            emitLog('error', '控制器启动失败：' + (err?.message || err));
        }
    }

    startWhenReady();
})(${JSON.stringify(initialOptions)});`;
}
