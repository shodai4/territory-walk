/**
 * TERRITORY WALK - Node tests
 * 英語表示（i18n）:
 *   1) 日本語（ja / ja-*）は従来どおり日本語、それ以外は英語（ブラウザ・端末の言語で自動）
 *   2) 辞書（i18n-en.js）の英語に日本語が残っていない・長すぎない（レイアウト崩れ防止）
 *   3) index.html の画面に出る日本語（テキスト・placeholder・title・aria-label）は
 *      すべて英語へ訳せる（訳漏れ＝英語端末で日本語が出る、をテストで止める）
 *   4) 数字を含む動的な文言（カウントダウン・マス数・戦績など）も英語になる
 *   5) 画面に出るJSの文言も辞書にある（consoleログ・ハッシュタグ等の除外リスト以外）
 *
 * 実行: npm test （node --test tests/*.test.js）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const I18N_PATH = path.join(ROOT, 'i18n.js');
const EN_PATH = path.join(ROOT, 'i18n-en.js');

const JAPANESE_RE = /[\u3005\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]/;
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** navigator / location を差し替えて i18n を読み直す（require キャッシュを捨てる） */
function loadI18n({ navigator, location } = {}) {
    const navDescriptor = Object.getOwnPropertyDescriptor(global, 'navigator');
    const locDescriptor = Object.getOwnPropertyDescriptor(global, 'location');
    const define = (name, descriptor, value) => {
        if (value === undefined) return;
        Object.defineProperty(global, name, { value, configurable: true, writable: true });
    };
    define('navigator', navDescriptor, navigator);
    define('location', locDescriptor, location);
    delete require.cache[I18N_PATH];
    delete require.cache[EN_PATH];
    try {
        return require(I18N_PATH);
    } finally {
        if (navDescriptor) Object.defineProperty(global, 'navigator', navDescriptor);
        else delete global.navigator;
        if (locDescriptor) Object.defineProperty(global, 'location', locDescriptor);
        else delete global.location;
    }
}

const i18n = require(I18N_PATH);
const EN = require(EN_PATH);
const HTML = read('index.html');

/* ------------------------------------------------------------------ *
 * 1. 言語判定
 * ------------------------------------------------------------------ */

test('言語判定: ja / ja-* だけ日本語、それ以外は英語', () => {
    ['ja', 'ja-JP', 'ja-jp', 'JA', 'ja-JP-u-ca-japanese'].forEach((tag) => {
        assert.equal(i18n.normalizeLocale(tag), 'ja', tag);
    });
    ['en', 'en-US', 'en-GB', 'fr-FR', 'de', 'zh-CN', 'ko-KR', 'es-419', 'pt-BR'].forEach((tag) => {
        assert.equal(i18n.normalizeLocale(tag), 'en', `${tag} は英語`);
    });
    assert.equal(i18n.normalizeLocale(''), null);
    assert.equal(i18n.normalizeLocale(undefined), null);
});

test('言語判定: 端末の言語（navigator.languages）で自動的に決まる', () => {
    const noLanguage = loadI18n({ navigator: {} });
    assert.equal(noLanguage.locale, 'ja', '言語が取れない環境は日本語（従来どおり）');

    const api = loadI18n({ navigator: { language: 'ja-JP', languages: ['ja-JP', 'en-US'] } });
    assert.equal(api.locale, 'ja');
    assert.equal(api.isEnglish(), false);

    const en = loadI18n({ navigator: { language: 'en-US', languages: ['en-US', 'ja-JP'] } });
    assert.equal(en.locale, 'en');
    assert.equal(en.isEnglish(), true);

    const fr = loadI18n({ navigator: { language: 'fr-FR', languages: ['fr-FR'] } });
    assert.equal(fr.locale, 'en', 'ja以外は英語表示');
});

test('言語判定: ?lang= で上書きできる（スクリーンショット・動作確認用）', () => {
    assert.equal(loadI18n({ navigator: { language: 'ja-JP' }, location: { search: '?lang=en' } }).locale, 'en');
    assert.equal(loadI18n({ navigator: { language: 'en-US' }, location: { search: '?lang=ja' } }).locale, 'ja');
    assert.equal(loadI18n({ navigator: { language: 'ja-JP' }, location: { search: '?lang=en-US' } }).locale, 'en');
    assert.equal(loadI18n({ navigator: { language: 'ja-JP' }, location: { search: '?lang=fr' } }).locale, 'en');
});

test('日本語表示: 辞書があっても日本語端末では1文字も変わらない', () => {
    const ja = loadI18n({ navigator: { language: 'ja' } });
    [
        '保存',
        'マーキング一時停止中（タップで再開）',
        'リセットまで: 3時間4分5秒',
        '1,234マス',
        '訳のない独自の文言'
    ].forEach((text) => assert.equal(ja.t(text), text));
});

/* ------------------------------------------------------------------ *
 * 2. 辞書の品質
 * ------------------------------------------------------------------ */

test('辞書: 英語に日本語が残っていない（固有名詞・ハッシュタグのみ許可）', () => {
    const allowed = new RegExp(`(${EN.allowJapanese.join('|')})`, 'g');
    const offenders = [];
    Object.entries(EN.messages).forEach(([key, value]) => {
        const withoutProperNouns = String(value).replace(allowed, '');
        if (JAPANESE_RE.test(withoutProperNouns)) offenders.push(`${key} => ${value}`);
    });
    assert.deepEqual(offenders, [], `英語に日本語が残っています: ${offenders.join(' / ')}`);
});

test('辞書: 短いラベル（8文字以下の日本語）は22文字以内の英語に収める', () => {
    const offenders = [];
    Object.entries(EN.messages).forEach(([key, value]) => {
        if (/[。、！？\n]/.test(key)) return; // 説明文・文は対象外
        if (key.length <= 8 && String(value).length > 22) offenders.push(`${key} => ${value}`);
    });
    assert.deepEqual(offenders, [], `ボタン・ラベルが長すぎます: ${offenders.join(' / ')}`);
});

test('辞書: 同じ日本語キーを二重登録していない（後勝ちで訳が消えるのを防ぐ）', () => {
    const source = read('i18n-en.js');
    const keys = [...source.matchAll(/^ {8}'([^']+)':/gm)].map((m) => m[1]);
    const counts = new Map();
    keys.forEach((key) => counts.set(key, (counts.get(key) || 0) + 1));
    const duplicates = [...counts.entries()].filter(([, count]) => count > 1).map(([key]) => key);
    assert.deepEqual(duplicates, [], `重複キー: ${duplicates.join(', ')}`);
    assert.equal(Object.keys(EN.messages).length, keys.length, 'オブジェクトのキー数と一致する');
});

/* ------------------------------------------------------------------ *
 * 3. index.html の訳漏れゼロ
 * ------------------------------------------------------------------ */

const normalize = (text) => String(text).replace(/\u3000/g, ' ').replace(/[\s\u00a0]+/g, ' ').trim();

test('画面: index.html の日本語テキストはすべて英語へ訳せる', () => {
    const texts = [...HTML.matchAll(/>([^<>]+)</g)]
        .map((m) => m[1])
        .filter((text) => JAPANESE_RE.test(text))
        .map(normalize);
    const misses = [...new Set(texts)].filter((text) => !i18n.has(text));
    assert.deepEqual(misses, [], `英語にならない文言: ${misses.join(' / ')}`);
});

test('画面: placeholder / title / aria-label / alt の日本語もすべて訳せる', () => {
    const attrs = [...HTML.matchAll(/(?:placeholder|title|aria-label|alt)="([^"]+)"/g)]
        .map((m) => m[1])
        .filter((text) => JAPANESE_RE.test(text))
        .map(normalize);
    const misses = [...new Set(attrs)].filter((text) => !i18n.has(text));
    assert.deepEqual(misses, [], `英語にならない属性: ${misses.join(' / ')}`);
});

/* ------------------------------------------------------------------ *
 * 4. 数字を含む動的な文言
 * ------------------------------------------------------------------ */

test('動的文言: カウントダウン・マス数・戦績・順位が英語になる', () => {
    const en = loadI18n({ navigator: { language: 'en-US' } });
    const cases = [
        ['リセットまで: 3時間4分5秒', 'Resets in: 3h 4m 5s'],
        ['リセット中...', 'Resetting...'],
        ['1,234マス', '1,234 tiles'],
        ['12マス同期待ち', '12 tiles queued'],
        ['オフライン 5マス未送信', 'Offline · 5 tiles unsent'],
        ['3勝 1敗', '3W 1L'],
        ['3勝 1敗 2分', '3W 1L 2D'],
        ['黒 120マス ÷ 合計 200マス = 60%', 'Black 120 ÷ 200 tiles = 60%'],
        ['黒 勝利', 'Black wins'],
        ['引き分け', 'Draw'],
        ['未参加', 'Not joined'],
        ['4位 (1,234マス)', '#4 (1,234 tiles)'],
        ['10,000 m² (東京ドーム約 0.21個分)', '10,000 m² (≈ 0.21 Tokyo Domes)'],
        ['2026-W48 (現在)', '2026-W48 (current)'],
        ['2026-W47 の対戦データはありません', 'No battle data for 2026-W47'],
        ['自分 黒 120マス・勝利', 'You Black · 120 tiles · won'],
        ['める の塗り状況を表示中', 'Showing める’s tiles'],
        ['【ショップ】\n「ネオン」を 14,000 コインで解放しますか？', 'Shop\nUnlock "Neon" for 14,000 coins?'],
        ['あと 500 コイン足りません', '500 coins short'],
        ['ポスターチケットを1枚消費しました (残り: 2枚)', 'Poster ticket used (2 left)'],
        ['リワード付与まで: 3秒', 'Reward in: 3s'],
        ['1マス', '1 tile'],
        ['2マス', '2 tiles'],
        ['1日', '1 day'],
        ['[深夜の徘徊者]', '[Midnight Wanderer]'],
        ['[称号なし]', '[称号なし]'],
        ['Black 獲得マス:', 'Black:'],
        ['あなたの開拓貢献:', 'Yours:'],
        ['画面下部バナー広告を完全消去 ＆', 'Removes the bottom banner &'],
        ['動画リワード待ち受け不要', 'video rewards without waiting'],
        ['DAY 5', 'DAY 5']
    ];
    cases.forEach(([input, expected]) => {
        assert.equal(en.t(input), expected, input);
    });
});

test('動的文言: シェア文面（Xに貼る本文）も英語になる', () => {
    const en = loadI18n({ navigator: { language: 'en' } });
    const text = '歩行陣取りで現在 1,234 マス開拓中！今週は【Black (黒)】陣営で白熱バトル！一緒に歩いて陣地を奪い合おう！\n招待コード: ABC123';
    const translated = en.t(text);
    assert.match(translated, /1,234 tiles/);
    assert.match(translated, /Black/);
    assert.doesNotMatch(translated, /[ぁ-んァ-ヶ一-龯]/);
    assert.match(translated, /Invite code: ABC123/);
});

/* ------------------------------------------------------------------ *
 * 5. JS側の画面文言も辞書にある
 * ------------------------------------------------------------------ */

test('画面: JSモジュールの日本語文言（console・内部形式を除く）は辞書にある', () => {
    // 画面に出ないもの: console ログ、保存キーの内部形式、ハッシュタグ、コメント
    const allowlist = new Set([
        '#テリウォーク',
        '#テリトリーウォーク',
        '[称号] 表示名',
        '[Transfer] transfer_code 列がありません。supabase/transfer_code.sql を実行すると機種変更の引き継ぎが有効になります。',
        'App Store Connect で必要な登録'
    ]);
    const files = fs.readdirSync(ROOT).filter((name) => /^[a-z0-9-]+\.js$/.test(name)
        && !['i18n.js', 'i18n-en.js', 'app.js'].includes(name));
    const literal = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
    const misses = new Map();

    files.forEach((file) => {
        let source = fs.readFileSync(path.join(ROOT, file), 'utf8');
        source = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
        let match;
        while ((match = literal.exec(source))) {
            const body = match[0].slice(1, -1);
            if (!JAPANESE_RE.test(body)) continue;
            if (body.includes('${')) continue; // 動的なものは patterns 側で受ける
            const segments = body.includes('<') ? body.replace(/<[^>]*>/g, '\n').split('\n') : [body];
            segments.forEach((segment) => {
                if (!JAPANESE_RE.test(segment)) return;
                const key = normalize(segment.replace(/\\n/g, ' '));
                if (allowlist.has(key)) return;
                if (i18n.has(key)) return;
                if (!misses.has(key)) misses.set(key, []);
                misses.get(key).push(file);
            });
        }
    });

    const report = [...misses.entries()].map(([key, owners]) => `${key} (${[...new Set(owners)].join(',')})`);
    assert.deepEqual(report, [], `英語にならない画面文言: ${report.join(' / ')}`);
});

test('画面: i18n の読み込み順（辞書 → エンジン → 画面モジュール）と配布物への同梱', () => {
    const enIndex = HTML.indexOf('i18n-en.js');
    const engineIndex = HTML.indexOf('i18n.js?v=');
    const appIndex = HTML.indexOf('app-config.js?v=');
    assert.ok(enIndex > 0, 'i18n-en.js を読み込む');
    assert.ok(engineIndex > enIndex, '辞書のあとにエンジン');
    assert.ok(appIndex > engineIndex, '画面モジュールより前');

    const build = read('scripts/build.js');
    assert.match(build, /'i18n-en\.js'/);
    assert.match(build, /'i18n\.js'/);
    assert.ok(fs.existsSync(path.join(ROOT, 'www', 'i18n.js')), 'www にも入っている');
    assert.ok(fs.existsSync(path.join(ROOT, 'www', 'i18n-en.js')), 'www にも入っている');
});

test('画面: Apple Watch の表示も英語（ja以外の端末）', () => {
    const watchApp = read('watch/TerritoryWatch/TerritoryWatchApp.swift');
    assert.match(watchApp, /enum WatchL10n/, '言語判定を持つ');
    assert.match(watchApp, /Locale\.preferredLanguages/, '端末の言語で切り替える');
    ['Connecting to iPhone', 'Open the app on iPhone', 'Marking ON', 'Off'].forEach((text) => {
        assert.ok(watchApp.includes(text), `Watch に英語 ${text} がある`);
    });
    const plugin = read('watch/ios/WatchBridgePlugin.swift');
    assert.match(plugin, /Territory claimed/);
    assert.match(plugin, /Territory lost/);
});

test('画面: ユーザー入力（ニックネーム・地名）は翻訳しない', () => {
    const source = read('app-stats.js');
    assert.match(source, /data-tw-raw>?\$\{parsed\.name\}/, 'ランキングの表示名は翻訳対象外');
    const search = read('search.js');
    assert.match(search, /data-tw-raw>\$\{displayName\}/, '検索結果の地名は翻訳対象外');
});
