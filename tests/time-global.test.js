/**
 * TERRITORY WALK - Node tests
 * 集計ルールの「Global 1本」確認（タイムゾーンを変えても日付・曜日がズレない）:
 *
 *   1) 週ID（ISO週・月曜はじまり・JST）が、どの端末タイムゾーンでも同じ
 *      - grid.js isoWeekIdJst（マスの初期配置・キャッシュ）
 *      - supabase.js computeIsoWeekId（DBへ送る week_id）
 *   2) 週の切り替わりは「月曜 00:00 JST」固定（日曜23:59 JSTは前週のまま）
 *   3) 次の週次リセット時刻（カウントダウン）も絶対時刻で同じ
 *   4) 月曜の結果通知は「月曜 09:00 JST」固定（端末ローカル時刻に依存しない）
 *   5) 「1日」の区切り（ログイン連続・デイリーボーナス・Xシェア）は JST
 *   6) 端末ロケール依存の日時解析（toLocaleString + new Date）を使っていない
 *
 * 実際の TZ 切替は子プロセス（TZ=... node）で行い、出力のUTC時刻を突き合わせる。
 *
 * 実行: npm test （node --test tests/*.test.js）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const TIME_ZONES = [
    'UTC',
    'Asia/Tokyo',
    'America/New_York',
    'America/Los_Angeles',
    'Europe/London',
    'Europe/Berlin',
    'Australia/Sydney',
    'Pacific/Kiritimati', // UTC+14（世界で最も早い）
    'Asia/Kolkata',       // UTC+5:30
    'Pacific/Midway'      // UTC-11
];

// 週の境界の前後（JST）: 日曜23:59:59 → 月曜00:00
const INSTANTS = [
    '2026-11-16T03:00:00+09:00', // 月曜 03:00
    '2026-11-22T14:59:59Z',      // 日曜 23:59:59 JST（まだ前週）
    '2026-11-22T15:00:00Z',      // 月曜 00:00:00 JST（切替）
    '2026-11-23T00:10:00+09:00',
    '2026-12-31T23:00:00+09:00', // 年またぎ（W53）
    '2027-01-04T00:00:00+09:00'
];

const NOW_FOR_SCHEDULE = [
    '2026-11-18T12:00:00+09:00', // 水曜昼
    '2026-11-16T07:30:00+09:00', // 月曜 09:00 前
    '2026-11-16T10:00:00+09:00', // 月曜 09:00 後
    '2026-11-22T23:30:00+09:00'  // 日曜深夜
];

const CHILD_SCRIPT = `
global.document = { body: { dataset: {} } };
const path = require('path');
const ROOT = ${JSON.stringify(ROOT)};
const grid = require(path.join(ROOT, 'grid.js'));
const supabase = require(path.join(ROOT, 'supabase.js'));
const notifications = require(path.join(ROOT, 'notifications.js'));
const coins = require(path.join(ROOT, 'coins.js'));
const INSTANTS = ${JSON.stringify(INSTANTS)};
const NOWS = ${JSON.stringify(NOW_FOR_SCHEDULE)};
const out = {
    tz: process.env.TZ,
    gridWeeks: INSTANTS.map((iso) => grid.isoWeekIdJst(new Date(iso))),
    supabaseWeeks: INSTANTS.map((iso) => supabase.computeIsoWeekId(new Date(iso))),
    resets: NOWS.map((iso) => new Date(grid.nextWeeklyResetAt(new Date(iso))).toISOString()),
    notifications: NOWS.map((iso) => notifications.nextWeeklyResultTime(new Date(iso)).toISOString()),
    dailyKeys: [
        coins.twJstDateKey(Date.parse('2026-12-10T14:59:59Z')), // JST 12/10 23:59
        coins.twJstDateKey(Date.parse('2026-12-10T15:00:00Z')), // JST 12/11 00:00
        coins.twJstDateKey(Date.parse('2026-12-10T23:30:00Z'))  // JST 12/11 08:30
    ]
};
process.stdout.write(JSON.stringify(out));
`;

const runIn = (tz) => JSON.parse(execFileSync(process.execPath, ['-e', CHILD_SCRIPT], {
    cwd: ROOT,
    env: { ...process.env, TZ: tz },
    encoding: 'utf8'
}));

const results = TIME_ZONES.map((tz) => ({ tz, ...runIn(tz) }));

const jst = (text) => new Date(text).toISOString();

/* ------------------------------------------------------------------ *
 * 1〜2: 週ID
 * ------------------------------------------------------------------ */

test('Global時刻: 週IDはどの端末タイムゾーンでも同じ（日曜23:59 JSTは前週、月曜0時で切替）', () => {
    const expected = ['2026-W47', '2026-W47', '2026-W48', '2026-W48', '2026-W53', '2027-W01'];

    results.forEach((result) => {
        assert.deepEqual(result.gridWeeks, expected, `grid.js (${result.tz})`);
        assert.deepEqual(result.supabaseWeeks, expected, `supabase.js (${result.tz})`);
        assert.deepEqual(result.gridWeeks, result.supabaseWeeks, `2つの実装が一致 (${result.tz})`);
    });
});

test('Global時刻: JSTの正午・深夜・年またぎでも週番号が2桁で揃う', () => {
    const weeks = results[0].gridWeeks;
    weeks.forEach((weekId) => assert.match(weekId, /^\d{4}-W\d{2}$/));
});

/* ------------------------------------------------------------------ *
 * 3: 次のリセット（カウントダウン）
 * ------------------------------------------------------------------ */

test('Global時刻: 次のリセットは「次の月曜 00:00 JST」（端末のTZに依存しない）', () => {
    const expected = [
        '2026-11-22T15:00:00.000Z', // 水曜 → 次の月曜0時JST
        '2026-11-22T15:00:00.000Z', // 月曜07:30 → 当日の月曜0時は過ぎているので翌週
        '2026-11-22T15:00:00.000Z', // 月曜10:00 → 翌週
        '2026-11-22T15:00:00.000Z'  // 日曜23:30 → 翌日（月曜0時）
    ];
    results.forEach((result) => {
        assert.deepEqual(result.resets, expected, `TZ=${result.tz}`);
    });
});

/* ------------------------------------------------------------------ *
 * 4: 月曜の結果通知
 * ------------------------------------------------------------------ */

test('Global時刻: 結果通知は「月曜 09:00 JST」固定（UTC+10以上の地域でもリセット前に鳴らない）', () => {
    const expected = [
        '2026-11-23T00:00:00.000Z', // 水曜 → 次の月曜09:00 JST
        '2026-11-16T00:00:00.000Z', // 月曜07:30 → 当日09:00 JST
        '2026-11-23T00:00:00.000Z', // 月曜10:00 → 翌週09:00 JST
        '2026-11-23T00:00:00.000Z'  // 日曜23:30 → 翌朝09:00 JST
    ];
    results.forEach((result) => {
        assert.deepEqual(result.notifications, expected, `TZ=${result.tz}`);
        // 通知は必ず「月曜 09:00 JST」＝週次リセット（月曜00:00 JST）の9時間後
        result.notifications.forEach((at, index) => {
            const inJst = new Date(new Date(at).getTime() + 9 * 60 * 60 * 1000);
            assert.equal(inJst.getUTCDay(), 1, `月曜に通知 (${result.tz} #${index})`);
            assert.equal(inJst.getUTCHours(), 9, `09:00 JST に通知 (${result.tz} #${index})`);
            assert.equal(inJst.getUTCMinutes(), 0);
        });
    });
});

/* ------------------------------------------------------------------ *
 * 5: 「1日」の区切り
 * ------------------------------------------------------------------ */

test('Global時刻: ログイン連続・デイリーボーナスの日付はJSTで切り替わる', () => {
    results.forEach((result) => {
        assert.deepEqual(result.dailyKeys, ['2026-12-10', '2026-12-11', '2026-12-11'], `TZ=${result.tz}`);
    });
});

/* ------------------------------------------------------------------ *
 * 6: 実装の点検
 * ------------------------------------------------------------------ */

test('Global時刻: 端末ロケール依存の日時解析（toLocaleString→new Date）を使っていない', () => {
    ['grid.js', 'supabase.js', 'notifications.js', 'app-gameplay.js', 'stats.js', 'coins.js'].forEach((file) => {
        const source = read(file);
        assert.doesNotMatch(source, /toLocaleString\(\s*'en-US'\s*,\s*\{\s*timeZone/,
            `${file} に端末TZ依存の解析が残っている`);
    });
    assert.match(read('grid.js'), /TW_JST_OFFSET_MS = 9 \* 60 \* 60 \* 1000/);
    assert.match(read('supabase.js'), /SUPABASE_JST_OFFSET_MS = 9 \* 60 \* 60 \* 1000/);
    assert.match(read('notifications.js'), /WEEKLY_JST_OFFSET_MS = 9 \* 60 \* 60 \* 1000/);
});

test('Global時刻: 日付の保存キーにUTCの toISOString を使っていない（JSTの日付キーに統一）', () => {
    assert.doesNotMatch(read('stats.js'), /new Date\(\)\.toISOString\(\)\.split\('T'\)\[0\]/);
    assert.doesNotMatch(read('coins.js'), /new Date\(\)\.toISOString\(\)\.split\('T'\)\[0\]/);
    assert.match(read('coins.js'), /function twJstDateKey/);
});
