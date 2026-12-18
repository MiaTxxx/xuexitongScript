export const NOTIFY_PROVIDERS = [
    'pushplus',
    'serverchan',
    'bark',
    'feishu',
    'dingtalk',
    'wecom',
    'webhook',
];

const notifyCooldownMap = new Map();

export function maskNotifyTarget(raw) {
    const str = String(raw || '').trim();
    if (!str) return '未配置';
    if (str.length <= 10) return `${str.slice(0, 2)}****`;
    if (/^https?:\/\//i.test(str)) {
        try {
            const u = new URL(str);
            const pathPart = u.pathname.length > 14 ? `${u.pathname.slice(0, 10)}...${u.pathname.slice(-4)}` : u.pathname;
            return `${u.origin}${pathPart}${u.search ? '?***' : ''}`;
        } catch {
            // fallback
        }
    }
    return `${str.slice(0, 4)}****${str.slice(-4)}`;
}

function buildNotifyRequest(provider, target, payload) {
    const title = String(payload.title || '学习通托管通知').trim();
    const message = String(payload.message || '').trim();
    const panelUrl = String(payload.panelUrl || '').trim();
    const mdLines = [
        `### ${title}`,
        '',
        message,
    ];
    if (panelUrl) {
        mdLines.push('', `[打开控制台](${panelUrl})`);
    }
    const markdownBody = mdLines.join('\n');

    if (provider === 'pushplus') {
        return {
            url: 'https://www.pushplus.plus/send',
            body: {
                token: target,
                title,
                content: markdownBody,
                template: 'markdown',
            },
        };
    }

    if (provider === 'serverchan') {
        const cleanKey = target.replace(/^https?:\/\/sctapi\.ftqq\.com\//i, '').replace(/\.send$/i, '');
        return {
            url: `https://sctapi.ftqq.com/${encodeURIComponent(cleanKey)}.send`,
            body: {
                title,
                desp: markdownBody,
            },
        };
    }

    if (provider === 'bark') {
        const base = /^https?:\/\//i.test(target)
            ? target.replace(/\/+$/, '')
            : `https://api.day.app/${encodeURIComponent(target)}`;
        const body = {
            title,
            body: message,
            group: '学习通托管',
        };
        if (panelUrl) body.url = panelUrl;
        return { url: base, body };
    }

    if (provider === 'feishu') {
        return {
            url: target,
            body: {
                msg_type: 'text',
                content: {
                    text: panelUrl ? `${title}\n${message}\n控制台：${panelUrl}` : `${title}\n${message}`,
                },
            },
        };
    }

    if (provider === 'dingtalk') {
        return {
            url: target,
            body: {
                msgtype: 'markdown',
                markdown: {
                    title,
                    text: markdownBody,
                },
            },
        };
    }

    if (provider === 'wecom') {
        return {
            url: target,
            body: {
                msgtype: 'markdown',
                markdown: {
                    content: markdownBody,
                },
            },
        };
    }

    // 通用 Webhook JSON POST
    return {
        url: target,
        body: {
            event: payload.event || 'info',
            title,
            message,
            userId: payload.userId || '',
            courseName: payload.courseName || '',
            panelUrl,
            timestamp: new Date().toISOString(),
        },
    };
}

export async function sendNotification(notifyConfig, eventObj = {}, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    const force = Boolean(options.force);
    const cfg = notifyConfig && typeof notifyConfig === 'object' ? notifyConfig : {};
    if (!force && !cfg.enabled) {
        return { sent: false, skipped: 'disabled' };
    }
    const provider = NOTIFY_PROVIDERS.includes(cfg.provider) ? cfg.provider : 'pushplus';
    const target = String(cfg.target || '').trim();
    if (!target) {
        if (force) throw new Error('请先填写推送 Token 或 Webhook 地址');
        return { sent: false, skipped: 'empty_target' };
    }
    if (['feishu', 'dingtalk', 'wecom', 'webhook'].includes(provider) && !/^https?:\/\//i.test(target)) {
        if (force) throw new Error(`通道 ${provider} 需要填写以 http:// 或 https:// 开头的 Webhook 地址`);
        return { sent: false, skipped: 'invalid_url' };
    }

    const eventKey = String(eventObj.event || 'info');
    if (!force && cfg.events && typeof cfg.events === 'object' && cfg.events[eventKey] === false) {
        return { sent: false, skipped: 'event_disabled' };
    }

    const cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : 60000;
    const dedupKey = `${eventObj.userId || 'global'}:${eventKey}:${eventObj.dedupTag || ''}`;
    const now = Date.now();
    const shouldCooldown = !force && cooldownMs > 0 && eventKey !== 'courseCompleted' && eventKey !== 'queueDispatched';
    const prevCooldownAt = notifyCooldownMap.get(dedupKey);
    if (shouldCooldown) {
        const lastAt = prevCooldownAt || 0;
        if (now - lastAt < cooldownMs) {
            return { sent: false, skipped: 'cooldown' };
        }
        // 在发起请求前先占位冷却，避免并发告警穿透冷却窗造成重复推送
        notifyCooldownMap.set(dedupKey, now);
    }

    const reqSpec = buildNotifyRequest(provider, target, {
        ...eventObj,
        panelUrl: eventObj.panelUrl || cfg.panelUrl || '',
    });

    try {
        const resp = await fetchImpl(reqSpec.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify(reqSpec.body),
            signal: AbortSignal.timeout(10000),
        });
        const text = await resp.text().catch(() => '');
        if (!resp.ok) {
            throw new Error(`推送接口返回 HTTP ${resp.status}${text ? `：${text.slice(0, 120)}` : ''}`);
        }
        // 校验主流平台 JSON 业务码（PushPlus/Bark code=200、Server酱/飞书 code=0|StatusCode=0、钉钉/企微 errcode=0）
        try {
            const json = JSON.parse(text);
            if (provider === 'pushplus' && json && typeof json.code === 'number' && json.code !== 200) {
                throw new Error(`PushPlus 返回错误（code=${json.code}）：${json.msg || ''}`);
            }
            if (provider === 'serverchan' && json && typeof json.code === 'number' && json.code !== 0) {
                throw new Error(`Server酱返回错误（code=${json.code}）：${json.message || json.info || ''}`);
            }
            if (provider === 'bark' && json && typeof json.code === 'number' && json.code !== 200) {
                throw new Error(`Bark 返回错误（code=${json.code}）：${json.message || ''}`);
            }
            if ((provider === 'dingtalk' || provider === 'wecom') && json && typeof json.errcode === 'number' && json.errcode !== 0) {
                throw new Error(`机器人返回错误（errcode=${json.errcode}）：${json.errmsg || ''}`);
            }
            if (provider === 'feishu' && json && typeof json.code === 'number' && json.code !== 0) {
                throw new Error(`飞书返回错误（code=${json.code}）：${json.msg || ''}`);
            }
            if (provider === 'feishu' && json && typeof json.StatusCode === 'number' && json.StatusCode !== 0) {
                throw new Error(`飞书返回错误（StatusCode=${json.StatusCode}）：${json.StatusMessage || ''}`);
            }
        } catch (parseOrBizErr) {
            if (parseOrBizErr instanceof Error && /返回错误/.test(parseOrBizErr.message)) {
                throw parseOrBizErr;
            }
        }

        notifyCooldownMap.set(dedupKey, now);
        if (notifyCooldownMap.size > 200) {
            for (const [k, ts] of notifyCooldownMap.entries()) {
                if (now - ts > 600000) notifyCooldownMap.delete(k);
            }
        }
        return { sent: true, provider, status: resp.status };
    } catch (err) {
        if (shouldCooldown) {
            if (prevCooldownAt === undefined) notifyCooldownMap.delete(dedupKey);
            else notifyCooldownMap.set(dedupKey, prevCooldownAt);
        }
        throw err;
    }
}

export async function testNotification(notifyConfig, options = {}) {
    return sendNotification(
        notifyConfig,
        {
            event: 'test',
            title: '学习通托管系统 · 测试推送成功',
            message: '恭喜！手机推送通道已连通。后续课程刷完、自动接力、主观题待确认或登录失效时将自动通知你。',
            userId: 'admin',
        },
        { ...options, force: true },
    );
}
