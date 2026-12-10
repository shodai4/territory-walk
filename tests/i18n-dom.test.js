/**
 * TERRITORY WALK - Node tests
 * 英語表示のDOM適用（最小DOMスタブ）:
 *   1) テキストノードを英語へ差し替える（前後の空白は保つ）
 *   2) placeholder / title / aria-label も英語にする
 *   3) translate="no" / data-tw-raw / script の中は触らない（ユーザー入力・コード）
 *   4) 英語表示でないときは1文字も変えない
 *   5) 動的に書き換わったテキスト（カウントダウン等）も差分で英語にできる
 *
 * 実行: npm test （node --test tests/*.test.js）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const I18N_PATH = path.join(ROOT, 'i18n.js');
const EN_PATH = path.join(ROOT, 'i18n-en.js');

/** navigator を差し替えて i18n を読み直す */
function loadI18n(language) {
    const navDescriptor = Object.getOwnPropertyDescriptor(global, 'navigator');
    Object.defineProperty(global, 'navigator', {
        value: { language, languages: [language] },
        configurable: true,
        writable: true
    });
    delete require.cache[I18N_PATH];
    delete require.cache[EN_PATH];
    try {
        return require(I18N_PATH);
    } finally {
        if (navDescriptor) Object.defineProperty(global, 'navigator', navDescriptor);
        else delete global.navigator;
    }
}

/* ------------------------------------------------------------------ *
 * 最小DOM（firstChild / nextSibling の連結リスト）
 * ------------------------------------------------------------------ */

function text(value) {
    return { nodeType: 3, nodeValue: String(value), parentNode: null, nextSibling: null, firstChild: null };
}

function element(tagName, attributes = {}, className = '') {
    const el = {
        nodeType: 1,
        tagName: tagName.toUpperCase(),
        attributes: { ...attributes },
        className,
        parentNode: null,
        firstChild: null,
        nextSibling: null,
        innerHTML: '',
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(el.attributes, name) ? el.attributes[name] : null;
        },
        setAttribute(name, value) {
            el.attributes[name] = String(value);
        },
        appendChild(child) {
            child.parentNode = el;
            if (!el.firstChild) {
                el.firstChild = child;
            } else {
                let last = el.firstChild;
                while (last.nextSibling) last = last.nextSibling;
                last.nextSibling = child;
            }
            return child;
        }
    };
    return el;
}

function build(children) {
    const root = element('div');
    children.forEach((child) => root.appendChild(child));
    return root;
}

const collectText = (node, out = []) => {
    if (node.nodeType === 3) { out.push(node.nodeValue); return out; }
    let child = node.firstChild;
    while (child) { collectText(child, out); child = child.nextSibling; }
    return out;
};

/* ------------------------------------------------------------------ *
 * 1〜4: 初期表示
 * ------------------------------------------------------------------ */

test('DOM: テキストと属性を英語にする（日本語端末では何もしない）', () => {
    const buildTree = () => {
        const label = text(' 保存 ');
        const button = element('button', { title: '地図を拡大', 'aria-label': '地図を拡大' });
        button.appendChild(label);
        const input = element('input', { placeholder: '地名・駅名で検索...' });
        const root = build([button, input]);
        return { root, label, button, input };
    };

    // 日本語端末: 完全に無変更
    const ja = loadI18n('ja-JP');
    const jaTree = buildTree();
    ja.applyToDom(jaTree.root);
    assert.equal(jaTree.label.nodeValue, ' 保存 ', '日本語はそのまま');
    assert.equal(jaTree.button.getAttribute('title'), '地図を拡大');

    // 英語端末: 英語へ差し替え
    const en = loadI18n('en-US');
    const tree = buildTree();
    en.applyToDom(tree.root);
    assert.equal(tree.label.nodeValue, ' Save ', '前後の空白は保つ');
    assert.equal(tree.button.getAttribute('title'), 'Zoom in');
    assert.equal(tree.button.getAttribute('aria-label'), 'Zoom in');
    assert.equal(tree.input.getAttribute('placeholder'), 'Search places or stations...');
});

test('DOM: ユーザー入力・コード・明示指定は翻訳しない', () => {
    const en = loadI18n('en-US');

    const rawName = text('黒');
    const rawWrap = element('span', { 'data-tw-raw': '' });
    rawWrap.appendChild(rawName);

    const noTranslate = text('閉じる');
    const noTranslateWrap = element('div', { translate: 'no' });
    noTranslateWrap.appendChild(noTranslate);

    const script = element('script');
    script.appendChild(text('マーキング'));

    const normal = text('閉じる');
    const normalWrap = element('button');
    normalWrap.appendChild(normal);

    const root = build([rawWrap, noTranslateWrap, script, normalWrap]);
    en.applyToDom(root);

    assert.equal(rawName.nodeValue, '黒', 'ニックネーム等はそのまま');
    assert.equal(noTranslate.nodeValue, '閉じる', 'translate="no" はそのまま');
    assert.equal(script.firstChild.nodeValue, 'マーキング', 'script の中は触らない');
    assert.equal(normal.nodeValue, 'Close', '通常の要素は英語');
});

test('DOM: 英語の文字列・未知の日本語はそのまま（勝手に消さない）', () => {
    const en = loadI18n('en-US');
    const english = text('TERRITORY WALK');
    const unknown = text('この端末だけの独自文言');
    const root = build([element('span').appendChild(english), element('span').appendChild(unknown)]);
    en.applyToDom(root);
    assert.equal(english.nodeValue, 'TERRITORY WALK');
    assert.equal(unknown.nodeValue, 'この端末だけの独自文言');
});

/* ------------------------------------------------------------------ *
 * 5: 動的な書き換え
 * ------------------------------------------------------------------ */

test('DOM: 動的に入った文言（カウントダウン・同期・戦績）も英語にできる', () => {
    const en = loadI18n('en-US');
    const countdown = text('リセットまで: 12時間34分56秒');
    const queued = text('7マス同期待ち');
    const record = text('3勝 1敗 2分');
    const root = build([countdown, queued, record].map((node) => element('span').appendChild(node)));

    en.applyToDom(root);
    assert.deepEqual(collectText(root), [
        'Resets in: 12h 34m 56s',
        '7 tiles queued',
        '3W 1L 2D'
    ]);

    // 同じノードが日本語で上書きされたら、その差分だけ訳す（MutationObserver と同じ経路）
    countdown.nodeValue = 'リセット中...';
    en.translateTextNode(countdown);
    assert.equal(countdown.nodeValue, 'Resetting...');
});

test('DOM: HTML片（innerHTML）で入った要素もまとめて英語になる', () => {
    const en = loadI18n('en-US');
    const row = element('div');
    const black = element('span');
    black.appendChild(text('黒 勝利'));
    const draw = element('span');
    draw.appendChild(text('引き分け'));
    row.appendChild(black);
    row.appendChild(draw);

    en.applyToDom(row);
    assert.deepEqual(collectText(row), ['Black wins', 'Draw']);
});
