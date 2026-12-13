/**
 * TERRITORY WALK - Node tests
 * 星のお願い（評価依頼）:
 *   1) 間引き: 一度も聞いていなければ聞く。聞いたら120日は聞かない
 *   2) ネイティブ（TWReview プラグイン）が無い環境では何もしない（勝手にブラウザを開かない）
 *   3) 出す前に「いつ聞いたか」を残す（毎週聞き続けない）
 *   4) 週次のシーズン結果を閉じたときだけ呼ばれる（配線の確認）
 *   5) iOS 側の配線: ローカル Pod（TWReview）と packageClassList の登録、Info.plist の言語宣言
 *
 * 実行: npm test （node --test tests/）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const REVIEW_PATH = path.join(ROOT, 'review.js');

// window を使わない部分（間引きの判定）は、そのまま読み込んで確かめる
const review = require(REVIEW_PATH);

/**
 * window を差し替えたまま review.js を読み直して、その中で走る。
 * （require した時点で window を戻すと、読み込んだ関数が window を見られなくなる）
 */
async function withReview(windowValue, run) {
    const descriptor = Object.getOwnPropertyDescriptor(global, 'window');
    Object.defineProperty(global, 'window', { value: windowValue, configurable: true, writable: true });
    delete require.cache[REVIEW_PATH];
    try {
        const api = require(REVIEW_PATH);
        return await run(api);
    } finally {
        if (descriptor) Object.defineProperty(global, 'window', descriptor);
        else delete global.window;
        delete require.cache[REVIEW_PATH];
    }
}

/** 端末内の保存を模した最小の localStorage */
function fakeStorage(initial = {}) {
    const store = { ...initial };
    return {
        getItem: (key) => (key in store ? store[key] : null),
        setItem: (key, value) => { store[key] = String(value); },
        store
    };
}

/** ネイティブ環境（Capacitor + TWReview プラグイン）を模す */
function nativeWindow(calls, storage) {
    return {
        localStorage: storage,
        Capacitor: {
            isNativePlatform: () => true,
            Plugins: { TWReview: { request: async () => { calls.push('request'); } } }
        }
    };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ *
 * 1. 間引き
 * ------------------------------------------------------------------ */

test('間引き: 一度も聞いていなければ聞く', () => {
    assert.equal(review.shouldAskForReview(1000, null), true);
    assert.equal(review.shouldAskForReview(1000, undefined), true);
});

test('間引き: 聞いたら120日は聞かず、120日目にまた聞く', () => {
    const start = Date.UTC(2026, 11, 14);
    assert.equal(review.shouldAskForReview(start + 119 * DAY_MS, start), false, '119日目は聞かない');
    assert.equal(review.shouldAskForReview(start + 120 * DAY_MS, start), true, '120日目に聞く');
    assert.equal(review.shouldAskForReview(start + 400 * DAY_MS, start), true, 'しばらく経てば聞く');
});

test('間引き: 時刻が読めないときは聞かない', () => {
    assert.equal(review.shouldAskForReview(NaN, null), false);
});

/* ------------------------------------------------------------------ *
 * 2. ネイティブが無い環境では何もしない
 * ------------------------------------------------------------------ */

test('Web: ネイティブが無ければ何もしない（星のページを勝手に開かない）', async () => {
    const storage = fakeStorage();
    const result = await withReview({ localStorage: storage }, (api) =>
        api.askForReviewIfDue(Date.UTC(2026, 11, 14)));
    assert.equal(result.requested, false);
    assert.equal(result.reason, 'not-native');
    assert.deepEqual(storage.store, {}, '保存もしていない');
});

test('ネイティブ: プラグインが無ければ何もしない', async () => {
    const result = await withReview({
        localStorage: fakeStorage(),
        Capacitor: { isNativePlatform: () => true, Plugins: {} }
    }, (api) => api.askForReviewIfDue(Date.UTC(2026, 11, 14)));
    assert.equal(result.reason, 'not-native');
});

/* ------------------------------------------------------------------ *
 * 3. 実際に出す（ネイティブ）
 * ------------------------------------------------------------------ */

test('ネイティブ: 条件がそろえばプラグインを1回呼び、聞いた時刻を残す', async () => {
    const calls = [];
    const storage = fakeStorage();
    const now = Date.UTC(2026, 11, 14);
    const result = await withReview(nativeWindow(calls, storage), async (api) => {
        const asked = await api.askForReviewIfDue(now);
        return { asked, saved: api.readReviewLastAsked() };
    });
    assert.equal(result.asked.requested, true);
    assert.deepEqual(calls, ['request']);
    assert.equal(result.saved, now, '聞いた時刻が残っていない');
});

test('ネイティブ: 119日後は呼ばず、120日後は呼ぶ', async () => {
    const first = Date.UTC(2026, 0, 1);
    const storage = fakeStorage({ [review.REVIEW_LAST_ASKED_KEY]: String(first) });
    const calls = [];
    await withReview(nativeWindow(calls, storage), async (api) => {
        const soon = await api.askForReviewIfDue(first + 119 * DAY_MS);
        assert.equal(soon.requested, false);
        assert.equal(soon.reason, 'too-soon');
        assert.deepEqual(calls, [], '119日目に呼んでいる');

        const later = await api.askForReviewIfDue(first + 120 * DAY_MS);
        assert.equal(later.requested, true);
        assert.deepEqual(calls, ['request']);
    });
});

test('ネイティブ: プラグインが失敗しても、続けて聞き続けない', async () => {
    const storage = fakeStorage();
    const now = Date.UTC(2026, 11, 14);
    const saved = await withReview({
        localStorage: storage,
        Capacitor: {
            isNativePlatform: () => true,
            Plugins: { TWReview: { request: async () => { throw new Error('failed'); } } }
        }
    }, async (api) => {
        const result = await api.askForReviewIfDue(now);
        assert.equal(result.requested, false);
        assert.equal(result.reason, 'error');
        return api.readReviewLastAsked();
    });
    assert.equal(saved, now, '失敗した回を記録していない（毎週聞き続けてしまう）');
});

/* ------------------------------------------------------------------ *
 * 4. 配線（呼ばれる場所・読み込み・配布物）
 * ------------------------------------------------------------------ */

test('配線: シーズン結果を閉じたときにだけ呼ぶ（メニュー・デバッグでは呼ばない）', () => {
    const battle = read('app-battle.js');
    assert.match(battle, /this\.resultAsksForReview = !isManual && !skipRecord/,
        '本物のシーズン結果のときだけ印を付けていない');
    assert.match(battle, /askForReviewIfDue/, '閉じたときに呼んでいない');
});

test('配線: index.html が review.js を読み、www と build.js にも入っている', () => {
    const html = read('index.html');
    assert.match(html, /<script src="review\.js\?v=\d{8}v\d+"><\/script>/, 'index.html で読み込んでいない');
    assert.match(read('scripts/build.js'), /'review\.js'/, 'build.js が www へコピーしていない');
    assert.ok(fs.existsSync(path.join(ROOT, 'www', 'review.js')), 'www に review.js が無い');
});

/* ------------------------------------------------------------------ *
 * 5. iOS 側の配線
 * ------------------------------------------------------------------ */

test('iOS: TWReview のローカル Pod とプラグイン登録、言語宣言', () => {
    const configure = require(path.join(ROOT, 'scripts', 'configure-ios.js'));

    const podfile = configure.configurePodfileReview("target 'App' do\n  capacitor_pods\nend\n");
    assert.equal(podfile.modified, true);
    assert.match(podfile.content, /pod 'TWReview', :path => '\.\.\/\.\.\/ios-plugins\/tw-review'/);
    assert.deepEqual(configure.verifyPodfileReview(podfile.content), []);
    // 何度実行しても増えない
    assert.equal(configure.configurePodfileReview(podfile.content).modified, false);

    const config = configure.configureCapacitorConfigContent('{"appId":"x"}\n', 'TWReviewPlugin');
    assert.equal(config.modified, true);
    assert.deepEqual(configure.verifyCapacitorConfigContent(config.content, 'TWReviewPlugin'), []);

    // プラグイン本体が存在する
    assert.ok(fs.existsSync(path.join(ROOT, 'ios-plugins', 'tw-review', 'TWReview.podspec')));
    assert.ok(fs.existsSync(path.join(ROOT, 'ios-plugins', 'tw-review', 'Plugin', 'TWReviewPlugin.swift')));

    // App Store の「言語」欄はアプリ本体の宣言から出る。ja と en を明示している。
    const entry = configure.CONFIG_ENTRIES.find((item) => item.key === 'CFBundleLocalizations');
    assert.ok(entry, 'CFBundleLocalizations を Info.plist に入れていない');
    assert.match(entry.value, /<string>ja<\/string>/);
    assert.match(entry.value, /<string>en<\/string>/);
});
