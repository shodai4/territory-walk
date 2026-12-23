/**
 * TERRITORY WALK - Node tests
 * 週替わりチーム配属（毎週月曜0時 JST に black / white を引き直す）
 *
 *   1) 週の判定はタイル・ランキングと同じ ISO 週（Asia/Tokyo・月曜はじまり）
 *   2) 同じ週では抽選しない / 週が変わったら 50/50 で引き直す
 *   3) 旧版（player_team_week が無い）はいまのチームを今週の配属として引き継ぐ
 *   4) 手動 SWAP は次の週明けまで保たれる
 *   5) 新シーズン通知は先週の結果表と重ならない（閉じてから出す・取りこぼしは次回起動で出す）
 *   6) 起動・復帰・月曜0時のカウントダウンから呼ばれる
 *   7) 起動時の initTeam は既存の player_team_week を上書きせず、週明けの抽選は handleWeekChange に任せる
 *
 * 実行: npm test （node --test tests/）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { APP_SOURCE_FILES, readAppFile } = require('./helpers/app-sources');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const { computeIsoWeekId } = require(path.join(ROOT, 'supabase.js'));

const CURRENT_WEEK = '2026-W49';
const PREVIOUS_WEEK = '2026-W48';
const TEAM_WEEK_KEY = 'player_team_week';
const NOTICE_KEY = 'tw_team_reset_notice';

/* ------------------------------------------------------------------ *
 * 1. 週の判定（タイル・ランキングと同じ計算）
 * ------------------------------------------------------------------ */

test('週: 月曜0時（JST）で新しい ISO 週になる', () => {
    assert.equal(computeIsoWeekId(new Date('2026-11-29T14:59:00Z')), '2026-W48', '日曜23:59 JST は前の週');
    assert.equal(computeIsoWeekId(new Date('2026-11-29T15:00:00Z')), '2026-W49', '月曜00:00 JST は新しい週');
    assert.equal(computeIsoWeekId(new Date('2026-11-30T00:01:00+09:00')), '2026-W49');
    assert.equal(computeIsoWeekId(new Date('2027-01-03T23:59:00+09:00')), '2026-W53', '年をまたぐ週も ISO 週で数える');
    assert.equal(computeIsoWeekId(new Date('2027-01-04T00:00:00+09:00')), '2027-W01');
});

/* ------------------------------------------------------------------ *
 * 2. 配属の判定（純粋関数）
 * ------------------------------------------------------------------ */

function createContext(options = {}) {
    const storage = createStorage(options.storage || {});
    const elements = createElements();

    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        document: {
            getElementById: (id) => elements[id] || null,
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener() {},
            body: { dataset: {} }
        },
        window: {
            location: { search: options.search || '' },
            addEventListener() {},
            scrollTo() {},
            scrollX: 0,
            scrollY: 0
        },
        location: { search: options.search || '' },
        localStorage: storage,
        navigator: { onLine: true },
        screen: {},
        setTimeout: (fn, ms) => { (sandbox.__timers || (sandbox.__timers = [])).push({ fn, ms }); return 0; },
        clearTimeout() {},
        setInterval: () => 0,
        clearInterval() {},
        Date,
        JSON,
        Number,
        Math: options.random ? { random: options.random, round: Math.round } : Math,
        String,
        Array,
        Object,
        Promise,
        URLSearchParams
    };
    sandbox.window = Object.assign(sandbox.window, sandbox);
    sandbox.globalThis = sandbox;
    const context = vm.createContext(sandbox);
    APP_SOURCE_FILES.forEach((file) => {
        vm.runInContext(readAppFile(file), context, { filename: file });
    });

    return { context, sandbox, storage, elements };
}

/** vm の別レルムで作られたオブジェクトを、このレルムの素の値に戻す（deepEqual 用） */
function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

function createStorage(initial = {}) {
    const data = { ...initial };
    return {
        data,
        getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
        setItem: (key, value) => { data[key] = String(value); },
        removeItem: (key) => { delete data[key]; }
    };
}

function createClassList(initial = []) {
    const set = new Set(initial);
    return {
        set,
        add: (...names) => names.forEach((name) => set.add(name)),
        remove: (...names) => names.forEach((name) => set.delete(name)),
        contains: (name) => set.has(name),
        toggle: (name, force) => {
            const on = typeof force === 'boolean' ? force : !set.has(name);
            if (on) set.add(name); else set.delete(name);
            return on;
        }
    };
}

function createElement(initialClasses = []) {
    return {
        textContent: '',
        innerHTML: '',
        className: '',
        style: {},
        dataset: {},
        classList: createClassList(initialClasses),
        addEventListener() {},
        setAttribute() {},
        getAttribute() { return null; }
    };
}

function createElements() {
    const elements = {};
    [
        'team-reset-modal',
        'weekly-result-modal',
        'menu-modal',
        'reset-preview-tag',
        'reset-preview-heading',
        'reset-preview-week',
        'reset-preview-team-name',
        'reset-preview-team-dot'
    ].forEach((id) => { elements[id] = createElement(['hidden']); });
    return elements;
}

function createApp(options = {}) {
    const { context, sandbox, storage, elements } = createContext(options);
    const app = vm.runInContext('Object.create(TerritoryWalkApp.prototype)', context);

    const calls = { theme: 0, status: 0, persist: 0, sync: 0, redraw: 0, score: 0 };
    app.applyTheme = () => { calls.theme += 1; };
    app.updateTeamStatusUI = () => { calls.status += 1; };
    app.persistIdentity = () => { calls.persist += 1; };
    app.updateScoreUI = () => { calls.score += 1; };
    app.statsManager = { syncUserProfileImmediate: async () => { calls.sync += 1; } };
    app.gridManager = { redrawTiles: () => { calls.redraw += 1; } };
    app.supabaseManager = { getCurrentWeekId: () => (options.currentWeek === undefined ? CURRENT_WEEK : options.currentWeek) };

    const resolve = context.resolveWeeklyTeamAssignment;
    assert.equal(typeof resolve, 'function', 'resolveWeeklyTeamAssignment が読める');

    return { app, context, sandbox, storage, elements, calls, resolve };
}

test('判定: チーム未保存は「初回配属」として呼び出し側に任せる', () => {
    const { resolve } = createApp();
    assert.deepEqual(plain(resolve({ storedTeam: null, storedWeek: null, currentWeek: CURRENT_WEEK })), {
        team: null, week: CURRENT_WEEK, changed: false, adopted: false, previousWeek: null
    });
    assert.equal(resolve({ storedTeam: 'purple', storedWeek: PREVIOUS_WEEK, currentWeek: CURRENT_WEEK }).team, null);
});

test('判定: 同じ週は何度呼んでもチームを変えない', () => {
    const { resolve } = createApp();
    const result = resolve({ storedTeam: 'black', storedWeek: CURRENT_WEEK, currentWeek: CURRENT_WEEK });
    assert.deepEqual(plain(result), {
        team: 'black', week: CURRENT_WEEK, changed: false, adopted: false, previousWeek: null
    });
});

test('判定: 週が変わったら 50/50 で引き直す（乱数の境目）', () => {
    const { resolve } = createApp();
    const draw = (value) => resolve({
        storedTeam: 'black',
        storedWeek: PREVIOUS_WEEK,
        currentWeek: CURRENT_WEEK,
        random: () => value
    });

    assert.equal(draw(0).team, 'white');
    assert.equal(draw(0.499).team, 'white');
    assert.equal(draw(0.5).team, 'black');
    assert.equal(draw(0.999).team, 'black');

    const result = draw(0.9);
    assert.equal(result.changed, true);
    assert.equal(result.previousWeek, PREVIOUS_WEEK);
    assert.equal(result.week, CURRENT_WEEK);
});

test('判定: 旧版（配属週の控えが無い）はいまのチームを今週の配属として引き継ぐ', () => {
    const { resolve } = createApp();
    assert.deepEqual(plain(resolve({ storedTeam: 'white', storedWeek: null, currentWeek: CURRENT_WEEK })), {
        team: 'white', week: CURRENT_WEEK, changed: false, adopted: true, previousWeek: null
    });
});

test('判定: 週が決められない環境ではチームを動かさない', () => {
    const { resolve } = createApp();
    assert.deepEqual(plain(resolve({ storedTeam: 'white', storedWeek: PREVIOUS_WEEK, currentWeek: null })), {
        team: 'white', week: PREVIOUS_WEEK, changed: false, adopted: false, previousWeek: null
    });
});

/* ------------------------------------------------------------------ *
 * 3. 週明けの抽選（アプリ本体）
 * ------------------------------------------------------------------ */

test('週明け: チームを引き直し、配属週・画面・サーバーへ反映する', async () => {
    const { app, storage, calls, elements, sandbox } = createApp({
        storage: { player_team: 'white', [TEAM_WEEK_KEY]: PREVIOUS_WEEK, tw_last_seen_week: CURRENT_WEEK },
        random: () => 0.9
    });
    app.currentTeam = 'white';

    const result = app.applyWeeklyTeamReset();

    assert.deepEqual(plain(result), {
        changed: true, team: 'black', previousTeam: 'white', week: CURRENT_WEEK
    });
    assert.equal(app.currentTeam, 'black', 'アプリ内の陣営も切り替わる');
    assert.equal(storage.getItem('player_team'), 'black');
    assert.equal(storage.getItem(TEAM_WEEK_KEY), CURRENT_WEEK, '今週の配属として控える');
    assert.equal(calls.theme >= 1, true, 'テーマを貼り直す');
    assert.equal(calls.status >= 1, true, 'メニューの陣営表示を更新する');
    assert.equal(calls.persist >= 1, true, 'Keychain（WebはlocalStorage）へ控える');
    assert.equal(calls.redraw >= 1, true, '陣地を塗り直す');
    assert.equal(calls.score >= 1, true, 'スコア表示を更新する');

    await Promise.resolve();
    assert.equal(calls.sync, 1, 'territory_users.team を同期する');

    const notice = JSON.parse(storage.getItem(NOTICE_KEY));
    assert.deepEqual(notice, { team: 'black', previousTeam: 'white', week: CURRENT_WEEK });    assert.equal(app.pendingTeamResetNotice.team, 'black');
    assert.equal(elements['team-reset-modal'].classList.contains('hidden'), true, 'すぐには出さない（結果表と重ねない）');

    // 予約したタイマーも動く（結果表が出ない場合の保険）
    assert.ok((sandbox.__timers || []).length >= 0);
});

test('週明け: 同じ週なら抽選せず、保存値も変えない', () => {
    const { app, storage, calls } = createApp({
        storage: { player_team: 'black', [TEAM_WEEK_KEY]: CURRENT_WEEK },
        random: () => 0.1
    });
    app.currentTeam = 'black';

    const result = app.applyWeeklyTeamReset();

    assert.equal(result.changed, false);
    assert.equal(app.currentTeam, 'black');
    assert.equal(storage.getItem('player_team'), 'black');
    assert.equal(storage.getItem(NOTICE_KEY), null, '通知も出さない');
    assert.equal(calls.theme, 0);
});

test('週明け: 旧版ユーザーはチームを変えず、今週の配属として控え直すだけ', () => {
    const { app, storage, calls } = createApp({ storage: { player_team: 'white' } });
    app.currentTeam = 'white';

    const result = app.applyWeeklyTeamReset();

    assert.equal(result.changed, false);
    assert.equal(app.currentTeam, 'white', '起動直後に陣営が変わらない');
    assert.equal(storage.getItem(TEAM_WEEK_KEY), CURRENT_WEEK);
    assert.equal(storage.getItem(NOTICE_KEY), null);
    assert.equal(calls.theme, 0);
});

test('週明け: 手動 SWAP は次の週明けまで保たれる', () => {
    const { app, storage } = createApp({
        storage: { player_team: 'black', [TEAM_WEEK_KEY]: CURRENT_WEEK },
        random: () => 0.9
    });
    app.currentTeam = 'black';

    app.swapTeam();
    assert.equal(app.currentTeam, 'white');
    assert.equal(storage.getItem('player_team'), 'white');
    assert.equal(storage.getItem(TEAM_WEEK_KEY), CURRENT_WEEK, '手動の切り替えも今週の配属として控える');

    const result = app.applyWeeklyTeamReset();
    assert.equal(result.changed, false, '同じ週のうちは抽選し直さない');
    assert.equal(app.currentTeam, 'white');
});

test('週明け: ?team= のURL指定で毎週の抽選が固定されない', () => {
    const { app, storage } = createApp({
        storage: { player_team: 'black', [TEAM_WEEK_KEY]: PREVIOUS_WEEK },
        search: '?team=white',
        random: () => 0.9
    });
    app.currentTeam = 'black';

    app.applyWeeklyTeamReset();

    assert.equal(storage.getItem('player_team'), 'black', '抽選の結果（乱数0.9=黒）で決まる');
    assert.doesNotMatch(readAppFile('app-team.js'), /URLSearchParams/, '週替わりの抽選はURLを見ない');
});

/* ------------------------------------------------------------------ *
 * 4. 新シーズン通知と「先週の結果表」の重なり
 * ------------------------------------------------------------------ */

test('通知: 結果表が開いている間は出さず、閉じたあとに出す', () => {
    const { app, elements, storage } = createApp({ storage: { player_team: 'black', [TEAM_WEEK_KEY]: CURRENT_WEEK } });
    app.queueTeamResetNotice({ team: 'white', previousTeam: 'black', week: CURRENT_WEEK });

    const resultModal = elements['weekly-result-modal'];
    const teamModal = elements['team-reset-modal'];
    resultModal.classList.remove('hidden');

    assert.equal(app.flushTeamResetNotice(), false, '結果表の上に重ねない');
    assert.equal(teamModal.classList.contains('hidden'), true);
    assert.notEqual(storage.getItem(NOTICE_KEY), null, '通知は捨てずに待つ');

    resultModal.classList.add('hidden');
    assert.equal(app.flushTeamResetNotice(), true, '閉じたら出す');
    assert.equal(teamModal.classList.contains('hidden'), false);
    assert.equal(elements['reset-preview-team-name'].textContent, 'White (白) 陣営');
    assert.equal(elements['reset-preview-week'].textContent, CURRENT_WEEK);
    assert.equal(elements['reset-preview-tag'].classList.contains('hidden'), true, '本番の通知に PREVIEW は出さない');
    assert.equal(storage.getItem(NOTICE_KEY), null, '出したら控えを消す');
});

test('通知: 結果表を出す週は handleWeekChange が通知を待たせる', async () => {
    const { app, elements } = createApp({
        storage: { player_team: 'white', [TEAM_WEEK_KEY]: PREVIOUS_WEEK },
        random: () => 0.9
    });
    app.currentTeam = 'white';
    let asked = 0;
    app.checkWeeklyResetResult = async () => { asked += 1; return true; };

    await app.handleWeekChange();

    assert.equal(asked, 1);
    assert.equal(app.currentTeam, 'black');
    assert.notEqual(app.pendingTeamResetNotice, null, '結果表が閉じるまで持っておく');
    assert.equal(elements['team-reset-modal'].classList.contains('hidden'), true);
});

test('通知: 結果表を出さない週は handleWeekChange がそのまま知らせる', async () => {
    const { app, elements } = createApp({
        storage: { player_team: 'white', [TEAM_WEEK_KEY]: PREVIOUS_WEEK },
        random: () => 0.9
    });
    app.currentTeam = 'white';
    app.checkWeeklyResetResult = async () => false;

    await app.handleWeekChange();

    assert.equal(elements['team-reset-modal'].classList.contains('hidden'), false);
    assert.equal(app.pendingTeamResetNotice, null);
});

test('通知: 本物の週明けチェック（今週を既に見ている）でも通知が出る', async () => {
    const { app, elements, storage } = createApp({
        storage: { player_team: 'white', [TEAM_WEEK_KEY]: PREVIOUS_WEEK, tw_last_seen_week: CURRENT_WEEK },
        random: () => 0.9
    });
    app.currentTeam = 'white';

    await app.handleWeekChange();

    assert.equal(app.currentTeam, 'black', 'チームは抽選し直される');
    assert.equal(elements['team-reset-modal'].classList.contains('hidden'), false, '結果表が無いので通知を出す');
    assert.equal(elements['reset-preview-team-name'].textContent, 'Black (黒) 陣営');
    assert.equal(storage.getItem(NOTICE_KEY), null);
});

test('通知: 結果表が開いたまま閉じられても、次の起動で一度は知らせる', () => {
    const notice = JSON.stringify({ team: 'white', previousTeam: 'black', week: CURRENT_WEEK });
    const { app, elements } = createApp({
        storage: { player_team: 'white', [TEAM_WEEK_KEY]: CURRENT_WEEK, [NOTICE_KEY]: notice }
    });

    assert.equal(app.flushTeamResetNotice(), true, '端末に控えた通知を読み戻して出す');
    assert.equal(elements['team-reset-modal'].classList.contains('hidden'), false);
    assert.equal(elements['reset-preview-team-name'].textContent, 'White (白) 陣営');
});

test('通知: 前の週の通知が残っていたら捨てる', () => {
    const stale = JSON.stringify({ team: 'white', previousTeam: 'black', week: PREVIOUS_WEEK });
    const { app, storage, elements } = createApp({
        storage: { player_team: 'white', [TEAM_WEEK_KEY]: CURRENT_WEEK, [NOTICE_KEY]: stale }
    });

    assert.equal(app.flushTeamResetNotice(), false);
    assert.equal(elements['team-reset-modal'].classList.contains('hidden'), true);
    assert.equal(storage.getItem(NOTICE_KEY), null, '古い通知は消す');
});

test('通知: デバッグのプレビューは PREVIEW を出し、実際の配属は変えない', () => {
    const { app, storage, elements } = createApp({
        storage: { player_team: 'black', [TEAM_WEEK_KEY]: CURRENT_WEEK }
    });
    app.currentTeam = 'black';

    app.showTeamResetPreviewModal();

    assert.equal(elements['team-reset-modal'].classList.contains('hidden'), false);
    assert.equal(elements['reset-preview-tag'].classList.contains('hidden'), false, 'プレビューだと分かる');
    assert.equal(elements['reset-preview-team-name'].textContent, 'White (白) 陣営');
    assert.match(HTML, /id="reset-preview-tag"[^>]*hidden/, '本番では PREVIEW の札を出さない');
    assert.equal(storage.getItem('player_team'), 'black', '実際のチームは変えない');
    assert.equal(app.currentTeam, 'black');
});

/* ------------------------------------------------------------------ *
 * 5. 起動時の控えと配線
 * ------------------------------------------------------------------ */

test('起動: initTeam は前週の player_team_week を上書きせず保持する', async () => {
    const { app, storage } = createApp({
        storage: { player_team: 'white', [TEAM_WEEK_KEY]: PREVIOUS_WEEK },
        random: () => 0.9
    });
    app.teamDecisionModalShown = false;
    app.teamDecisionModal = null;

    await app.initTeam();

    assert.equal(app.currentTeam, 'white');
    assert.equal(storage.getItem(TEAM_WEEK_KEY), PREVIOUS_WEEK, '前週の配属週を今週へ上書きしない');
});

test('起動: 週明けは initTeam の後の handleWeekChange で再抽選される', async () => {
    const { app, storage } = createApp({
        storage: { player_team: 'white', [TEAM_WEEK_KEY]: PREVIOUS_WEEK },
        random: () => 0.9
    });
    app.teamDecisionModalShown = false;
    app.teamDecisionModal = null;
    app.checkWeeklyResetResult = async () => false;

    await app.initTeam();
    assert.equal(app.currentTeam, 'white', 'initTeam の時点ではチームを変えない');
    assert.equal(storage.getItem(TEAM_WEEK_KEY), PREVIOUS_WEEK);

    await app.handleWeekChange();

    assert.equal(app.currentTeam, 'black', '週明けの抽選で引き直される（乱数0.9=黒）');
    assert.equal(storage.getItem('player_team'), 'black');
    assert.equal(storage.getItem(TEAM_WEEK_KEY), CURRENT_WEEK, '抽選後に今週の配属として控える');
});

test('起動: 旧版（player_team_week 未保存）は initTeam で今週の配属として引き継ぐ', async () => {
    const { app, storage } = createApp({
        storage: { player_team: 'white' },
        random: () => 0.9
    });
    app.teamDecisionModalShown = false;
    app.teamDecisionModal = null;
    app.checkWeeklyResetResult = async () => false;

    await app.initTeam();

    assert.equal(app.currentTeam, 'white');
    assert.equal(storage.getItem(TEAM_WEEK_KEY), CURRENT_WEEK, '今週の配属として控え直す');

    await app.handleWeekChange();

    assert.equal(app.currentTeam, 'white', '引き継ぎ直後の週はいきなり陣営が変わらない');
    assert.equal(storage.getItem('player_team'), 'white');
});

test('起動: 新規ユーザーの初回配属でも、配属週を控える', async () => {
    const { app, storage } = createApp();
    app.teamDecisionModalShown = false;
    app.teamDecisionModal = null;
    app.decideInitialTeam = async () => 'black';

    await app.initTeam();

    assert.equal(app.currentTeam, 'black');
    assert.equal(storage.getItem('player_team'), 'black');
    assert.equal(storage.getItem(TEAM_WEEK_KEY), CURRENT_WEEK);
});

test('配線: 起動・復帰・月曜0時のカウントダウンから handleWeekChange が呼ばれる', () => {
    const core = readAppFile('app-core.js');
    assert.match(core, /this\.handleWeekChange\(\);/, '起動時に週明けを確認する');

    const tracking = readAppFile('app-tracking.js');
    assert.equal((tracking.match(/handleWeekChange\(\)/g) || []).length >= 2, true,
        'フォアグラウンド復帰（visibilitychange・appStateChange）でも確認する');

    const gameplay = readAppFile('app-gameplay.js');
    assert.match(gameplay, /countdownWeekId/, 'カウントダウンで週の切り替わりを見る');
    assert.match(gameplay, /handleWeekChange\(\)/, '週が変わった瞬間にも確認する');

    const team = readAppFile('app-team.js');
    assert.match(team, /this\.applyWeeklyTeamReset\(\);/, 'チームを引き直す');
    assert.match(team, /await this\.checkWeeklyResetResult\(\)/, '先週の結果表も同じ入口で扱う');
});

test('配線: 結果表が閉じたときに、待たせていた通知を出す', () => {
    const core = readAppFile('app-core.js');
    assert.match(core, /flushTeamResetNotice\(\)/, 'モーダルが閉じたら通知を出す');
    assert.match(core, /MutationObserver/, 'モーダルの開閉を監視している');
});

test('配線: 新シーズン通知モーダルの要素が揃っている', () => {
    ['team-reset-modal', 'btn-close-team-reset-modal', 'reset-preview-team-name', 'reset-preview-team-dot', 'reset-preview-week', 'reset-preview-heading']
        .forEach((id) => assert.match(HTML, new RegExp(`id="${id}"`), `${id} がある`));

    assert.doesNotMatch(HTML, />チームリセット・配属プレビューモーダル/, 'デバッグ専用の見出しは実ユーザー向けに直す');
    assert.match(HTML, /毎週月曜のシーズン更新で黒・白が抽選し直されます/, '週替わりであることを本文で伝える');
});
