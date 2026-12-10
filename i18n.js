/**
 * TERRITORY WALK - i18n.js
 * 端末／ブラウザの言語に合わせて表示を切り替える（日本語 or 英語）。
 *
 * 方針:
 *   - 日本語（ja / ja-*）の端末では今までどおり日本語のまま（回帰ゼロ）。
 *     navigator.language が取れない環境（Nodeテスト等）も日本語に倒す。
 *   - それ以外の言語コードは英語表示（ja以外は en）。
 *   - index.html の日本語はそのまま残し、表示時に英語へ差し替える。
 *     辞書（i18n-en.js）に無い文言は日本語のまま出す（勝手に消さない）。
 *   - 動的に innerHTML / textContent で入る文言も漏れないよう MutationObserver で追従する。
 *   - alert / confirm / prompt / 共有シート / クリップボードも英語化する。
 *
 * 英語の確認方法: ブラウザで `?lang=en` を付けて開く（例 index.html?lang=en）。
 * テスト: tests/i18n.test.js / tests/i18n-dom.test.js
 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.TW_I18N = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
    'use strict';

    const DATA = (function () {
        if (root && root.TW_I18N_EN) return root.TW_I18N_EN;
        if (typeof module === 'object' && module.exports && typeof require === 'function') {
            try { return require('./i18n-en.js'); } catch (e) { /* 辞書なしでも動く */ }
        }
        return { messages: {}, patterns: [], html: {}, allowJapanese: [] };
    })();

    const MESSAGES = DATA.messages || {};
    const PATTERNS = DATA.patterns || [];
    const HTML_MESSAGES = DATA.html || {};
    const JAPANESE_RE = /[\u3005\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]/;
    // 日本語のまま出してよい固有名詞（辞書の値に含まれていてもよい）
    const PROPER_NOUN_RE = new RegExp((DATA.allowJapanese || []).join('|') || '\\u0000');

    /* ------------------------------------------------------------------ *
     * 言語判定
     * ------------------------------------------------------------------ */

    /** 言語タグを 'ja' / 'en' に丸める（ja以外はすべて en） */
    function normalizeLocale(tag) {
        const value = String(tag || '').trim().toLowerCase();
        if (!value) return null;
        return value === 'ja' || value.indexOf('ja-') === 0 ? 'ja' : 'en';
    }

    /** 表示言語を決める（明示指定 > ?lang= > 端末/ブラウザ設定 > ja） */
    function detectLocale(explicit) {
        const forcedByArgument = normalizeLocale(explicit);
        if (forcedByArgument) return forcedByArgument;

        if (root) {
            const forced = normalizeLocale(root.__TW_FORCE_LOCALE);
            if (forced) return forced;

            const search = root.location && root.location.search;
            if (search) {
                const match = /[?&]lang=([^&]+)/.exec(String(search));
                if (match) {
                    let value = match[1];
                    try { value = decodeURIComponent(value); } catch (e) { /* 生のまま */ }
                    const fromUrl = normalizeLocale(value);
                    if (fromUrl) return fromUrl;
                }
            }

            const nav = root.navigator;
            const tags = nav
                ? (Array.isArray(nav.languages) && nav.languages.length ? nav.languages : [nav.language || nav.userLanguage])
                : [];
            for (const tag of tags) {
                const locale = normalizeLocale(tag);
                if (locale) return locale;
            }
        }
        return 'ja'; // 判定できない環境は従来どおり日本語
    }

    /* ------------------------------------------------------------------ *
     * 辞書引き
     * ------------------------------------------------------------------ */

    /** 照合用に空白を正規化する（HTMLの改行・全角スペース対策） */
    function normalizeKey(text) {
        return String(text == null ? '' : text)
            .replace(/\u3000/g, ' ')
            .replace(/[\s\u00a0]+/g, ' ')
            .trim();
    }

    /** 英語の文言を引く。無ければ null（日本語をそのまま出す） */
    function lookup(text) {
        const key = normalizeKey(text);
        if (!key) return null;
        if (Object.prototype.hasOwnProperty.call(MESSAGES, key)) return MESSAGES[key];
        for (let i = 0; i < PATTERNS.length; i += 1) {
            const [re, replacement] = PATTERNS[i];
            if (re.test(key)) return key.replace(re, replacement);
        }
        return null;
    }

    let locale = detectLocale();

    /** 英語表示か */
    function isEnglish() { return locale === 'en'; }

    /**
     * 文字列を表示用に翻訳する。日本語表示・辞書に無い場合は原文を返す。
     * 前後の空白は保ったまま（textContent へ入れても崩れない）。
     */
    function t(text) {
        if (locale !== 'en' || text == null) return text;
        const raw = String(text);
        const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
        const translated = lookup(match[2]);
        if (translated != null) return match[1] + translated + match[3];

        // 複数行のダイアログ（confirm 等）は行ごとに訳す
        if (raw.indexOf('\n') >= 0) {
            let changed = false;
            const lines = raw.split('\n').map((line) => {
                const value = lookup(line);
                if (value == null) return line;
                changed = true;
                return value;
            });
            if (changed) return lines.join('\n');
        }
        return raw;
    }

    /** 訳があるか（テスト・診断用） */
    function has(text) { return lookup(text) != null; }

    /** 辞書に無い日本語（診断用・最大200件） */
    const misses = new Set();
    function recordMiss(text) {
        const key = normalizeKey(text);
        if (!key || misses.has(key) || misses.size >= 200) return;
        misses.add(key);
    }

    /** 要素の属性（placeholder / title / aria-label / alt）を翻訳する */
    const TRANSLATED_ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt'];

    function translateElementAttributes(el) {
        if (!el || !el.getAttribute) return;
        for (const name of TRANSLATED_ATTRIBUTES) {
            const value = el.getAttribute(name);
            if (!value || !JAPANESE_RE.test(value)) continue;
            const translated = lookup(value);
            if (translated == null) { recordMiss(value); continue; }
            el.setAttribute(name, translated);
        }
    }

    /** 要素1つ分のテキストノード（直下のみ）を翻訳する */
    function translateTextNode(node) {
        if (!node || node.nodeType !== 3) return;
        const value = node.nodeValue;
        if (!value || !JAPANESE_RE.test(value)) return;
        const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(value);
        const translated = lookup(match[2]);
        if (translated == null) { recordMiss(match[2]); return; }
        node.nodeValue = match[1] + translated + match[3];
    }

    const SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, CODE: 1, PRE: 1, CANVAS: 1 };

    /** この要素配下を翻訳してよいか（ユーザー入力・固有名詞は触らない） */
    function isSkipped(el) {
        let node = el;
        while (node && node.nodeType === 1) {
            if (SKIP_TAGS[String(node.tagName || '').toUpperCase()]) return true;
            if (node.getAttribute) {
                if (node.getAttribute('translate') === 'no') return true;
                if (node.getAttribute('data-tw-raw') != null) return true;
            }
            const className = typeof node.className === 'string' ? node.className : '';
            if (className && className.split(/\s+/).indexOf('no-i18n') >= 0) return true;
            node = node.parentNode;
        }
        return false;
    }

    /** 文全体をHTMLごと差し替える（タグをまたぐ文用・任意） */
    function applyHtmlMessage(el) {
        const key = el.getAttribute && el.getAttribute('data-i18n-html');
        if (!key) return;
        const replacement = HTML_MESSAGES[key];
        if (replacement == null) return;
        if (el.__twHtmlApplied === replacement) return;
        el.__twHtmlApplied = replacement;
        el.innerHTML = replacement;
    }

    /** root 配下のテキストと属性を翻訳する */
    function applyToDom(node) {
        if (locale !== 'en' || !node) return;
        if (node.nodeType === 3) {
            if (!isSkipped(node.parentNode)) translateTextNode(node);
            return;
        }
        if (node.nodeType === 1) {
            if (isSkipped(node)) return;
            if (node.getAttribute && node.getAttribute('data-i18n-html')) applyHtmlMessage(node);
            translateElementAttributes(node);
        }
        let child = node.firstChild;
        while (child) {
            const next = child.nextSibling;
            applyToDom(child);
            child = next;
        }
    }

    /* ------------------------------------------------------------------ *
     * 動的に入る文言の追従
     * ------------------------------------------------------------------ */

    let observer = null;
    let applyingMutations = false;

    function handleMutations(mutations) {
        if (locale !== 'en') return;
        if (applyingMutations) return;
        applyingMutations = true;
        try {
            for (const mutation of mutations) {
                if (mutation.type === 'characterData') {
                    if (mutation.target && !isSkipped(mutation.target.parentNode)) {
                        translateTextNode(mutation.target);
                    }
                } else if (mutation.type === 'attributes') {
                    if (mutation.target) translateElementAttributes(mutation.target);
                } else if (mutation.type === 'childList') {
                    mutation.addedNodes.forEach((added) => {
                        if (!isSkipped(added)) applyToDom(added);
                    });
                }
            }
        } finally {
            applyingMutations = false;
        }
    }

    function startObserver() {
        if (observer || !root || !root.MutationObserver || !root.document || !root.document.documentElement) return;
        observer = new root.MutationObserver(handleMutations);
        observer.observe(root.document.documentElement, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: TRANSLATED_ATTRIBUTES
        });
    }

    /* ------------------------------------------------------------------ *
     * ネイティブな文言（DOMを経由しないもの）
     * ------------------------------------------------------------------ */

    function wrapDialogFunction(name) {
        if (!root || typeof root[name] !== 'function' || root[name].__twWrapped) return;
        const original = root[name];
        const wrapped = function (message, ...rest) {
            return original.call(root, t(message), ...rest);
        };
        wrapped.__twWrapped = true;
        root[name] = wrapped;
    }

    function wrapShare() {
        if (!root || !root.navigator || !root.navigator.share || root.navigator.share.__twWrapped) return;
        const original = root.navigator.share.bind(root.navigator);
        const wrapped = function (data) {
            if (data && locale === 'en') {
                const next = Object.assign({}, data);
                if (typeof data.text === 'string') next.text = t(data.text);
                if (typeof data.title === 'string') next.title = t(data.title);
                return original(next);
            }
            return original(data);
        };
        wrapped.__twWrapped = true;
        try { root.navigator.share = wrapped; } catch (e) { /* 差し替え不可の環境 */ }
    }

    function wrapClipboard() {
        const clipboard = root && root.navigator && root.navigator.clipboard;
        if (!clipboard || typeof clipboard.writeText !== 'function' || clipboard.writeText.__twWrapped) return;
        const original = clipboard.writeText.bind(clipboard);
        const wrapped = function (text) {
            if (typeof text === 'string') return original(t(text));
            return original(text);
        };
        wrapped.__twWrapped = true;
        try { clipboard.writeText = wrapped; } catch (e) { /* 差し替え不可の環境 */ }
    }

    function install() {
        locale = detectLocale();
        if (locale !== 'en' || !root || !root.document) return false;
        const doc = root.document;
        if (doc.documentElement && doc.documentElement.setAttribute) {
            doc.documentElement.setAttribute('lang', 'en');
        }
        applyToDom(doc.documentElement);
        startObserver();
        wrapDialogFunction('alert');
        wrapDialogFunction('confirm');
        wrapDialogFunction('prompt');
        wrapShare();
        wrapClipboard();
        return true;
    }

    /** 実行中の言語を切り替える（?lang= / テスト用） */
    function setLocale(next) {
        const normalized = normalizeLocale(next) || 'ja';
        locale = normalized;
        if (root && root.document && root.document.documentElement) {
            root.document.documentElement.setAttribute('lang', normalized);
        }
        return locale;
    }

    if (root && root.document) {
        if (root.document.readyState === 'loading') {
            root.document.addEventListener('DOMContentLoaded', install, { once: true });
        } else {
            install();
        }
    }

    // 他のモジュール（シェア文面・ローカル通知）から使う共通関数
    if (root) {
        root.twTranslate = t;
        root.twHasTranslation = has;
    }

    return {
        get locale() { return locale; },
        detectLocale,
        normalizeLocale,
        isEnglish,
        setLocale,
        t,
        has,
        lookup,
        normalizeKey,
        translateTextNode,
        translateElementAttributes,
        applyToDom,
        install,
        misses,
        PROPER_NOUN_RE,
        JAPANESE_RE,
        messages: MESSAGES,
        patterns: PATTERNS,
        htmlMessages: HTML_MESSAGES
    };
});
