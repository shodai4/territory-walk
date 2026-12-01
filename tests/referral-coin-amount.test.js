/**
 * TERRITORY WALK - Node tests
 * 友達招待の「付与コイン数」と「画面・シェア文言の表示」が食い違わないことを固める。
 *
 * 実際の付与ロジック（stats.js の applyReferralCode）は双方 1,000 COIN なのに、
 * トーストと招待シェア文言だけ +150 COIN のまま残っていた（2026-12-01 修正）。
 * 数字を1か所だけ直しても他が置き去りにならないよう、付与・トースト・シェア・
 * ショップのカードを同じ期待値で突き合わせる。
 *
 * 実行: npm test （node --test tests/*.test.js）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const REFERRAL_COINS = 1000;
const REFERRAL_COIN_LABEL = '1,000';

/* ------------------------------------------------------------------ *
 * 最小スタブ
 * ------------------------------------------------------------------ */
function createStorage(seed = {}) {
    const storage = { ...seed };
    return {
        storage,
        api: {
            getItem: (key) => (key in storage ? storage[key] : null),
            setItem: (key, value) => { storage[key] = String(value); },
            removeItem: (key) => { delete storage[key]; }
        }
    };
}

function createContext(storageApi) {
    return vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        document: {
            getElementById: () => null,
            querySelectorAll: () => [],
            querySelector: () => null,
            createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
            addEventListener() {},
            removeEventListener() {}
        },
        window: {},
        navigator: {},
        location: { href: 'https://example.test/' },
        localStorage: storageApi,
        sessionStorage: storageApi,
        setTimeout: () => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
        fetch: async () => ({ ok: true, json: async () => ({}) }),
        confirm: () => true,
        alert() {},
        prompt: () => ''
    });
}

/** stats.js を読み込み、付与ロジックだけを呼べる StatsManager を作る */
function setupStats() {
    const { api } = createStorage({ tw_referral_code: 'MYCODE' });
    const context = createContext(api);
    vm.runInContext(read('stats.js'), context, { filename: 'stats.js' });
    const StatsManager = vm.runInContext('StatsManager', context);

    const granted = [];
    const app = {
        showToast() {},
        coinManager: {
            addCoins(amount, reason) { granted.push({ amount, reason }); }
        }
    };

    // コンストラクタ（localStorage の読み書きが多い）は通さず、必要な項目だけ用意する
    const manager = Object.create(StatsManager.prototype);
    manager.app = app;
    manager.userId = 'me-user';
    manager.supabaseManager = null;
    manager.getOrCreateReferralCode = () => 'MYCODE';

    return { manager, granted, StatsManager };
}

/** 招待した側への加算を観測するための Supabase クライアントの代役 */
function createInviterClient({ inviterCoins = 500 } = {}) {
    const updates = [];
    const client = {
        from() {
            return {
                select: () => ({
                    eq: () => ({
                        single: async () => ({ data: { user_id: 'inviter-user', coins: inviterCoins }, error: null })
                    })
                }),
                update: (row) => ({
                    eq: async (column, value) => {
                        updates.push({ row, column, value });
                        return { data: null, error: null };
                    }
                })
            };
        }
    };
    return { client, updates };
}

/* ------------------------------------------------------------------ *
 * 1. 付与ロジックそのもの
 * ------------------------------------------------------------------ */
test('招待コード適用: 入力した側に 1,000 コインが付与される', async () => {
    const { manager, granted } = setupStats();

    const result = await manager.applyReferralCode('abc123');

    assert.equal(result.success, true);
    assert.equal(granted.length, 1, '付与は1回だけ');
    assert.equal(granted[0].amount, REFERRAL_COINS, '付与額は 1,000');
    assert.equal(granted[0].reason, '友達招待ボーナス');
});

test('招待コード適用: トースト文言の額が実際の付与額と一致する', async () => {
    const { manager, granted } = setupStats();

    const result = await manager.applyReferralCode('abc123');
    const amount = granted[0].amount;

    assert.match(result.message, new RegExp(`\\+${REFERRAL_COIN_LABEL} COIN`),
        `トーストが付与額（${amount}）と食い違う: ${result.message}`);
    assert.match(result.message, /双方に/, '双方に付与されることを伝える');
    assert.doesNotMatch(result.message, /\+150 COIN/, '旧表示（+150 COIN）を残さない');
});

test('招待コード適用: 招待した側にも同じ 1,000 コインが加算される', async () => {
    const { manager, granted } = setupStats();
    const { client, updates } = createInviterClient({ inviterCoins: 500 });
    manager.supabaseManager = { client };

    const result = await manager.applyReferralCode('abc123');

    assert.equal(result.success, true);
    const inviterUpdate = updates.find((u) => u.column === 'user_id' && u.value === 'inviter-user');
    assert.ok(inviterUpdate, '招待した側の更新が送られる');
    assert.equal(inviterUpdate.row.coins, 500 + granted[0].amount,
        '招待した側の加算額も入力した側と同額');
});

test('招待コード適用: 自分自身のコード・適用済みは従来どおり弾く', async () => {
    const { manager, granted } = setupStats();

    const self = await manager.applyReferralCode('MYCODE');
    assert.equal(self.success, false);
    assert.equal(granted.length, 0);

    await manager.applyReferralCode('ABC123');
    granted.length = 0;
    const again = await manager.applyReferralCode('ABC123');
    assert.equal(again.success, false);
    assert.equal(granted.length, 0, '二度目は付与しない');
});

/* ------------------------------------------------------------------ *
 * 2. 表示（シェア文言・ショップのカード）
 * ------------------------------------------------------------------ */
function loadCoinManager() {
    const { api } = createStorage();
    const context = createContext(api);
    vm.runInContext(read('coins.js'), context, { filename: 'coins.js' });
    const CoinManager = vm.runInContext('CoinManager', context);
    return CoinManager;
}

test('招待シェア文言: 付与額と同じ +1,000 COIN を掲げる', () => {
    const CoinManager = loadCoinManager();
    const text = CoinManager.buildReferralShareText({ code: 'ABC123' });

    assert.match(text, /招待コード【ABC123】/);
    assert.match(text, new RegExp(`\\+${REFERRAL_COIN_LABEL} COIN`),
        `シェア文言が付与額と食い違う:\n${text}`);
    assert.doesNotMatch(text, /\+150 COIN/, '旧表示（+150 COIN）を残さない');
});

test('ショップの友達招待カード: 双方 +1,000 COIN の表記', () => {
    const html = read('index.html');
    assert.ok(html.includes(`双方 +${REFERRAL_COIN_LABEL} COIN`), '友達招待カードの表記が無い');
    assert.doesNotMatch(html, /双方 \+150 COIN/, 'カードに旧表示が残っている');
});

/* ------------------------------------------------------------------ *
 * 3. 取りこぼし防止（リポジトリ全体の点検）
 * ------------------------------------------------------------------ */
test('リポジトリ全体: 招待コインの旧表示 "+150 COIN" が残っていない', () => {
    // www/ は npm run build が作る配布物なので対象外（元ファイルを直せば追従する）
    const targets = fs.readdirSync(ROOT)
        .filter((name) => /\.(js|html|md)$/.test(name))
        .concat(['docs'])
        .flatMap((name) => {
            const full = path.join(ROOT, name);
            if (fs.statSync(full).isDirectory()) {
                return fs.readdirSync(full)
                    .filter((f) => f.endsWith('.md'))
                    .map((f) => path.join(name, f));
            }
            return [name];
        })
        .filter((rel) => !rel.endsWith('referral-coin-amount.test.js'));

    const offenders = [];
    for (const rel of targets) {
        const text = read(rel);
        if (text.includes('+150 COIN')) offenders.push(rel);
    }
    assert.deepEqual(offenders, [], `旧表示が残っているファイル: ${offenders.join(', ')}`);
});
