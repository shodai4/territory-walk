/**
 * TERRITORY WALK - Node tests
 * v1.2.5 週次リザルトの2点修正:
 *   1) メニューの「前週の勝敗リザルトを見る」は前週の確定結果を出す
 *      （今週のシミュレーションではない・見出しは「前週のシーズン対戦が決着しました」）
 *   2) メニューから何度開いても通算戦績を二重計上しない（skipRecord）
 *   3) 結果ゲージが 100%:0% のとき、0% 側のバーと黒バーの右ボーダーを消す
 *      （右端に白い棒が残る不具合の修正）
 *
 * 実行: npm test （node --test tests/*.test.js）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { APP_SOURCE_FILES, readAppFile } = require('./helpers/app-sources');

const ROOT = path.resolve(__dirname, '..');
const BATTLE_SOURCE = readAppFile('app-battle.js');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const CURRENT_WEEK = '2026-W50';
const PREVIOUS_WEEK = '2026-W49';

/* ------------------------------------------------------------------ *
 * 最小の DOM / アプリのスタブ
 * ------------------------------------------------------------------ */

function makeEl(id) {
    const classes = new Set();
    return {
        id,
        style: {},
        _handlers: {},
        textContent: '',
        innerHTML: '',
        classList: {
            add(name) { classes.add(name); },
            remove(name) { classes.delete(name); },
            contains(name) { return classes.has(name); }
        },
        addEventListener(type, handler) { this._handlers[type] = handler; }
    };
}

function createApp(result = null) {
    const els = new Map();
    const document = {
        getElementById: (id) => {
            if (!els.has(id)) els.set(id, makeEl(id));
            return els.get(id);
        }
    };
    const storage = new Map();
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        document,
        navigator: {},
        localStorage: {
            getItem: (key) => (storage.has(key) ? storage.get(key) : null),
            setItem: (key, value) => storage.set(key, String(value)),
            removeItem: (key) => storage.delete(key)
        },
        setTimeout: () => 0,
        TerritoryWalkAppStats: class {}
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;

    const context = vm.createContext(sandbox);
    vm.runInContext(`${BATTLE_SOURCE}\n;globalThis.__Battle = TerritoryWalkAppBattle;`, context, { filename: 'app-battle.js' });
    const Battle = context.__Battle;

    const recorded = [];
    const app = new Battle();
    app.currentTeam = 'black';
    app.menuModal = makeEl('menu-modal');
    app.supabaseManager = { getCurrentWeekId: () => CURRENT_WEEK };
    app.statsManager = {
        stats: { battles_won: 0, battles_lost: 0, battles_drawn: 0 },
        getPreviousWeekResult: async () => result,
        recordBattleOutcome: (isWin) => {
            recorded.push(isWin);
            if (isWin) app.statsManager.stats.battles_won += 1;
            else app.statsManager.stats.battles_lost += 1;
            return true;
        }
    };
    app.loadBattleHistory = () => Promise.resolve(null);
    app.setupSwipeUpToClose = () => {};

    return { app, els, recorded };
}

const PREVIOUS_RESULT = {
    weekId: PREVIOUS_WEEK,
    blackTotal: 1200,
    whiteTotal: 900,
    blackPct: 57,
    whitePct: 43,
    winnerTeam: 'black',
    isDraw: false,
    myTeam: 'black',
    myTiles: 42,
    isWin: true
};

/* ------------------------------------------------------------------ *
 * 1. メニュー「前週の勝敗リザルトを見る」
 * ------------------------------------------------------------------ */

test('メニュー: 「前週の勝敗リザルトを見る」は前週の確定結果を開く（今週のシミュレーションではない）', () => {
    const { app, els } = createApp(PREVIOUS_RESULT);
    const calls = [];
    app.showWeeklyResultModal = (isManual, targetWeek, options) => calls.push({ isManual, targetWeek, options });
    app.initWeeklyResultModal();

    const button = els.get('btn-open-weekly-result');
    assert.ok(button && button._handlers.click, 'ボタンのクリックが配線されている');
    button._handlers.click();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].isManual, false, 'デバッグ用の「今週」表示ではなく前週の確定結果');
    assert.equal(calls[0].targetWeek, PREVIOUS_WEEK, '前週の週IDを渡す');
    assert.equal(calls[0].options.skipRecord, true, '開くだけでは通算戦績を記録しない');
});

test('メニュー: 前週を開くと見出しが「前週のシーズン対戦が決着しました」になり、前週の％が出る', async () => {
    const { app, els } = createApp(PREVIOUS_RESULT);
    await app.showWeeklyResultModal(false, PREVIOUS_WEEK, { skipRecord: true });

    assert.equal(els.get('result-week-id').textContent, PREVIOUS_WEEK, '表示する週は前週');
    assert.equal(els.get('result-winner-subtitle').textContent, '前週のシーズン対戦が決着しました');
    assert.match(els.get('result-score-black').innerHTML, /57%/);
    assert.match(els.get('result-score-white').innerHTML, /43%/);
});

test('メニュー: 前週を何度開いても通算戦績を二重計上しない', async () => {
    const { app, recorded } = createApp(PREVIOUS_RESULT);

    await app.showWeeklyResultModal(false, PREVIOUS_WEEK, { skipRecord: true });
    await app.showWeeklyResultModal(false, PREVIOUS_WEEK, { skipRecord: true });
    await app.showWeeklyResultModal(false, PREVIOUS_WEEK, { skipRecord: true });
    assert.deepEqual(recorded, [], 'メニューから開いただけでは勝敗を数えない');
    assert.equal(app.statsManager.stats.battles_won, 0);
});

test('週明けの自動表示（skipRecord なし）は従来どおり1回だけ記録する', async () => {
    const { app, recorded } = createApp(PREVIOUS_RESULT);
    await app.showWeeklyResultModal(false, PREVIOUS_WEEK);
    assert.deepEqual(recorded, [true], '自動表示では勝敗を記録する');
});

/* ------------------------------------------------------------------ *
 * 2. 結果ゲージの右端（100%:0% で白い棒が残らない）
 * ------------------------------------------------------------------ */

test('ゲージ: 100%:0% のとき 0% 側のバーは表示せず、黒バーの右ボーダーも消す', () => {
    const { app } = createApp();
    const black = makeEl('bar-black');
    const white = makeEl('bar-white');

    app.paintResultBar(black, 100, true);
    app.paintResultBar(white, 0, false);

    assert.equal(black.style.width, '100%', '黒は右端まで伸びる（95%で止めない）');
    assert.equal(black.style.display, '', '黒は表示');
    assert.equal(black.style.borderRightWidth, '0px', '右端の区切り線も消す（白い棒に見える線）');
    assert.equal(white.style.width, '0%');
    assert.equal(white.style.display, 'none', '白は出さない');
});

test('ゲージ: 0%:100% のときは黒のバーを出さない', () => {
    const { app } = createApp();
    const black = makeEl('bar-black');
    const white = makeEl('bar-white');

    app.paintResultBar(black, 0, true);
    app.paintResultBar(white, 100, false);

    assert.equal(black.style.display, 'none');
    assert.equal(black.style.width, '0%');
    assert.equal(white.style.width, '100%');
    assert.equal(white.style.display, '');
});

test('ゲージ: 1〜99% は最小5%で描き、普通の比率では 95% に丸めない', () => {
    const { app } = createApp();
    const black = makeEl('bar-black');
    const white = makeEl('bar-white');

    app.paintResultBar(black, 1, true);
    app.paintResultBar(white, 99, false);

    assert.equal(black.style.width, '5%', '細く見えすぎないよう最小5%');
    assert.equal(white.style.width, '99%', '99% はそのまま（95%に丸めない）');
    assert.equal(black.style.borderRightWidth, '', '100%未満では区切り線はそのまま');
});

test('ゲージ: 結果なし（null・NaN）は 50% で描く', () => {
    const { app } = createApp();
    const black = makeEl('bar-black');
    app.paintResultBar(black, null, true);
    assert.equal(black.style.width, '50%');
    assert.equal(black.style.display, '');
});

test('ゲージ: 旧実装の 95% クランプが残っていない', () => {
    assert.doesNotMatch(BATTLE_SOURCE, /Math\.min\(95, result\.(?:black|white)Pct\)/,
        '100%:0% で右端に白い棒が残る原因を残さない');
    assert.match(BATTLE_SOURCE, /paintResultBar\(barBlack, result\.blackPct, true\)/);
    assert.match(BATTLE_SOURCE, /paintResultBar\(barWhite, result\.whitePct, false\)/);
});

/* ------------------------------------------------------------------ *
 * 3. 配布物（www/）も同じ実装
 * ------------------------------------------------------------------ */

test('配布物: www/app-battle.js も同じ修正が入っている', () => {
    const www = readAppFile(path.join('www', 'app-battle.js'));
    assert.equal(www, BATTLE_SOURCE, 'npm run build で www/ も同期済み');
    assert.ok(APP_SOURCE_FILES.includes('app-battle.js'));
    assert.match(INDEX_HTML, /id="btn-open-weekly-result"/);
});
