// ==UserScript==
// @name         小云雀图视下载 V8每日密码版
// @namespace    https://github.com/workbuddy/xyq-nomark-v8-daily
// @version      8.0.2
// @description  每日密码版 + 图片/视频无水印下载：每天自动重置，解锁密码由管理者每日更新到 GitHub 仓库(GitHub API 直读 xyq-pass.txt，自动解码 base64)，日期不符或密码源未更新一律拒绝解锁；未解锁不创建任何UI。解锁后可用文件名列表批量下载、hover就地下载、下载记录持久化、诊断条、复制链接；视频Hook页面fetch/XHR/SSE响应与<video>标签，提取origin_video/download_url/play_addr/流地址，清理lr水印参数并把cd水印位置0，无水印优先、失败回退原流；精确域名注入。
// @author       WorkBuddy
// @downloadURL  https://cdn.jsdelivr.net/gh/Hzhiaihude/xyq-pass@main/xiaoyunque-v8.user.js
// @updateURL    https://cdn.jsdelivr.net/gh/Hzhiaihude/xyq-pass@main/xiaoyunque-v8.user.js
// @match        *://xyq.jianying.com/*
// @match        *://xiaoyunque.jianying.com/*
// @match        *://www.xiaoyunque.com/*
// @match        *://*.xiaoyunque.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_setClipboard
// @grant        GM_notification
// @connect      *
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    /* ==================== 状态 ==================== */
    // asset: {id, type:'image'|'video', url, cleanUrl, filename, status, tag, el}
    let assets = [];
    let selected = new Set();
    let nextId = 1;
    let panel = null, listEl = null, sourceSel = null, countEl = null, toggle = null, diagBox = null, statEl = null;
    let hoverBtn = null, hoverMenu = null;
    let hoveredUrl = null, menuPinned = false;
    let btnHover = false, menuHover = false, hideTimer = null, toast = null;
    let diagEl = null;
    let activeTab = 'all'; // all | image | video

    function log(...a) { console.log('[XYQ-V8.2]', ...a); }

    // 严格域名 gate：只认小云雀自己的域名，排除即梦(jimeng.jianying.com)、B站等所有其它站点
    const XYQ_HOST = /^(xyq\.jianying\.com|xiaoyunque\.jianying\.com|www\.xiaoyunque\.com)$/i;
    function isXyqHost() { return XYQ_HOST.test(location.hostname) || /^[a-z0-9-]+\.xiaoyunque\.com$/i.test(location.hostname); }

    /* ==================== 下载记录持久化 ==================== */
    const DL_KEY = 'xyq_v9_downloaded';
    let dlRecord = Object.create(null);
    function loadRecord() {
        try { dlRecord = JSON.parse(GM_getValue(DL_KEY, '{}')) || Object.create(null); }
        catch (e) { dlRecord = Object.create(null); }
        // 兼容 V7 / V8.0.1 老记录
        try {
            const old = JSON.parse(GM_getValue('xyq_v7_downloaded', '{}')) || {};
            for (const k of Object.keys(old)) if (!dlRecord[k]) dlRecord[k] = old[k];
        } catch (e) {}
    }
    function saveRecord() { try { GM_setValue(DL_KEY, JSON.stringify(dlRecord)); } catch (e) {} }
    // 稳定 key：取 URL 主体(~之前)，同一素材的不同 tplv / 水印参数变体得到同一个 key；视频加 v: 前缀
    function keyOf(a) {
        const u = a && (a.url || a);
        if (!u || typeof u !== 'string') return null;
        try {
            const pu = new URL(u);
            const seg = pu.pathname.split('/').filter(Boolean).pop() || '';
            const core = seg.split('~')[0].replace(/\.(png|jpe?g|webp|gif|bmp|image|mp4|m4v|webm|mov)$/i, '');
            const prefix = a && a.type === 'video' ? 'v:' : 'k:';
            if (core.length >= 8) return prefix + core;
            return prefix + (pu.pathname + pu.search).slice(-64);
        } catch (e) {}
        return (a && a.type === 'video' ? 'v:' : 'k:') + u.split('?')[0].slice(-64);
    }
    function isDownloaded(a) { const k = keyOf(a); return !!(k && dlRecord[k]); }
    function markDownloaded(a) { const k = keyOf(a); if (!k) return; dlRecord[k] = Date.now(); saveRecord(); }
    function dlCount() { return Object.keys(dlRecord).length; }

    /* ==================== 诊断 ==================== */
    let diagLogs = [];
    function dlog(msg) {
        diagLogs.unshift('[' + new Date().toLocaleTimeString() + '] ' + msg);
        if (diagLogs.length > 80) diagLogs.pop();
        if (diagBox && diagBox.style.display === 'block') renderDiag();
    }
    function setDiag(msg) { if (diagEl) diagEl.textContent = '小云雀V8.0.2 · ' + msg; }
    function renderDiag() {
        if (!diagBox) return;
        diagBox.innerHTML = diagLogs.length ? diagLogs.map(escapeHtml).join('<br>') : '暂无记录。';
    }
    function escapeHtml(s) {
        return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    /* ==================== 通用工具 ==================== */
    function notify(msg) {
        try { GM_notification({ text: msg, title: '小云雀 V8.0.2', timeout: 3000 }); } catch (e) {}
        showToast(msg);
        setDiag(msg);
    }
    function showToast(msg) {
        if (!toast) {
            toast = document.createElement('div');
            toast.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483645;background:rgba(0,0,0,.82);color:#fff;font:14px/1.5 -apple-system,"Microsoft YaHei",sans-serif;padding:9px 18px;border-radius:20px;pointer-events:none;opacity:0;transition:opacity .2s;max-width:80vw;text-align:center;';
            document.body.appendChild(toast);
        }
        toast.textContent = msg;
        toast.style.opacity = '1';
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { toast.style.opacity = '0'; }, 2800);
    }

    function isValidUrl(u) {
        if (!u || !/^https?:\/\//i.test(u)) return false;
        if (/logo|icon|avatar|badge|qrcode|sprite|placeholder|blank|loading/i.test(u)) return false;
        return true;
    }

    function originVariants(url) {
        const out = [];
        try {
            const p = new URL(url).pathname;
            if (!/~tplv-/.test(p)) return out;
            ['~tplv-origin_aigc', '~tplv-origin_aigc:origin_aigc'].forEach(rep => {
                const u = new URL(url);
                u.pathname = p.replace(/~tplv-[^/?]*/, rep);
                out.push(u.href);
            });
        } catch (e) {}
        return out;
    }

    function fetchBlob(url, isVideo) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                headers: isVideo
                    ? { 'Referer': location.origin + '/', 'Accept': 'video/mp4,video/*,*/*;q=0.8' }
                    : { 'Referer': location.href, 'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
                responseType: 'blob',
                timeout: isVideo ? 90000 : 30000,
                onload: r => {
                    const minSize = isVideo ? 4096 : 256;
                    if (r.status >= 200 && r.status < 300 && r.response && r.response.size > minSize) resolve(r.response);
                    else reject(new Error('HTTP ' + r.status + ' / size ' + (r.response ? r.response.size : 0)));
                },
                onerror: () => reject(new Error('网络错误')),
                ontimeout: () => reject(new Error('超时'))
            });
        });
    }

    function saveBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), isVideoName(filename) ? 60000 : 8000);
    }
    function isVideoName(n) { return /\.(mp4|m4v|webm|mov)$/i.test(n || ''); }

    /* ==================== 视频：去水印参数与识别 ==================== */
    // 字节系 VOD 视频水印常见控制位：
    //   lr=<水印图参数>  -> 直接删除
    //   cd=0|0|1|3      -> 第三位 1 表示叠水印，置 0
    // 前提：签名绑定 path，query 可清洗；若服务端仍返回带水印像素，则说明水印已烧录进 MP4，无解。
    function sanitizeVideoUrl(raw) {
        if (!raw || typeof raw !== 'string') return raw;
        let u = raw.replace(/\\\//g, '/').replace(/\\u002F/gi, '/').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&');
        try {
            const p = new URL(u);
            p.searchParams.delete('lr');
            const cd = p.searchParams.get('cd');
            if (cd) {
                const parts = cd.split('|');
                if (parts.length >= 3 && parts[2] === '1') {
                    parts[2] = '0';
                    p.searchParams.set('cd', parts.join('|'));
                }
            }
            return p.href;
        } catch (e) {
            return u.replace(/([?&])lr=[^&]*/gi, (m, sep) => sep === '?' ? '?' : '')
                    .replace(/cd=0(%7C|\|)0(%7C|\|)1(%7C|\|)(\d+)/gi,
                        (m, s1, s2, s3, d) => 'cd=0' + s1 + '0' + s2 + '0' + s3 + d)
                    .replace(/\?&+/g, '?').replace(/&&+/g, '&').replace(/\?$/, '');
        }
    }

    function hasWatermarkParams(u) {
        return /([?&]lr=|[?&]cd=0(%7C|\|)0(%7C|\|)1(%7C|\|))/i.test(u || '');
    }

    function looksLikeVideoUrl(u) {
        if (!u || typeof u !== 'string' || !/^https?:\/\//i.test(u)) return false;
        if (u.length > 4096) return false;
        if (/\.(mp4|m4v|webm|mov)(\?|#|$)/i.test(u)) return true;
        if (/([?&]lr=|[?&]cd=0(%7C|\|)0(%7C|\|)[01](%7C|\|))/i.test(u) && /(vod|video|mp4|play|tos|byteimg|bytedance|aweme|dreamina|jianying)/i.test(u)) return true;
        if (/(video|vod)\/(mp4|play|origin|download|transcode|bitrate)/i.test(u)) return true;
        return false;
    }

    function urlCore(url) {
        try {
            const pu = new URL(url);
            const seg = pu.pathname.split('/').filter(Boolean).pop() || '';
            const core = seg.split('~')[0].replace(/\.(png|jpe?g|webp|gif|bmp|image|mp4|m4v|webm|mov)$/i, '');
            if (core.length >= 8) return core.slice(0, 24);
        } catch (e) {}
        return String(url).replace(/[^a-z0-9]/gi, '').slice(0, 20) || 'media';
    }

    function videoFilename(url, title) {
        let base = '';
        try {
            const seg = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
            base = seg.split('~')[0].replace(/\.(mp4|m4v|webm|mov|image)$/i, '');
        } catch (e) {}
        if (title) {
            const safe = String(title).replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 60);
            if (safe) return safe + '.mp4';
        }
        if (base && base.length >= 4 && !/^\d+$/.test(base)) return base + '.mp4';
        return 'xyq_video_' + urlCore(url) + '.mp4';
    }

    // 视频候选：无水印清洗版优先，然后原始 URL；图片：原图变体优先，然后页面同款
    function candidatesOf(a, preferOrigin) {
        if (a.type === 'video') {
            const out = [];
            if (preferOrigin) {
                if (a.cleanUrl && a.cleanUrl !== a.url) out.push(a.cleanUrl);
                out.push(a.url);
                if (a.cleanUrl === a.url) {
                    const stripped = a.url.replace(/([?&])lr=[^&]*/gi, (m, sep) => sep === '?' ? '?' : '');
                    if (stripped !== a.url) out.push(stripped);
                }
            } else {
                out.push(a.url);
            }
            return [...new Set(out)];
        }
        return preferOrigin ? [...new Set([...originVariants(a.url), a.url])] : [a.url];
    }

    function videoTag(url) {
        if (!hasWatermarkParams(url)) return '净源';
        const cleaned = sanitizeVideoUrl(url);
        return cleaned !== url ? '可去水印' : '页面流';
    }

    /* ==================== 响应 Hook：抓接口里的视频地址 ==================== */
    let hookPending = [];
    let hookTimer = null;
    const seenVideoKeys = new Set();
    let hookCount = 0;
    let hookWalkAdded = 0;

    function onResponseText(text, src) {
        if (!text || typeof text !== 'string' || text.length > 12 * 1024 * 1024) return;
        if (!/(video|mp4|webm|play_addr|origin_video|download_url|landing_page|thread_file|get_item_info|generation|cd=|lr=)/i.test(text)) return;
        hookPending.push({ text, src });
        if (hookPending.length > 24) hookPending.shift();
        clearTimeout(hookTimer);
        hookTimer = setTimeout(() => {
            const batch = hookPending;
            hookPending = [];
            for (const item of batch) harvestVideos(item.text, item.src);
        }, 250);
    }

    function harvestVideos(text, src) {
        let added = 0;
        hookWalkAdded = 0;
        const tryJson = (s) => {
            try {
                const obj = JSON.parse(s);
                walk(obj, 0, '', 0);
            } catch (e) {}
        };
        if (/^data:|\ndata:/.test(text)) {
            const parts = text.split(/\r?\n/);
            let buf = '';
            for (const line of parts) {
                if (/^data:/i.test(line)) {
                    buf += line.replace(/^data:\s*/i, '');
                } else if (buf) {
                    tryJson(buf);
                    buf = '';
                }
            }
            if (buf) tryJson(buf);
        } else {
            tryJson(text);
            if (!hookWalkAdded) {
                const m = text.match(/<script[^>]*>([\s\S]{20,2000000}?)<\/script>/gi);
                if (m) m.forEach(seg => tryJson(seg.replace(/^<script[^>]*>|<\/script>$/gi, '')));
            }
        }
        added += hookWalkAdded;
        // 全文 URL 正则兜底（处理转义斜杠与字符串拼接）
        const unescaped = text.replace(/\\\//g, '/').replace(/\\u002F/gi, '/').replace(/\\u0026/gi, '&');
        const urlRe = /https?:\/\/[^\s"'<>\\)\]}]+/gi;
        let m, guard = 0;
        while ((m = urlRe.exec(unescaped)) && guard++ < 4000) {
            const u = m[0].replace(/[;,]+$/, '');
            if (looksLikeVideoUrl(u)) {
                if (addVideo(u, '', src)) added++;
            }
        }
        if (added) {
            hookCount += added;
            dlog('Hook 收录视频 +' + added + '（累计 ' + hookCount + '）来自 ' + String(src || '').slice(0, 70));
            renderList();
            setDiag('视频 ' + assets.filter(a => a.type === 'video').length + ' 条 · 图片 ' + assets.filter(a => a.type === 'image').length + ' 张');
        }
    }

    function walk(node, depth, fieldName, nodeCount) {
        if (depth > 14 || nodeCount > 6000 || !node) return;
        if (typeof node === 'string') {
            if (looksLikeVideoUrl(node) && addVideo(node, '', fieldName)) hookWalkAdded++;
            return;
        }
        if (Array.isArray(node)) {
            for (let i = 0; i < node.length && i < 1200; i++) walk(node[i], depth + 1, fieldName, nodeCount + i);
            return;
        }
        if (typeof node !== 'object') return;
        let title = '';
        for (const k of ['title', 'prompt', 'desc', 'description']) {
            if (typeof node[k] === 'string' && node[k].trim()) { title = node[k].trim(); break; }
        }
        let i = 0;
        for (const k of Object.keys(node)) {
            const v = node[k];
            if (typeof v === 'string' && looksLikeVideoUrl(v)) {
                if (addVideo(v, title, k)) hookWalkAdded++;
            } else if (v && typeof v === 'object') {
                walk(v, depth + 1, k, nodeCount + i);
            }
            i++;
        }
    }

    function addVideo(rawUrl, title, source) {
        const url = String(rawUrl || '').replace(/\\\//g, '/').replace(/\\u002F/gi, '/').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&');
        if (!looksLikeVideoUrl(url)) return false;
        const key = keyOf({ type: 'video', url });
        if (!key || seenVideoKeys.has(key)) return false;
        // 同一条基础视频只保留一种最优 URL：若后续发现更干净的（无水印参数或去水印版），替换现有 URL
        const existing = assets.find(a => a.type === 'video' && keyOf(a) === key);
        if (existing) {
            const curW = hasWatermarkParams(existing.url) ? 1 : 0;
            const newW = hasWatermarkParams(url) ? 1 : 0;
            if (newW < curW) {
                existing.url = url;
                existing.cleanUrl = sanitizeVideoUrl(url);
                existing.tag = videoTag(url);
                if (title && !existing.filename.includes('/')) existing.filename = videoFilename(url, title);
                dlog('升级视频源 ' + existing.filename + ' → ' + existing.tag);
            }
            return false;
        }
        seenVideoKeys.add(key);
        const clean = sanitizeVideoUrl(url);
        const a = {
            id: nextId++, type: 'video', url, cleanUrl: clean,
            filename: videoFilename(url, title),
            status: isDownloaded({ type: 'video', url }) ? '✓' : '',
            tag: videoTag(url), source: String(source || ''), el: null
        };
        assets.push(a);
        return true;
    }

    function installHooks() {
        const origFetch = window.fetch;
        if (origFetch && !origFetch.__xyqV82) {
            const hooked = function (...args) {
                return origFetch.apply(this, args).then(resp => {
                    try {
                        const ct = (resp.headers && resp.headers.get('content-type')) || '';
                        if (!ct || /(json|text|event-stream|javascript)/i.test(ct)) {
                            const clone = resp.clone ? resp.clone() : null;
                            if (clone) clone.text().then(t => onResponseText(t, (args[0] && args[0].url) || args[0] || '')).catch(() => {});
                        }
                    } catch (e) {}
                    return resp;
                });
            };
            hooked.__xyqV82 = true;
            window.fetch = hooked;
        }
        const origOpen = XMLHttpRequest.prototype.open;
        const origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (m, u, ...rest) {
            try { this.__xyqV82Url = typeof u === 'string' ? u : String(u); } catch (e) {}
            return origOpen.call(this, m, u, ...rest);
        };
        XMLHttpRequest.prototype.send = function (...args) {
            this.addEventListener('load', () => {
                try {
                    const ct = this.getResponseHeader('content-type') || '';
                    if (ct && !/(json|text|event-stream|javascript)/i.test(ct)) return;
                    onResponseText(this.responseText || '', this.__xyqV82Url || '');
                } catch (e) {}
            });
            return origSend.apply(this, args);
        };
    }

    /* ==================== DOM 扫描：图片 + 视频 ==================== */
    function extractFilename(el, url, idx) {
        const attrs = ['data-name', 'data-filename', 'data-title', 'alt', 'title'];
        for (const a of attrs) {
            const v = el.getAttribute && el.getAttribute(a);
            if (v && /\.(png|jpe?g|webp|gif|bmp)/i.test(v)) return v.trim();
        }
        let node = el;
        for (let i = 0; i < 4 && node; i++) {
            const parent = node.parentElement || node;
            for (const sib of parent.children || []) {
                if (sib === node) continue;
                const t = (sib.innerText || sib.textContent || '').trim();
                const m = t.match(/^([^\s"'<>]+\.(?:png|jpe?g|webp|gif|bmp))$/i);
                if (m) return m[1];
            }
            const pt = (parent.innerText || parent.textContent || '').trim();
            const pm = pt.match(/([^\s"'<>]+\.(?:png|jpe?g|webp|gif|bmp))/i);
            if (pm) return pm[1];
            node = parent;
        }
        try {
            const base = new URL(url).pathname.split('/').pop().split('?')[0];
            if (/\.(png|jpe?g|webp|gif|bmp)/i.test(base)) return base.split('~')[0];
        } catch (e) {}
        return `xyq_${urlCore(url)}.png`;
    }

    function scanAssets() {
        const found = [];
        const seen = new Set(assets.map(a => a.url));

        // 视频：<video src> / <source src> / data-* 属性
        document.querySelectorAll('video, source').forEach(v => {
            const url = v.currentSrc || v.src || v.getAttribute('data-src') || v.getAttribute('data-url') || '';
            if (!looksLikeVideoUrl(url) || seen.has(url)) return;
            seen.add(url);
            addVideo(url, v.getAttribute('title') || '', 'DOM');
        });
        document.querySelectorAll('[data-video-url],[data-play-url],[data-download-url]').forEach(el => {
            const url = el.getAttribute('data-video-url') || el.getAttribute('data-play-url') || el.getAttribute('data-download-url') || '';
            if (looksLikeVideoUrl(url)) addVideo(url, el.getAttribute('title') || '', 'DOM属性');
        });

        // 图片
        document.querySelectorAll('img').forEach(img => {
            const url = img.currentSrc || img.src || img.getAttribute('data-src') || img.getAttribute('data-original') || '';
            if (!isValidUrl(url) || seen.has(url)) return;
            seen.add(url);
            found.push({ id: nextId++, type: 'image', url, filename: extractFilename(img, url, found.length + 1), status: '', el: img });
        });
        document.querySelectorAll('[style*="background-image"]').forEach(el => {
            const m = (el.getAttribute('style') || '').match(/url\(["']?(https?:[^"')]+)["']?\)/);
            if (!m) return;
            const url = m[1];
            if (!isValidUrl(url) || seen.has(url)) return;
            seen.add(url);
            found.push({ id: nextId++, type: 'image', url, filename: extractFilename(el, url, found.length + 1), status: '', el });
        });

        found.forEach(f => {
            if (isDownloaded(f)) f.status = '✓';
            assets.push(f);
        });
        renderList();
        const vCount = assets.filter(a => a.type === 'video').length;
        dlog('扫描：新增图片 ' + found.length + ' 张，累计图片 ' + assets.filter(a => a.type === 'image').length + ' 张 / 视频 ' + vCount + ' 条');
        notify(`扫描完成：新增 ${found.length} 张图，累计 ${assets.length} 项（视频 ${vCount}，✓已下载 ${dlCount()}）`);
    }

    /* ==================== 列表渲染 ==================== */
    function mkBtn(text, fn, primary) {
        const b = document.createElement('button');
        b.textContent = text;
        b.style.cssText = 'border:0;border-radius:6px;padding:5px 8px;cursor:pointer;font-size:12px;background:' + (primary ? '#ff7a1a' : '#f5f5f5') + ';color:' + (primary ? '#fff' : '#333') + ';';
        b.onclick = fn;
        return b;
    }

    function visibleAssets() {
        if (activeTab === 'image') return assets.filter(a => a.type === 'image');
        if (activeTab === 'video') return assets.filter(a => a.type === 'video');
        return assets;
    }

    function updateCount() {
        const imgN = assets.filter(a => a.type === 'image').length;
        const vidN = assets.filter(a => a.type === 'video').length;
        if (countEl) countEl.textContent = `图 ${imgN} · 视 ${vidN} · 已选 ${selected.size} · ✓${assets.filter(isDownloaded).length}`;
        const dl = document.getElementById('__v7_dlbtn');
        if (dl) dl.textContent = `下载选中 (${selected.size})`;
        const tabs = document.getElementById('__v8_tabs');
        if (tabs) {
            tabs.querySelectorAll('button[data-tab]').forEach(b => {
                const t = b.getAttribute('data-tab');
                b.style.background = t === activeTab ? '#fff' : 'transparent';
                b.style.color = t === activeTab ? '#d64f00' : '#666';
                b.style.fontWeight = t === activeTab ? 'bold' : 'normal';
            });
        }
    }

    function statusText(a) {
        if (a.status === '…') return '⏳';
        if (a.status === '✗') return '✗';
        if (a.status === '✓' || isDownloaded(a)) return '✓';
        return '';
    }

    function renderList() {
        if (!listEl) return;
        listEl.innerHTML = '';
        const vis = visibleAssets();
        if (!vis.length) {
            const empty = document.createElement('div');
            empty.style.cssText = 'padding:14px 10px;color:#999;font-size:12px;text-align:center;';
            empty.textContent = activeTab === 'video'
                ? '暂未抓到视频：打开视频生成/播放后会自动收录，也可点「扫描素材」。'
                : '暂无素材，点「扫描素材」或悬停图片/视频。';
            listEl.appendChild(empty);
            updateCount();
            return;
        }
        vis.forEach((a, i) => {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid #f2f2f2;font-size:12px;';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = selected.has(a.id);
            cb.onchange = () => { cb.checked ? selected.add(a.id) : selected.delete(a.id); updateCount(); };

            const idx = document.createElement('span');
            idx.textContent = String(i + 1).padStart(2, '0');
            idx.style.cssText = 'color:#aaa;width:22px;flex:none;font-variant-numeric:tabular-nums;';

            const name = document.createElement('span');
            name.textContent = (a.type === 'video' ? '🎬 ' : '') + a.filename;
            name.title = a.url;
            name.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#333;';

            if (a.type === 'video' && a.tag) {
                const tag = document.createElement('span');
                tag.textContent = a.tag;
                tag.title = a.tag === '净源' ? 'URL 无水印控制参数' : (a.tag === '可去水印' ? '已识别 lr/cd 水印位，下载时优先清洗' : '页面原始流，可能含烧录水印');
                tag.style.cssText = 'flex:none;font-size:10px;padding:1px 5px;border-radius:4px;background:' +
                    (a.tag === '净源' ? '#e8f8f0;color:#1a8a5a' : a.tag === '可去水印' ? '#fff3e0;color:#d66a00' : '#f0f0f0;color:#777') + ';';
                row.append(cb, idx, name, tag);
            } else {
                row.append(cb, idx, name);
            }

            const st = document.createElement('span');
            const stTxt = statusText(a);
            st.textContent = stTxt;
            const stColor = stTxt === '✓' ? '#22a06b' : (stTxt === '✗' ? '#d32f2f' : stTxt === '⏳' ? '#ff7a1a' : '#999');
            st.style.cssText = 'width:22px;text-align:center;flex:none;font-size:12px;color:' + stColor + ';';
            if (stTxt === '✓' && isDownloaded(a)) st.title = '已于 ' + new Date(dlRecord[keyOf(a)]).toLocaleString() + ' 下载过';

            const one = mkBtn('下', () => downloadAsset(a, sourceSel.value === 'origin'));
            one.style.cssText = 'border:0;background:#fff5ee;color:#d64f00;border-radius:4px;padding:2px 7px;cursor:pointer;font-size:11px;flex:none;';

            row.append(st, one);
            listEl.appendChild(row);
        });
        updateCount();
        if (statEl) statEl.textContent = `图 ${assets.filter(a => a.type === 'image').length} · 视 ${assets.filter(a => a.type === 'video').length} · ✓已下载 ${assets.filter(isDownloaded).length} / 记录总数 ${dlCount()} · 跨刷新保留`;
    }

    /* ==================== 下载 ==================== */
    function setAssetStatus(a, st) {
        a.status = st;
        renderList();
        if (hoverBtn && hoverBtn._url === a.url) {
            hoverBtn.textContent = st === '…' ? '⏳' : st === '✗' ? '✗' : '✓';
        }
    }

    async function downloadAsset(a, preferOrigin) {
        const urls = candidatesOf(a, preferOrigin);
        const errs = [];
        setAssetStatus(a, '…');
        for (const url of urls) {
            try {
                const isVid = a.type === 'video';
                const blob = await fetchBlob(url, isVid);
                const t = blob.type || '';
                let name = a.filename;
                if (isVid) {
                    if (!isVideoName(name)) name += (t.includes('webm') ? '.webm' : '.mp4');
                } else if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(name)) {
                    name += t.includes('png') ? '.png' : (t.includes('webp') ? '.webp' : '.jpg');
                }
                saveBlob(blob, name);
                a.status = '✓';
                markDownloaded(a);
                const tag = isVid ? (url !== a.url && !hasWatermarkParams(url) ? '（去水印参数）' : '') : (url.includes('origin_aigc') ? '（原图变体）' : '');
                dlog('下载成功 ' + name + ' (' + (blob.size / 1024 / (isVid ? 1024 : 1)).toFixed(isVid ? 2 : 0) + (isVid ? 'MB' : 'KB') + ')' + tag);
                renderList();
                return true;
            } catch (e) {
                errs.push(e.message);
            }
        }
        a.status = '✗';
        dlog('下载失败 ' + a.filename + '：' + errs.join(' / '));
        renderList();
        return false;
    }

    async function downloadSelected() {
        const list = assets.filter(a => selected.has(a.id));
        if (!list.length) { notify('先勾选要下载的素材'); return; }
        const preferOrigin = sourceSel.value === 'origin';
        let ok = 0, fail = 0;
        for (const a of list) {
            const r = await downloadAsset(a, preferOrigin);
            r ? ok++ : fail++;
            updateCount();
        }
        notify(`批量完成：成功 ${ok}，失败 ${fail}`);
    }

    /* ==================== 面板 UI ==================== */
    function buildPanel() {
        toggle = document.createElement('div');
        toggle.title = '小云雀 V8.0.2：每日密码 + 图片/视频无水印下载';
        toggle.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483644;width:56px;height:46px;border-radius:23px;background:#ff7a1a;color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 3px 12px rgba(0,0,0,.3);font-size:13px;font-weight:bold;user-select:none;';
        toggle.textContent = '⬇V8';
        document.body.appendChild(toggle);

        panel = document.createElement('div');
        panel.style.cssText = 'position:fixed;right:18px;bottom:74px;z-index:2147483644;width:420px;max-height:78vh;background:#fff;border:1px solid #e6e6e6;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.25);display:none;font:13px/1.4 -apple-system,"Microsoft YaHei",sans-serif;color:#222;overflow:hidden;';

        const head = document.createElement('div');
        head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:10px 12px;background:#ff7a1a;color:#fff;font-weight:bold;';
        const htitle = document.createElement('span');
        htitle.textContent = '小云雀 V8.0.2 · 图视下载 + 每日密码';
        const close = document.createElement('span');
        close.textContent = '✕';
        close.style.cssText = 'cursor:pointer;';
        close.onclick = () => { panel.style.display = 'none'; };
        head.append(htitle, close);

        const tabs = document.createElement('div');
        tabs.id = '__v8_tabs';
        tabs.style.cssText = 'display:flex;gap:4px;padding:6px 10px 0;background:#fafafa;border-bottom:1px solid #eee;';
        [['all', '全部'], ['image', '图片'], ['video', '视频']].forEach(([k, label]) => {
            const b = mkBtn(label, () => { activeTab = k; renderList(); });
            b.setAttribute('data-tab', k);
            b.style.cssText = 'border:0;border-radius:6px 6px 0 0;padding:5px 12px;cursor:pointer;font-size:12px;background:transparent;color:#666;';
            tabs.appendChild(b);
        });

        const bar = document.createElement('div');
        bar.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;align-items:center;padding:8px 10px;border-bottom:1px solid #eee;';
        bar.append(
            mkBtn('扫描素材', scanAssets, true),
            mkBtn('全选', () => { visibleAssets().forEach(a => selected.add(a.id)); renderList(); }),
            mkBtn('反选', () => { visibleAssets().forEach(a => selected.has(a.id) ? selected.delete(a.id) : selected.add(a.id)); renderList(); }),
            mkBtn('清空', () => { selected.clear(); renderList(); })
        );
        const srcLabel = document.createElement('label');
        srcLabel.style.cssText = 'display:flex;align-items:center;gap:4px;font-size:12px;color:#555;margin-left:auto;';
        srcLabel.appendChild(document.createTextNode('源：'));
        sourceSel = document.createElement('select');
        sourceSel.innerHTML = '<option value="origin">无水印优先</option><option value="same">页面同款</option>';
        sourceSel.style.cssText = 'border:1px solid #ddd;border-radius:5px;padding:3px;font-size:12px;';
        srcLabel.appendChild(sourceSel);
        bar.appendChild(srcLabel);

        const bar2 = document.createElement('div');
        bar2.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;align-items:center;padding:6px 10px;border-bottom:1px solid #eee;';
        bar2.append(
            mkBtn('复制链接', copySelectedUrls),
            mkBtn('诊断', () => { if (diagBox) { diagBox.style.display = diagBox.style.display === 'block' ? 'none' : 'block'; renderDiag(); } }),
            mkBtn('清除下载记录', clearDownloadRecord),
            mkBtn('🔒今日锁定', lockNow)
        );

        const tip = document.createElement('div');
        tip.textContent = '视频自动去 lr/cd 水印参数并优先下载净源；若水印已烧录进 MP4 像素则无法去除（标「页面流」）。✓=已下载（跨刷新保留）。';
        tip.style.cssText = 'padding:6px 10px;font-size:11px;color:#888;background:#fafafa;border-bottom:1px solid #eee;';

        statEl = document.createElement('div');
        statEl.style.cssText = 'padding:5px 10px;font-size:11px;color:#22a06b;background:#f3fbf6;border-bottom:1px solid #eee;';

        listEl = document.createElement('div');
        listEl.style.cssText = 'max-height:40vh;overflow:auto;';

        diagBox = document.createElement('div');
        diagBox.style.cssText = 'display:none;max-height:120px;overflow:auto;padding:6px 10px;font:11px/1.5 monospace;color:#555;background:#fafafa;border-top:1px solid #eee;';

        const foot = document.createElement('div');
        foot.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-top:1px solid #eee;';
        countEl = document.createElement('span');
        countEl.style.cssText = 'font-size:12px;color:#666;';
        const dl = mkBtn('下载选中 (0)', downloadSelected, true);
        dl.id = '__v7_dlbtn';
        foot.append(countEl, dl);

        panel.append(head, tabs, bar, bar2, tip, statEl, listEl, diagBox, foot);
        document.body.appendChild(panel);

        toggle.onclick = () => {
            if (panel.style.display === 'block') { panel.style.display = 'none'; }
            else { panel.style.display = 'block'; if (!assets.length) scanAssets(); }
        };
        renderList();
    }

    function copySelectedUrls() {
        const list = assets.filter(a => selected.has(a.id));
        if (!list.length) { notify('先勾选要复制链接的素材'); return; }
        const preferOrigin = sourceSel.value === 'origin';
        const urls = list.map(a => (preferOrigin && a.type === 'video' && a.cleanUrl) ? a.cleanUrl : a.url);
        try { GM_setClipboard(urls.join('\n')); notify('已复制 ' + urls.length + ' 条链接' + (preferOrigin ? '（视频优先无水印版）' : '')); }
        catch (e) { notify('复制失败：' + e.message); }
    }

    function clearDownloadRecord() {
        if (!confirm('确定清除所有下载记录吗？清除后所有素材会重新显示为未下载。')) return;
        dlRecord = Object.create(null);
        saveRecord();
        assets.forEach(a => { if (a.status === '✓') a.status = ''; });
        renderList();
        setDiag('已清除下载记录（共 ' + dlCount() + ' 条）');
        dlog('清除下载记录');
    }

    /* ==================== 就地 hover 下载（图片 + 视频） ==================== */
    function getImgUrl(img) {
        return img.currentSrc || img.src || img.getAttribute('data-src') || img.getAttribute('data-original') || '';
    }
    function bgUrlOf(el) {
        try {
            const bg = getComputedStyle(el).backgroundImage || '';
            const m = bg.match(/url\(["']?(https?:[^"')]+)["']?\)/i);
            return m ? m[1] : '';
        } catch (e) { return ''; }
    }

    // 返回 {el, url, kind, w, h, type}
    function resolveHoverTarget(target) {
        let node = target;
        for (let i = 0; node && node !== document.body && i < 6; i++) {
            if (node.tagName === 'VIDEO' || node.tagName === 'SOURCE') {
                const vu = node.currentSrc || node.src || node.getAttribute('data-src') || '';
                if (looksLikeVideoUrl(vu)) {
                    const r = node.getBoundingClientRect();
                    return { el: node.tagName === 'SOURCE' ? (node.parentElement || node) : node, url: vu, kind: 'VIDEO', type: 'video', w: Math.round(r.width), h: Math.round(r.height) };
                }
            }
            let url = '', kind = '', type = 'image';
            if (node.tagName === 'IMG') { url = getImgUrl(node); kind = 'IMG'; }
            if (!url) { const b = bgUrlOf(node); if (b) { url = b; kind = '背景图'; } }
            if (url && isValidUrl(url)) {
                const r = node.getBoundingClientRect();
                const ow = node.offsetWidth || 0, oh = node.offsetHeight || 0;
                const w = Math.max(r.width, ow), h = Math.max(r.height, oh);
                if (w >= 60 && h >= 60) return { el: node, url, kind, type, w: Math.round(w), h: Math.round(h) };
            }
            node = node.parentElement;
        }
        return null;
    }

    function ensureVideoAsset(url, el) {
        const key = keyOf({ type: 'video', url });
        let a = assets.find(x => x.type === 'video' && ((x.url === url || x.cleanUrl === url) || (key && keyOf(x) === key)));
        if (!a) {
            addVideo(url, '', 'hover');
            a = assets.find(x => x.type === 'video' && ((x.url === url || x.cleanUrl === url) || (key && keyOf(x) === key)));
            renderList();
        }
        if (a && !a.el) a.el = el;
        return a;
    }

    function buildHoverUI() {
        hoverBtn = document.createElement('div');
        hoverBtn.textContent = '⬇';
        hoverBtn.title = '下载这份素材';
        hoverBtn.style.cssText = 'position:fixed;z-index:2147483643;width:38px;height:38px;border-radius:50%;background:rgba(255,122,26,.92);color:#fff;display:none;align-items:center;justify-content:center;font-size:19px;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.35);user-select:none;';
        document.body.appendChild(hoverBtn);

        hoverMenu = document.createElement('div');
        hoverMenu.style.cssText = 'position:fixed;z-index:2147483643;display:none;width:186px;background:#fff;border:1px solid #e6e6e6;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.22);padding:8px;font:13px/1.4 -apple-system,"Microsoft YaHei",sans-serif;color:#222;';
        hoverMenu.innerHTML =
            '<div style="font-size:12px;color:#888;padding:2px 4px 6px;">选择下载源</div>' +
            '<button data-k="origin" style="display:block;width:100%;text-align:left;border:0;background:#fff5ee;color:#d64f00;border-radius:7px;padding:7px 9px;margin-bottom:5px;cursor:pointer;font-size:13px;">无水印优先</button>' +
            '<button data-k="same" style="display:block;width:100%;text-align:left;border:0;background:#f5f5f5;color:#333;border-radius:7px;padding:7px 9px;cursor:pointer;font-size:13px;">页面同款（原样）</button>';
        document.body.appendChild(hoverMenu);

        hoverBtn.addEventListener('mouseenter', () => { btnHover = true; clearTimeout(hideTimer); });
        hoverBtn.addEventListener('mouseleave', () => { btnHover = false; scheduleHide(); });
        hoverBtn.addEventListener('click', e => {
            e.stopPropagation();
            if (!hoveredUrl) return;
            const r = hoverBtn.getBoundingClientRect();
            hoverMenu.style.left = Math.max(6, Math.min(window.innerWidth - 196, r.left - 20)) + 'px';
            hoverMenu.style.top = Math.min(window.innerHeight - 110, r.bottom + 6) + 'px';
            hoverMenu.style.display = 'block';
            menuPinned = true;
            clearTimeout(hideTimer);
        });
        hoverMenu.addEventListener('mouseenter', () => { menuHover = true; clearTimeout(hideTimer); });
        hoverMenu.addEventListener('mouseleave', () => { menuHover = false; });
        hoverMenu.addEventListener('click', e => {
            const b = e.target.closest('button[data-k]');
            if (!b) return;
            e.stopPropagation();
            const url = hoveredUrl;
            const prefer = b.getAttribute('data-k') === 'origin';
            const same = assets.find(a => a.url === url || a.cleanUrl === url);
            menuPinned = false;
            hoverMenu.style.display = 'none';
            doHoverDownload(url, prefer, same);
        });
        document.addEventListener('mousedown', e => {
            if (!menuPinned) return;
            if (hoverMenu.contains(e.target) || hoverBtn.contains(e.target)) return;
            hoverMenu.style.display = 'none';
            menuPinned = false;
            hideHover();
        }, true);

        document.addEventListener('mouseover', e => {
            if (menuPinned) return;
            const t = resolveHoverTarget(e.target);
            if (!t) return;
            hoveredUrl = t.url;
            hoverBtn._url = t.url;
            hoverBtn._type = t.type;
            hoverBtn._el = t.el;
            clearTimeout(hideTimer);
            const r = t.el.getBoundingClientRect();
            hoverBtn.style.left = Math.max(4, r.right - 44) + 'px';
            hoverBtn.style.top = Math.max(4, r.top + 6) + 'px';
            const probe = t.type === 'video' ? { type: 'video', url: t.url } : { type: 'image', url: t.url };
            const done = isDownloaded(probe);
            hoverBtn.textContent = t.type === 'video' ? (done ? '✓' : '🎬') : (done ? '✓' : '⬇');
            setDiag('抓到' + t.kind + ' ' + t.w + 'x' + t.h + ' · ' + urlCore(t.url) +
                (t.type === 'video' ? ' · ' + videoTag(t.url) : '') + ' · ' + (done ? '✓已下载过' : '点按钮选源下载'));
            hoverBtn.style.display = 'flex';
        });
        document.addEventListener('mouseout', e => {
            if (resolveHoverTarget(e.target)) scheduleHide();
        });
        window.addEventListener('scroll', () => { if (hoveredUrl && hoverBtn.style.display !== 'none') hoverBtn.style.display = 'none'; }, { passive: true });
    }

    async function doHoverDownload(url, preferOrigin, same) {
        const isVideo = (hoverBtn && hoverBtn._type === 'video') || (same && same.type === 'video') || looksLikeVideoUrl(url);
        let a = same;
        if (!a) {
            if (isVideo) a = ensureVideoAsset(url, hoverBtn._el);
            else a = { id: nextId++, type: 'image', url, filename: `xyq_${urlCore(url)}.png`, status: '', el: hoverBtn._el };
        }
        if (!a) return;
        hoverBtn.textContent = '⏳';
        hoverBtn.style.background = '#888';
        const ok = await downloadAsset(a, preferOrigin);
        hoverBtn.textContent = ok ? '✓' : '!';
        hoverBtn.style.background = ok ? '#22a06b' : '#d32f2f';
        if (ok) notify('已下载' + (isVideo ? '视频' : '图片') + (preferOrigin ? '（无水印优先）' : ''));
        setTimeout(resetHoverBtn, 1600);
    }

    function resetHoverBtn() {
        hoverBtn.textContent = hoverBtn._type === 'video' ? '🎬' : '⬇';
        hoverBtn.style.background = 'rgba(255,122,26,.92)';
    }
    function scheduleHide() {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => { if (btnHover || menuHover || menuPinned) return; hideHover(); }, 260);
    }
    function hideHover() {
        hoverBtn.style.display = 'none';
        hoverMenu.style.display = 'none';
        hoveredUrl = null;
    }

    /* ==================== 每日密码锁（密码源由管理者每日更新，脚本每天自动重置） ==================== */
    // ★★★ 密码源：已接入你的 GitHub 公开仓库 Contents API（避开 raw.githubusercontent.com 连接重置）★★★
    // 仓库文件 xyq-pass.txt 内容格式：YYYY-MM-DD:密码    例如：2026-12-29:4c9e976d
    // 每天只保留当天一行，旧行删掉，防止翻旧账复用；仓库 .github/workflows/daily-pass.yml 每天 00:00(北京时间) 自动更新。
    const PASSWORD_URL = 'https://api.github.com/repos/Hzhiaihude/xyq-pass/contents/xyq-pass.txt';
    const UNLOCK_DAY_KEY = 'xyq_v8_unlock_day';
    const UNLOCK_SESSION = 'xyq_v8_unlocked_tab';
    let unlocked = false, lockUI = null;

    function todayStr() {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function getUnlockDay() { try { return GM_getValue(UNLOCK_DAY_KEY, '') || ''; } catch (e) { return ''; } }
    function setUnlockDay(v) { try { GM_setValue(UNLOCK_DAY_KEY, v); } catch (e) {} }
    function isSessionUnlocked() { try { return sessionStorage.getItem(UNLOCK_SESSION) === todayStr(); } catch (e) { return false; } }
    function setSessionUnlocked(v) { try { v ? sessionStorage.setItem(UNLOCK_SESSION, todayStr()) : sessionStorage.removeItem(UNLOCK_SESSION); } catch (e) {} }
    function closeLockUI() { if (lockUI && lockUI.parentNode) lockUI.remove(); lockUI = null; }

    // 实时拉取密码源（强制禁缓存），解析 "YYYY-MM-DD:密码" 或 JSON {"date":"...","pass":"..."}
    function fetchTodayCredential() {
        return new Promise((resolve, reject) => {
            if (!PASSWORD_URL || /TARGET/.test(PASSWORD_URL)) {
                reject(new Error('尚未配置密码源：请把脚本中 PASSWORD_URL 改成你的真实地址'));
                return;
            }
            const sep = PASSWORD_URL.indexOf('?') < 0 ? '?' : '&';
            GM_xmlhttpRequest({
                method: 'GET',
                url: PASSWORD_URL + sep + '_t=' + Date.now(),
                headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache', 'Accept': 'text/plain, application/json' },
                timeout: 15000,
                onload: r => {
                    if (r.status < 200 || r.status >= 300) { reject(new Error('密码源 HTTP ' + r.status)); return; }
                    let txt = (r.responseText || '').trim();
                    // GitHub Contents API 返回 JSON {content: base64, encoding: 'base64'}，先解码成纯文本
                    try {
                        const gj = JSON.parse(txt);
                        if (gj && typeof gj.content === 'string') {
                            if (gj.encoding === 'base64') {
                                const bin = atob(gj.content.replace(/\s+/g, ''));
                                const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
                                txt = new TextDecoder('utf-8').decode(bytes);
                            } else {
                                txt = gj.content;
                            }
                        }
                    } catch (e) {}
                    txt = txt.trim();
                    let date = '', pass = '';
                    const m = txt.match(/(\d{4}-\d{2}-\d{2})\s*[:=]\s*([^\s\r\n"']+)/);
                    if (m) { date = m[1]; pass = m[2]; }
                    else {
                        try {
                            const j = JSON.parse(txt);
                            date = String(j.date || j.day || '');
                            pass = String(j.pass || j.password || j.code || '');
                        } catch (e) {}
                    }
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !pass) {
                        reject(new Error('密码源格式不对，应为 YYYY-MM-DD:密码'));
                        return;
                    }
                    resolve({ date, pass });
                },
                onerror: () => reject(new Error('无法连接密码源，请检查网络')),
                ontimeout: () => reject(new Error('获取密码源超时'))
            });
        });
    }

    function showLockUI(errMsg) {
        closeLockUI();
        const wrap = document.createElement('div');
        wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;font:14px/1.5 -apple-system,"Microsoft YaHei",sans-serif;';
        const card = document.createElement('div');
        card.style.cssText = 'width:340px;max-width:90vw;background:#fff;border-radius:12px;padding:20px;box-shadow:0 12px 40px rgba(0,0,0,.35);color:#222;';
        card.innerHTML =
            '<div style="font-size:16px;font-weight:bold;margin-bottom:8px;">🔒 小云雀 V8.0.2 · 今日密码</div>' +
            '<div style="color:#666;font-size:12px;margin-bottom:6px;">今天是 <b>' + todayStr() + '</b>。密码每天更新，请向管理者索取今日密码。</div>' +
            '<div style="color:#999;font-size:11px;margin-bottom:14px;">解锁时会实时校验在线密码源，当天有效，次日自动失效。</div>' +
            '<input id="__v8_pwd" type="password" autocomplete="off" placeholder="输入今日密码" style="width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #ddd;border-radius:7px;font-size:14px;margin-bottom:10px;">' +
            '<div id="__v8_err" style="color:#d32f2f;font-size:12px;min-height:18px;margin-bottom:8px;">' + (errMsg || '') + '</div>' +
            '<div style="display:flex;gap:8px;justify-content:flex-end;">' +
            '<button id="__v8_ok" style="border:0;background:#ff7a1a;color:#fff;border-radius:7px;padding:8px 18px;cursor:pointer;font-weight:bold;">校验并解锁</button>' +
            '</div>';
        wrap.appendChild(card);
        document.body.appendChild(wrap);
        lockUI = wrap;

        const i1 = card.querySelector('#__v8_pwd');
        const err = card.querySelector('#__v8_err');
        const okBtn = card.querySelector('#__v8_ok');
        const submit = async () => {
            const p = i1.value.trim();
            if (!p) { err.textContent = '请输入今日密码'; return; }
            okBtn.disabled = true; okBtn.textContent = '校验中…';
            try {
                const cred = await fetchTodayCredential();
                if (cred.date !== todayStr()) {
                    err.textContent = '密码源未更新（仍是 ' + cred.date + '），请让管理者更新今日密码';
                    return;
                }
                if (p !== cred.pass) { err.textContent = '今日密码错误'; i1.value = ''; i1.focus(); return; }
                closeLockUI();
                setUnlockDay(todayStr());
                setSessionUnlocked(true);
                unlockNow();
                notify('今日密码校验通过，图片/视频下载已启用，当天免输，次日自动重置');
            } catch (e) {
                err.textContent = e.message;
            } finally {
                okBtn.disabled = false; okBtn.textContent = '校验并解锁';
            }
        };
        okBtn.onclick = submit;
        i1.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
        wrap.addEventListener('mousedown', e => { e.stopPropagation(); }, true);
        setTimeout(() => i1.focus(), 30);
    }

    function lockNow() {
        unlocked = false;
        setUnlockDay('');
        setSessionUnlocked(false);
        location.reload();   // 彻底移除所有按钮与事件监听
    }

    /* ==================== 启动 ==================== */
    function buildDiagBar() {
        diagEl = document.createElement('div');
        diagEl.id = '__xyq_v8_diag';
        diagEl.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;background:#0b0b0b;color:#00ff88;padding:6px 12px;font:bold 12px/1.4 monospace;border:1px solid #00ff88;border-radius:0 0 6px 0;max-width:90vw;pointer-events:none;';
        document.body.appendChild(diagEl);
        setDiag('V8.0.2 · ' + todayStr() + ' 已解锁 · 图 ' + assets.filter(a => a.type === 'image').length + ' / 视 ' + assets.filter(a => a.type === 'video').length + ' · ✓已下载 ' + dlCount() + ' · 次日自动重置');
    }

    function unlockNow() {
        if (unlocked) return;
        unlocked = true;
        dlog('脚本启动 ' + location.href + ' · 今日 ' + todayStr());
        buildPanel();
        buildHoverUI();
        buildDiagBar();
        console.log('%c[小云雀 V8.0.2] 已解锁：每日密码 + 图片/视频无水印下载 + 下载记录持久化', 'color:#ff7a1a;font-weight:bold;');
    }

    function boot() {
        if (!document.body) { setTimeout(boot, 60); return; }
        // 严格域名 gate：只在小云雀域名注入，避免与即梦脚本互相串台、避免在B站等无关页面产生网络压力
        if (!isXyqHost()) { console.log('[XYQ-V8.2] skip non-target host', location.hostname); return; }
        if (getUnlockDay() === todayStr() && isSessionUnlocked()) { unlockNow(); return; }  // 当天已解锁
        if (getUnlockDay() === todayStr()) { setSessionUnlocked(true); unlockNow(); return; } // 当天已校验过
        showLockUI();   // 新的一天 / 首次运行：要求输入今日密码
    }

    // document-start 阶段：仅在小云雀域名装 Hook（只入内存、不创建任何 UI/网络请求），避免错过早期视频接口响应
    if (isXyqHost()) {
        loadRecord();
        installHooks();
        boot();
    } else {
        console.log('[XYQ-V8.2] skip non-target host', location.hostname);
    }
})();
