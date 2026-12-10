/**
 * TERRITORY WALK - Node tests
 * v1.3 AIウォーカー（Supabase サーバー側 / supabase/ai_walkers.sql）:
 *
 *   1) pg_cron で1時間ごとに public.run_ai_walkers() が走る（貼り直してもジョブは増えない）
 *   2) 週ごとに別人: 週IDごとに black 3〜5人・white 3〜5人を発行し、
 *      その週の間は同じ user_id（UUID）が歩き続ける
 *   3) ニックネームは既存ユーザーと同じ '[称号] 名前' 形式（名前は UUID）
 *   4) 1人あたりの週目標は 早い人 250〜350 / 普通 100〜180 / 少なめ 20〜60 マス
 *      活動時間帯（開始時刻・長さ）を持ち、1週間で自然にバラつく
 *   5) チーム合計は黒白でほぼ並ぶ（±10%以内。どちらが上かは毎週ランダム）
 *   6) 3テーブルすべてに反映する:
 *      territory_tiles（空白マスだけ）／territory_weekly_rankings（週間・SEASON RESULT）／
 *      territory_users（累計）
 *   7) schema.sql の列と完全に一致し、実プレイヤーのマスは絶対に上書きしない
 *   8) grid.js と同じ tile_id・同じ100mメッシュ・同じ week_id（JST・月曜はじまり）
 *   9) アプリ側のコード・画面は変えない（裏側だけで完結する）
 *
 * 実行: npm test （node --test tests/*.test.js）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readAppSource, APP_SOURCE_FILES } = require('./helpers/app-sources');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const SQL = read(path.join('supabase', 'ai_walkers.sql'));
const SCHEMA = read('schema.sql');
const GRID = read('grid.js');

/** SQL から関数定義本体（$$ ... $$;）を取り出す */
function functionBody(name) {
    const pattern = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\$\\$;`);
    const match = SQL.match(pattern);
    return match ? match[0] : null;
}

const RUN_BODY = functionBody('run_ai_walkers');
const ROSTER_BODY = functionBody('ensure_ai_walker_roster');
const TILE_ID_BODY = functionBody('ai_walker_tile_id');
const WEEK_BODY = functionBody('iso_week_id');

/** 1マス塗るあたりの試行回数の安全上限（SQL の定数と同じ値） */
const MAX_TRIES = Number((RUN_BODY.match(/MAX_TRIES_PER_TILE\s+CONSTANT INTEGER := (\d+)/) || [])[1]);

/** 目標マス数の帯（SQL の定数） */
function goalBand(key) {
    const min = Number((ROSTER_BODY.match(new RegExp(`GOAL_${key}_MIN\\s+CONSTANT INTEGER := (\\d+)`)) || [])[1]);
    const max = Number((ROSTER_BODY.match(new RegExp(`GOAL_${key}_MAX\\s+CONSTANT INTEGER := (\\d+)`)) || [])[1]);
    return { min, max };
}
const BANDS = { fast: goalBand('FAST'), normal: goalBand('NORMAL'), light: goalBand('LIGHT') };

/** 1チームの週合計の式（SQL の 520.0 + 40.0 * (人数の合計 - 6)） */
const TEAM_BASE = Number((ROSTER_BODY.match(/v_total := \(([\d.]+) \+ ([\d.]+) \* \(v_nb \+ v_nw - 6\)\)/) || [])[1]);
const TEAM_STEP = Number((ROSTER_BODY.match(/v_total := \(([\d.]+) \+ ([\d.]+) \* \(v_nb \+ v_nw - 6\)\)/) || [])[2]);

/* ------------------------------------------------------------------ *
 * 1. pg_cron: 1時間ごとのジョブ
 * ------------------------------------------------------------------ */

test('AIウォーカー: supabase/ai_walkers.sql に run_ai_walkers がある', () => {
    assert.ok(RUN_BODY, 'run_ai_walkers を定義している');
    assert.match(RUN_BODY, /RETURNS INTEGER/, '戻り値は今回塗った枚数');
    assert.match(RUN_BODY, /SECURITY DEFINER/, 'RLS を通さずに書き込むため DEFINER');
    assert.match(RUN_BODY, /SET search_path = public/);
});

test('AIウォーカー: 1時間ごとに走るジョブを登録し、貼り直しても増えない', () => {
    assert.match(SQL, /CREATE EXTENSION IF NOT EXISTS pg_cron/);
    assert.match(SQL, /cron\.unschedule\(jobid\)[\s\S]*?'ai-walkers-hourly'/, '同じ名前を先に外す（冪等）');
    assert.match(SQL, /cron\.schedule\(\s*'ai-walkers-hourly',\s*'0 \* \* \* \*',/, '毎時0分の1本だけ');
    assert.match(SQL, /SELECT public\.run_ai_walkers\(\);/, 'ジョブから呼ぶ関数名が一致している');
    assert.ok(
        SQL.indexOf('cron.unschedule') < SQL.indexOf('cron.schedule('),
        'unschedule → schedule の順（再実行しても二重登録しない）'
    );
});

/* ------------------------------------------------------------------ *
 * 2. 週ごとの名簿（毎週違うUUID・人数3〜5人・週の間は同じID）
 * ------------------------------------------------------------------ */

test('AIウォーカー: 週ごとの名簿テーブルがあり、週×ユーザーで一意', () => {
    assert.match(SQL, /CREATE TABLE IF NOT EXISTS public\.ai_walker_roster \(/);
    assert.match(SQL, /week_id\s+TEXT NOT NULL/);
    assert.match(SQL, /user_id\s+TEXT NOT NULL/);
    assert.match(SQL, /PRIMARY KEY \(week_id, user_id\)/, '週ごとに同じIDが継続し、別の週は別人になる');
    assert.match(SQL, /team\s+TEXT NOT NULL CHECK \(team IN \('white', 'black'\)\)/);
    assert.match(SQL, /pace\s+TEXT NOT NULL CHECK \(pace IN \('fast', 'normal', 'light'\)\)/);
    assert.match(SQL, /weekly_goal\s+INTEGER NOT NULL/);
    assert.match(SQL, /active_start INTEGER NOT NULL CHECK \(active_start BETWEEN 0 AND 23\)/);
    assert.match(SQL, /active_hours INTEGER NOT NULL CHECK \(active_hours BETWEEN 6 AND 20\)/);
});

test('AIウォーカー: 名簿はクライアントから読めない（RLS＋権限剥奪）', () => {
    assert.match(SQL, /ALTER TABLE public\.ai_walker_roster ENABLE ROW LEVEL SECURITY/);
    assert.match(SQL, /REVOKE ALL ON TABLE public\.ai_walker_roster FROM public, anon, authenticated/);
    assert.match(SQL, /REVOKE ALL ON FUNCTION public\.ensure_ai_walker_roster\(TEXT\) FROM public, anon, authenticated/);
});

test('AIウォーカー: 週の初回だけ名簿を作る（週の途中でIDが増えない）', () => {
    assert.ok(ROSTER_BODY, 'ensure_ai_walker_roster がある');
    assert.match(ROSTER_BODY, /SELECT count\(\*\) INTO v_existing FROM public\.ai_walker_roster WHERE week_id = v_week/);
    assert.match(ROSTER_BODY, /IF v_existing > 0 THEN\s*RETURN v_existing;/, 'もうある週は作り直さない');
    assert.match(RUN_BODY, /PERFORM public\.ensure_ai_walker_roster\(v_week_id\);/, '毎時の実行でも名簿を用意する');
    assert.match(ROSTER_BODY, /v_nb := 3 \+ floor\(random\(\) \* 3\)::INTEGER/, 'black 3〜5人');
    assert.match(ROSTER_BODY, /v_nw := 3 \+ floor\(random\(\) \* 3\)::INTEGER/, 'white 3〜5人');
    assert.doesNotMatch(ROSTER_BODY, /DELETE FROM/i,
        '過去の週の名簿は消さない（AIの user_id を後からも識別するため）');
});

test('AIウォーカー: user_id は UUID、ニックネームは既存ユーザーと同じ [称号] 名前 形式', () => {
    assert.match(ROSTER_BODY, /gen_random_uuid\(\)::TEXT/, '実ユーザーと同じUUID形式（衝突しない）');
    assert.match(ROSTER_BODY, /v_uid\s+:= gen_random_uuid\(\)::TEXT/);
    assert.match(ROSTER_BODY, /'\[' \|\| v_title \|\| '\] ' \|\| v_uid/,
        "'[称号] UUID' 形式（アプリの getFormattedDisplayName と同じ）");
    // 称号はアプリの実績称号から選ぶ（stats.js の unlockTitle と同じ並び）
    const stats = read('stats.js');
    const titles = [...ROSTER_BODY.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    ['初陣', '散歩ビギナー', '初級散歩人'].forEach((title) => {
        assert.ok(titles.includes(title), `${title} を名簿の称号に使う`);
        assert.ok(stats.includes(`'${title}'`), `${title} は stats.js の実績称号`);
    });
});

test('AIウォーカー: 塗るのは自分のチーム（名簿の team）で、全員が同じ手順で歩く', () => {
    assert.match(RUN_BODY, /FOR v_walker IN\s*SELECT[\s\S]*?FROM public\.ai_walker_roster[\s\S]*?WHERE week_id = v_week_id/,
        'その週の名簿を1人ずつ回す');
    assert.match(RUN_BODY, /v_walker\.team/, 'マスの team はそのウォーカーのチーム');
    assert.match(RUN_BODY, /v_walker\.user_id, v_walker\.nickname, v_walker\.team/, 'ランキングにも同じID・名前・チームで載る');
});

test('AIウォーカー: 目標マス数の帯は 250〜350 / 100〜180 / 20〜60', () => {
    assert.deepEqual(BANDS.fast, { min: 250, max: 350 });
    assert.deepEqual(BANDS.normal, { min: 100, max: 180 });
    assert.deepEqual(BANDS.light, { min: 20, max: 60 });
    assert.match(ROSTER_BODY, /GOAL_NORMAL_MIN \* v_kn \+ GOAL_LIGHT_MIN \* v_kl/, '残りの合計の下限');
    assert.match(ROSTER_BODY, /GOAL_NORMAL_MAX \* v_kn \+ GOAL_LIGHT_MAX \* v_kl/, '残りの合計の上限');
});

test('AIウォーカー: チームの週合計は人数に応じた同じ水準で、黒白の差は±6%以内', () => {
    assert.equal(TEAM_BASE, 520, '3人どうしの週合計の目安');
    assert.equal(TEAM_STEP, 40, '1人増えるごとの増分');
    assert.match(ROSTER_BODY, /v_delta := random\(\) \* 0\.12 - 0\.06/, '黒白の差は±6%（どちらが上かは毎週ランダム）');
    assert.match(ROSTER_BODY, /1\.0 \+ v_delta \/ 2\.0/, 'black 側の比率');
    assert.match(ROSTER_BODY, /1\.0 - v_delta \/ 2\.0/, 'white 側の比率');
    assert.match(ROSTER_BODY, /v_target := GREATEST\(GOAL_FAST_MIN \+ v_rest_lo, LEAST\(GOAL_FAST_MAX \+ v_rest_hi, v_target\)\)/,
        '帯からはみ出さない範囲に収める');
});

test('AIウォーカー: 活動時間帯を持ち、時間外は歩かない', () => {
    assert.match(ROSTER_BODY, /v_start := floor\(random\(\) \* 24\)::INTEGER/, '開始時刻 0〜23時');
    assert.match(ROSTER_BODY, /v_hours := 8 \+ floor\(random\(\) \* 9\)::INTEGER/, '1日 8〜16時間');
    assert.match(RUN_BODY, /EXTRACT\(HOUR FROM \(now\(\) AT TIME ZONE 'Asia\/Tokyo'\)\)::INTEGER/, 'JST の時刻で判定');
    assert.match(RUN_BODY, /IF \(\(v_hour - v_walker\.active_start \+ 24\) % 24\) >= v_walker\.active_hours THEN\s*CONTINUE;/,
        '活動時間帯の外はこの時間は歩かない');
    assert.match(RUN_BODY, /v_rate\s+:= v_walker\.weekly_goal::DOUBLE PRECISION \/ \(7\.0 \* v_walker\.active_hours\)/,
        '週の目標÷(7日×活動時間) で1時間ぶんを決める');
    assert.match(RUN_BODY, /IF random\(\) < \(v_rate - floor\(v_rate\)\) THEN/, '端数は確率で切り上げて週の合計を目標へ寄せる');
});

/* ------------------------------------------------------------------ *
 * 3. 3テーブルすべてに反映する
 * ------------------------------------------------------------------ */

test('AIウォーカー: 塗れた分を週間ランキング（SEASON RESULT）と累計へ加算する', () => {
    assert.match(RUN_BODY, /INSERT INTO public\.territory_weekly_rankings\s*\(week_id, user_id, nickname, team, tiles_count, reclaimed_count, updated_at\)/);
    assert.match(RUN_BODY, /ON CONFLICT \(week_id, user_id\) DO UPDATE\s*SET tiles_count\s*=\s*public\.territory_weekly_rankings\.tiles_count \+ EXCLUDED\.tiles_count/,
        '今回塗れた枚数を加算する（上書きしない）');
    assert.match(RUN_BODY, /INSERT INTO public\.territory_users\s*\(user_id, nickname, team, lifetime_tiles, lifetime_reclaimed, updated_at\)/);
    assert.match(RUN_BODY, /ON CONFLICT \(user_id\) DO UPDATE\s*SET lifetime_tiles = public\.territory_users\.lifetime_tiles \+ EXCLUDED\.lifetime_tiles/,
        '累計マスも加算する');
    assert.match(RUN_BODY, /IF v_placed > 0 THEN[\s\S]*?territory_weekly_rankings[\s\S]*?territory_users[\s\S]*?END IF;/,
        '塗れた人がいたときだけ書く（0マスの行を作らない）');
    assert.doesNotMatch(RUN_BODY, /TRUNCATE|DELETE FROM/i, '消す処理はしない');
});

test('AIウォーカー: ランキングに載せるのは今週塗った枚数だけ（reclaimed は 0）', () => {
    const weeklyInsert = RUN_BODY.match(/INSERT INTO public\.territory_weekly_rankings[\s\S]*?\);/)[0];
    assert.match(weeklyInsert, /VALUES\s*\(v_week_id, v_walker\.user_id, v_walker\.nickname, v_walker\.team, v_placed, 0, now\(\)\)/,
        'tiles_count = 塗れた枚数 / reclaimed_count = 0');
});

/* ------------------------------------------------------------------ *
 * 4. schema.sql との整合（列・NOT NULL・主キー・CHECK）
 * ------------------------------------------------------------------ */

test('AIウォーカー: territory_tiles の列を schema.sql と完全に一致させている', () => {
    const table = SCHEMA.match(/CREATE TABLE IF NOT EXISTS territory_tiles \(([\s\S]*?)\n\);/)[1];
    const columns = [...table.matchAll(/^\s{4}([a-z_]+)\s+[A-Z]/gm)].map((m) => m[1]);
    assert.deepEqual(columns, ['tile_id', 'week_id', 'team', 'lat_idx', 'lng_idx', 'updated_at'],
        'schema.sql の列（順序どおり）');

    const insert = RUN_BODY.match(/INSERT INTO public\.territory_tiles \(([^)]*)\)/)[1]
        .split(',').map((c) => c.trim());
    assert.deepEqual(insert, columns, 'NOT NULL の列を1つも落とさない（updated_at も明示）');
});

test('AIウォーカー: ランキング・累計の書き込み列は schema.sql に実在する', () => {
    const tableColumns = (name) => {
        const body = SCHEMA.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\(([\\s\\S]*?)\\n\\);`))[1];
        return [...body.matchAll(/^\s{4}([a-z_]+)\s+[A-Z]/gm)].map((m) => m[1]);
    };
    const users = tableColumns('territory_users');
    const rankings = tableColumns('territory_weekly_rankings');

    const upsertColumns = (table) => RUN_BODY
        .match(new RegExp(`INSERT INTO public\\.${table}\\s*\\(([^)]*)\\)`))[1]
        .split(',').map((c) => c.trim());

    upsertColumns('territory_users').forEach((col) => {
        assert.ok(users.includes(col), `territory_users.${col} は schema.sql にある`);
    });
    upsertColumns('territory_weekly_rankings').forEach((col) => {
        assert.ok(rankings.includes(col), `territory_weekly_rankings.${col} は schema.sql にある`);
    });

    // 主キー（ON CONFLICT の対象）も schema.sql と同じ
    assert.match(SCHEMA.match(/CREATE TABLE IF NOT EXISTS territory_users \(([\s\S]*?)\n\);/)[1], /user_id TEXT PRIMARY KEY/);
    assert.equal(SCHEMA.match(/CREATE TABLE IF NOT EXISTS territory_weekly_rankings \([\s\S]*?PRIMARY KEY \(([^)]*)\)/)[1]
        .replace(/\s+/g, ''), 'week_id,user_id');
});

test('AIウォーカー: team は schema.sql の CHECK と同じ white / black のみ', () => {
    const check = SCHEMA.match(/team TEXT NOT NULL CHECK \(team IN \(([^)]*)\)\)/)[1]
        .split(',').map((v) => v.trim().replace(/'/g, ''));
    assert.deepEqual(check.sort(), ['black', 'white']);
    assert.match(ROSTER_BODY, /ARRAY\['black', 'white'\]/, 'CHECK に無い値は入れない');
});

/* ------------------------------------------------------------------ *
 * 5. grid.js との整合（tile_id・メッシュ・週ID）
 * ------------------------------------------------------------------ */

/** SQL に書いた主要都市（VALUES の行）を読み取る */
function readCities() {
    return [...SQL.matchAll(/\('([^']+)',\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\)/g)].map((m) => ({
        name: m[1],
        lat: Number(m[2]),
        lng: Number(m[3]),
        radius: Number(m[4])
    }));
}

const LAT_GRID = Number(GRID.match(/this\.LAT_GRID = ([\d.]+);/)[1]);
const LNG_GRID = LAT_GRID / Math.cos(35.0 * Math.PI / 180);
const meshId = (lat, lng) => `tile_${Math.floor(lat / LAT_GRID)}_${Math.floor(lng / LNG_GRID)}`;

test('AIウォーカー: メッシュ定数が grid.js と同じ（0.0009 / cos35°）', () => {
    assert.equal(LAT_GRID, 0.0009, 'grid.js の LAT_GRID');
    assert.match(GRID, /this\.LNG_GRID = this\.LAT_GRID \/ Math\.cos\(35\.0 \* Math\.PI \/ 180\)/);
    assert.match(RUN_BODY, /LAT_GRID\s+CONSTANT DOUBLE PRECISION := ([\d.]+);/);
    assert.equal(Number(RUN_BODY.match(/LAT_GRID\s+CONSTANT DOUBLE PRECISION := ([\d.]+);/)[1]), LAT_GRID);
    assert.match(RUN_BODY, /LNG_GRID\s+CONSTANT DOUBLE PRECISION := 0\.0009 \/ cos\(radians\(35\.0\)\)/,
        'CSS の Math.cos(35 * PI / 180) と同じ式');
    assert.match(RUN_BODY, /floor\(v_lat \/ LAT_GRID\)::INTEGER/);
    assert.match(RUN_BODY, /floor\(v_lng \/ LNG_GRID\)::INTEGER/);
});

test('AIウォーカー: tile_id は grid.js の getMeshId() と同じ形式', () => {
    assert.match(GRID, /return `tile_\$\{latIdx\}_\$\{lngIdx\}`;/, 'grid.js の形式');
    assert.ok(TILE_ID_BODY, 'ai_walker_tile_id がある');
    assert.match(TILE_ID_BODY, /SELECT 'tile_' \|\| lat_idx::TEXT \|\| '_' \|\| lng_idx::TEXT/);
    assert.match(RUN_BODY, /public\.ai_walker_tile_id\(v_lat_idx, v_lng_idx\)/, '本体もこの関数を通す');

    const cities = readCities();
    assert.ok(cities.length > 0);
    cities.forEach((c) => {
        assert.match(meshId(c.lat, c.lng), /^tile_-?\d+_-?\d+$/, `${c.name} のID形式`);
    });
});

test('AIウォーカー: week_id は grid.js と同じ JST・月曜はじまりの YYYY-Www', () => {
    assert.match(GRID, /TW_JST_OFFSET_MS = 9 \* 60 \* 60 \* 1000/, 'JST固定オフセット（UTC+9）で計算する');
    assert.doesNotMatch(GRID, /toLocaleString\('en-US', \{ timeZone/, '端末ロケール依存の日時解析を使わない');
    assert.ok(WEEK_BODY, 'iso_week_id をこのファイルでも定義している（weekly_maintenance 未実行でも動く）');
    assert.match(WEEK_BODY, /AT TIME ZONE 'Asia\/Tokyo'/);
    assert.match(WEEK_BODY, /IYYY-"W"IW/, 'ISO週・週番号は常に2桁（JS の padStart(2, "0") と同じ）');
    assert.match(RUN_BODY, /v_week_id := public\.iso_week_id\(now\(\)\)/);

    global.document = { body: { dataset: {} } };
    const { isoWeekIdJst } = require(path.join(ROOT, 'grid.js'));
    assert.equal(isoWeekIdJst(new Date('2026-11-16T03:00:00+09:00')), '2026-W47');
    ['2026-11-16T00:00:00+09:00', '2026-11-22T23:59:00+09:00', '2025-12-29T09:00:00+09:00']
        .forEach((iso) => assert.match(isoWeekIdJst(new Date(iso)), /^\d{4}-W\d{2}$/));
});

/* ------------------------------------------------------------------ *
 * 6. 空白マス専用（今週すでに塗られているマスは上書きしない）
 * ------------------------------------------------------------------ */

test('AIウォーカー: 今週すでに塗られているマスは一切上書きしない（空白マス専用）', () => {
    assert.match(RUN_BODY, /ON CONFLICT \(tile_id, week_id\) DO NOTHING/);
    assert.doesNotMatch(RUN_BODY, /DO UPDATE\s*SET team/, 'マスの陣営の塗り替えはしない');
    assert.doesNotMatch(RUN_BODY, /SET\s+team\s*=/, '既存行の team を書き換えない');
    assert.match(RUN_BODY, /GET DIAGNOSTICS v_inserted = ROW_COUNT/,
        '実際に INSERT できた行数で判定する（DO NOTHING なら 0）');
    assert.match(RUN_BODY, /IF v_inserted > 0 THEN[\s\S]*?v_placed := v_placed \+ 1/, '塗れたマスだけ数える');
});

test('AIウォーカー: ぶつかったらスキップして次の空きマスを探す', () => {
    const conflict = RUN_BODY.match(/ON CONFLICT \(tile_id, week_id\) DO NOTHING[\s\S]*?END IF;/)[0];
    assert.match(conflict, /ELSE[\s\S]*?v_lat_idx := NULL/, '塗れなかったときは散歩を続けて次の空きマスを探す');
    assert.match(conflict, /IF random\(\) < 0\.5 THEN[\s\S]*?v_lat_idx := NULL/, '同じ場所で足踏みしない');
    const elseBranch = conflict.split(/\bELSE\b/)[1] || '';
    assert.doesNotMatch(elseBranch, /v_placed :=/, 'スキップした分は塗った枚数に数えない');
});

test('AIウォーカー: 空きマスが無くても無限ループしない（試行回数の安全上限）', () => {
    assert.ok(Number.isInteger(MAX_TRIES) && MAX_TRIES >= 1 && MAX_TRIES <= 100,
        `安全上限の定数がある（実測: ${MAX_TRIES}）`);
    assert.match(RUN_BODY, /WHILE v_placed < v_target AND v_attempts < v_target \* MAX_TRIES_PER_TILE/,
        '目標枚数 × 上限回数で必ず抜ける');
    assert.match(RUN_BODY, /v_attempts := v_attempts \+ 1/, '試行を数えている');
});

test('AIウォーカー: 主要都市を全部埋め尽くしても1回の実行が止まる（上限の実測）', () => {
    const cities = readCities();
    const owned = new Set();
    cities.forEach((c) => {
        const latSpan = (c.radius + 1200) / 111320;
        const lngSpan = (c.radius + 1200) / (111320 * Math.cos(c.lat * Math.PI / 180));
        for (let la = Math.floor((c.lat - latSpan) / LAT_GRID); la <= Math.floor((c.lat + latSpan) / LAT_GRID); la++) {
            for (let ln = Math.floor((c.lng - lngSpan) / LNG_GRID); ln <= Math.floor((c.lng + lngSpan) / LNG_GRID); ln++) {
                owned.add(`tile_${la}_${ln}`);
            }
        }
    });

    let seed = 424242;
    const rand = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    let placedTotal = 0;
    ['black', 'white'].forEach(() => {
        const target = 3 + Math.floor(rand() * 5);
        let placed = 0;
        let tries = 0;
        let latIdx = null;
        let lngIdx = null;
        while (placed < target && tries < target * MAX_TRIES) {
            tries += 1;
            if (latIdx === null) {
                const c = cities[Math.floor(rand() * cities.length)];
                const r = c.radius * Math.sqrt(rand());
                const theta = 2 * Math.PI * rand();
                const lat = c.lat + (r * Math.cos(theta)) / 111320;
                const lng = c.lng + (r * Math.sin(theta)) / (111320 * Math.cos(lat * Math.PI / 180));
                latIdx = Math.floor(lat / LAT_GRID);
                lngIdx = Math.floor(lng / LNG_GRID);
            } else if (rand() < 0.5) {
                latIdx += rand() < 0.5 ? 1 : -1;
            } else {
                lngIdx += rand() < 0.5 ? 1 : -1;
            }
            if (owned.has(`tile_${latIdx}_${lngIdx}`)) {
                if (rand() < 0.5) latIdx = null;
            } else {
                owned.add(`tile_${latIdx}_${lngIdx}`);
                placed += 1;
            }
            if (rand() < 0.12) latIdx = null;
        }
        assert.ok(tries <= target * MAX_TRIES, `${target} マスを狙って ${tries} 回で打ち切る`);
        placedTotal += placed;
    });
    assert.equal(placedTotal, 0, '空きが無ければ1枚も塗らずに終わる（既存マスは消さない）');
});

/* ------------------------------------------------------------------ *
 * 7. 出発点は主要14都市エリアのみ
 * ------------------------------------------------------------------ */

test('AIウォーカー: 出発点は主要14都市エリアのランダム位置だけ', () => {
    const cities = readCities();
    assert.equal(cities.length, 14, `主要14都市: ${cities.length} 拠点`);
    const names = cities.map((c) => c.name).join(' ');
    ['東京', '新宿', '渋谷', '池袋', '梅田', '難波', '天王寺', '京都', '名古屋', '博多', '札幌', '横浜', '三宮', '仙台']
        .forEach((key) => assert.ok(names.includes(key), `${key} がある`));

    cities.forEach((c) => {
        assert.ok(c.lat >= 30 && c.lat <= 46, `${c.name} の緯度が日本国内: ${c.lat}`);
        assert.ok(c.lng >= 129 && c.lng <= 146, `${c.name} の経度が日本国内: ${c.lng}`);
        assert.ok(c.radius >= 300 && c.radius <= 2000, `${c.name} の散歩半径が街の広さ: ${c.radius}m`);
    });
});

test('AIウォーカー: 「今週塗られたマスの近くから出発する」分岐が消えている', () => {
    assert.doesNotMatch(RUN_BODY, /FROM\s+(?:public\.)?territory_tiles/i, 'territory_tiles を SELECT しない');
    assert.match(RUN_BODY, /FROM \(VALUES[\s\S]*?\) AS c\(name, lat, lng, radius\)\s*ORDER BY random\(\)\s*LIMIT 1/,
        '都市リストからランダムに1つ選ぶ');
    assert.match(RUN_BODY, /v_r\s*:= v_radius \* sqrt\(random\(\)\)/, '円盤内で中心に偏らない');
    assert.match(RUN_BODY, /v_theta := 2 \* pi\(\) \* random\(\)/);
});

/* ------------------------------------------------------------------ *
 * 8. 名簿と1週間の歩き方を決定的な乱数で再現する
 *    （SQL と同じ手順。乱数の消費順は問わない＝分布と範囲の検証）
 * ------------------------------------------------------------------ */

function makeRand(seed) {
    let s = seed;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

/** SQL の ensure_ai_walker_roster と同じ手順で1週間ぶんの名簿を作る */
function buildRoster(rand) {
    const vb = 3 + Math.floor(rand() * 3);
    const vw = 3 + Math.floor(rand() * 3);
    const total = (TEAM_BASE + TEAM_STEP * (vb + vw - 6)) * (0.95 + rand() * 0.10);
    const delta = rand() * 0.12 - 0.06;
    const walkers = [];

    const activity = () => ({
        start: Math.floor(rand() * 24),
        hours: 8 + Math.floor(rand() * 9)
    });

    ['black', 'white'].forEach((team) => {
        const n = team === 'black' ? vb : vw;
        const share = team === 'black' ? 1 + delta / 2 : 1 - delta / 2;
        const k = n - 1;
        let kl = 1 + Math.floor(rand() * Math.max(1, Math.min(2, k - 1)));
        kl = Math.min(kl, k - 1);
        const kn = k - kl;
        const restLo = BANDS.normal.min * kn + BANDS.light.min * kl;
        const restHi = BANDS.normal.max * kn + BANDS.light.max * kl;

        let target = Math.round(total * share);
        target = Math.max(BANDS.fast.min + restLo, Math.min(BANDS.fast.max + restHi, target));

        const fastLo = Math.max(BANDS.fast.min, target - restHi);
        const fastHi = Math.min(BANDS.fast.max, target - restLo);
        const fast = fastLo + Math.floor(rand() * (fastHi - fastLo + 1));

        const los = [];
        const his = [];
        let lightsLeft = kl;
        for (let i = 1; i <= k; i++) {
            if (i % 2 === 1 && lightsLeft > 0) {
                los.push(BANDS.light.min);
                his.push(BANDS.light.max);
                lightsLeft -= 1;
            } else {
                los.push(BANDS.normal.min);
                his.push(BANDS.normal.max);
            }
        }

        walkers.push({ team, pace: 'fast', goal: fast, ...activity() });

        let remaining = target - fast;
        for (let i = 1; i <= k; i++) {
            let loSum = 0;
            let hiSum = 0;
            for (let j = i; j <= k; j++) {
                loSum += los[j - 1];
                hiSum += his[j - 1];
            }
            const lo = Math.max(los[i - 1], remaining - (hiSum - his[i - 1]));
            const hi = Math.min(his[i - 1], remaining - (loSum - los[i - 1]));
            const goal = lo + Math.floor(rand() * (Math.max(lo, hi) - lo + 1));
            remaining -= goal;
            walkers.push({
                team,
                pace: los[i - 1] === BANDS.light.min ? 'light' : 'normal',
                goal,
                ...activity()
            });
        }

        walkers[walkers.length - 1].teamTotal = target; // 参考値
    });

    return { walkers, vb, vw, total, delta };
}

test('AIウォーカー: どの週でも black 3〜5人・white 3〜5人で、目標は帯の中に収まる', () => {
    const rand = makeRand(20261207);
    for (let week = 0; week < 300; week++) {
        const { walkers, vb, vw } = buildRoster(rand);
        assert.ok(vb >= 3 && vb <= 5, `black ${vb}人`);
        assert.ok(vw >= 3 && vw <= 5, `white ${vw}人`);
        assert.equal(walkers.filter((w) => w.team === 'black').length, vb);
        assert.equal(walkers.filter((w) => w.team === 'white').length, vw);

        walkers.forEach((w) => {
            const band = BANDS[w.pace];
            assert.ok(w.goal >= band.min && w.goal <= band.max,
                `${w.pace} の目標 ${w.goal} が ${band.min}〜${band.max} の中`);
        });

        // どこかの週で「よく歩く人」と「少しだけ歩く人」が両方いる
        const paces = new Set(walkers.map((w) => w.pace));
        assert.ok(paces.has('fast'), '早い人がいる');
        assert.ok(paces.has('normal'), '普通の人がいる');
        assert.ok(paces.has('light'), '少なめの人がいる');
    }
});

test('AIウォーカー: チーム合計は黒白でほぼ並び、毎週どちらが上か入れ替わる', () => {
    const rand = makeRand(7654321);
    let blackAhead = 0;
    let whiteAhead = 0;

    for (let week = 0; week < 300; week++) {
        const { walkers } = buildRoster(rand);
        const sum = (team) => walkers.filter((w) => w.team === team).reduce((a, w) => a + w.goal, 0);
        const black = sum('black');
        const white = sum('white');
        const gap = Math.abs(black - white) / Math.max(black, white);

        assert.ok(black >= 400 && black <= 800, `黒の週合計が自然な範囲: ${black}`);
        assert.ok(white >= 400 && white <= 800, `白の週合計が自然な範囲: ${white}`);
        assert.ok(gap <= 0.10, `黒白の差が10%以内: 黒${black} / 白${white} (${(gap * 100).toFixed(1)}%)`);

        if (black > white) blackAhead += 1;
        else if (white > black) whiteAhead += 1;
    }

    assert.ok(blackAhead > 100 && whiteAhead > 100,
        `毎週どちらかが一方的にならない（黒が上 ${blackAhead}週 / 白が上 ${whiteAhead}週）`);
});

/** SQL と同じ手順で1週間（168時間）歩かせる */
function walkWeek(rand, walkers, { playerTiles = new Set(), startHour = 0 } = {}) {
    const cities = readCities();
    const owns = new Map(playerTiles ? [...playerTiles].map((key) => [key, 'player']) : []);
    const placed = new Map();       // user_id（ここでは通し番号）→ 塗れた枚数
    const teamTiles = { black: 0, white: 0 };
    let overwrites = 0;

    walkers.forEach((w, index) => placed.set(index, 0));

    for (let hour = 0; hour < 168; hour++) {
        const clock = (startHour + hour) % 24;
        walkers.forEach((walker, index) => {
            if (((clock - walker.start + 24) % 24) >= walker.hours) return;

            const rate = walker.goal / (7 * walker.hours);
            let target = Math.floor(rate);
            if (rand() < (rate - Math.floor(rate))) target += 1;
            target = Math.min(target, 8);
            if (target <= 0) return;

            let done = 0;
            let tries = 0;
            let latIdx = null;
            let lngIdx = null;
            while (done < target && tries < target * MAX_TRIES) {
                tries += 1;
                if (latIdx === null) {
                    const c = cities[Math.floor(rand() * cities.length)];
                    const r = c.radius * Math.sqrt(rand());
                    const theta = 2 * Math.PI * rand();
                    const lat = c.lat + (r * Math.cos(theta)) / 111320;
                    const lng = c.lng + (r * Math.sin(theta)) / (111320 * Math.cos(lat * Math.PI / 180));
                    latIdx = Math.floor(lat / LAT_GRID);
                    lngIdx = Math.floor(lng / LNG_GRID);
                } else if (rand() < 0.5) {
                    latIdx += rand() < 0.5 ? 1 : -1;
                } else {
                    lngIdx += rand() < 0.5 ? 1 : -1;
                }
                const key = `tile_${latIdx}_${lngIdx}`;
                if (owns.has(key)) {
                    overwrites += 1;
                    if (rand() < 0.5) latIdx = null;
                } else {
                    owns.set(key, walker.team);
                    done += 1;
                    teamTiles[walker.team] += 1;
                }
                if (rand() < 0.12) latIdx = null;
            }
            placed.set(index, placed.get(index) + done);
        });
    }

    return { placed, teamTiles, owns, overwrites };
}

test('AIウォーカー: 1週間歩くと1人ずつの合計が目標どおりにバラつき、チームも競り合う', () => {
    const rand = makeRand(20261207);
    const { walkers } = buildRoster(rand);
    const { placed, teamTiles, owns, overwrites } = walkWeek(rand, walkers);

    // 実プレイヤーのマスは消えない
    const playerTiles = new Set(['tile_39000_135000', 'tile_39001_135001']);
    const withPlayers = walkWeek(makeRand(99), walkers, { playerTiles });
    assert.equal(withPlayers.owns.get('tile_39000_135000'), 'player', '実プレイヤーのマスは残る');

    const totals = walkers.map((w, i) => ({ ...w, placed: placed.get(i) }));
    const fast = totals.filter((w) => w.pace === 'fast');
    const light = totals.filter((w) => w.pace === 'light');

    fast.forEach((w) => {
        assert.ok(w.placed >= 200 && w.placed <= 360, `早い人は週250〜350マス程度: ${w.placed} (目標${w.goal})`);
    });
    light.forEach((w) => {
        assert.ok(w.placed >= 10 && w.placed <= 70, `少なめの人は週20〜60マス程度: ${w.placed} (目標${w.goal})`);
    });

    // 「よく歩く人」と「少しだけ歩く人」で10倍以上の差がつく（自然なバラつき）
    const maxPlaced = Math.max(...totals.map((w) => w.placed));
    const minPlaced = Math.min(...totals.map((w) => w.placed));
    assert.ok(maxPlaced >= minPlaced * 5, `歩く量に差が出る: ${minPlaced}〜${maxPlaced}`);

    // 週の合計は目標にほぼ届く（空きマスとのぶつかりで数%減るだけ）
    totals.forEach((w) => {
        assert.ok(w.placed >= w.goal * 0.7, `目標${w.goal}に対して${w.placed}マス（7割以上）`);
        assert.ok(w.placed <= w.goal * 1.1 + 5, `目標を大きく超えない: 目標${w.goal} / ${w.placed}マス`);
    });

    // チーム合計は黒白でほぼ並ぶ
    const gap = Math.abs(teamTiles.black - teamTiles.white) / Math.max(teamTiles.black, teamTiles.white);
    assert.ok(teamTiles.black > 300 && teamTiles.white > 300, `両チームがしっかり歩く: 黒${teamTiles.black} / 白${teamTiles.white}`);
    assert.ok(gap <= 0.15, `黒白の差が15%以内: 黒${teamTiles.black} / 白${teamTiles.white}`);
    assert.ok(overwrites > 0, '1週間でぶつかる場面は実際に起きる（=スキップの検証）');
    assert.equal(owns.size, teamTiles.black + teamTiles.white, '塗ったマスは全部どちらかのチーム（上書きなし）');
});

test('AIウォーカー: 週間ランキングと累計は「塗れた枚数」を積み上げる（二重計上しない）', () => {
    const rand = makeRand(13579);
    const { walkers } = buildRoster(rand);
    const { placed } = walkWeek(rand, walkers);

    // SQL の UPSERT と同じ加算を再現する
    const weekly = new Map();
    const users = new Map();
    walkers.forEach((w, i) => {
        const count = placed.get(i);
        if (count <= 0) return;
        weekly.set(i, (weekly.get(i) || 0) + count);
        users.set(i, (users.get(i) || 0) + count);
    });

    let totalPlaced = 0;
    walkers.forEach((w, i) => { totalPlaced += placed.get(i); });
    const sumWeekly = [...weekly.values()].reduce((a, b) => a + b, 0);
    const sumUsers = [...users.values()].reduce((a, b) => a + b, 0);

    assert.equal(sumWeekly, totalPlaced, '週間ランキングの合計＝塗ったマスの合計');
    assert.equal(sumUsers, totalPlaced, '累計の合計＝塗ったマスの合計');
    weekly.forEach((count, i) => {
        assert.equal(users.get(i), count, '同じウォーカーの週間と累計が一致する（同じ枚数を1回だけ）');
    });
});

/* ------------------------------------------------------------------ *
 * 9. 実行手順・権限・アプリ側の扱い
 * ------------------------------------------------------------------ */

test('AIウォーカー: SQL Editor に貼るだけで試せる手順がコメントで入っている', () => {
    assert.match(SQL, /SELECT public\.run_ai_walkers\(\);/);
    assert.match(SQL, /FROM cron\.job\b[\s\S]*?jobname = 'ai-walkers-hourly'/);
    assert.match(SQL, /cron\.job_run_details/, '実行履歴の確認方法');
    assert.match(SQL, /Supabase|SQL Editor/, 'どこで実行するか');
    assert.match(SQL, /xxzmrdfroqeflfgszgls/, '対象プロジェクト');
    assert.match(SQL, /FROM public\.ai_walker_roster/, '名簿の確認方法');
    assert.match(SQL, /FROM public\.territory_weekly_rankings/, '週間ランキングの確認方法');
});

test('AIウォーカー: 先頭の説明コメントも新仕様（週ごとのID・3テーブル反映）になっている', () => {
    const header = SQL.split('----------')[0];
    assert.match(header, /主要14都市/);
    assert.match(header, /まだ誰も塗っていない/);
    assert.match(header, /上書きせず/);
    assert.match(header, /週ごとに别人|週ごとに別人|UUID/);
    assert.match(header, /territory_weekly_rankings/);
    assert.match(header, /territory_users/);
    assert.doesNotMatch(header, /30分/, '旧・30分ルールの説明は消す');
});

test('AIウォーカー: クライアントからは実行できない（いたずら防止）', () => {
    assert.match(SQL, /REVOKE ALL ON FUNCTION public\.run_ai_walkers\(\) FROM public, anon, authenticated/);
    assert.doesNotMatch(SQL, /GRANT EXECUTE ON FUNCTION public\.run_ai_walkers\(\)/);
});

test('AIウォーカー: アプリは AI の実行にも名簿の直読みにも関与しない', () => {
    const html = read('index.html');
    assert.doesNotMatch(html, /AIウォーカー/, 'アプリの画面には出さない');
    assert.match(html, /勝敗は歩いたマスだけで集計/, '先行のルール追記はそのまま');
    [...APP_SOURCE_FILES, 'supabase.js', 'grid.js', 'stats.js'].forEach((file) => {
        assert.doesNotMatch(read(file), /run_ai_walkers/, `${file} から AI を実行しない`);
        assert.doesNotMatch(read(file), /\.from\(['"]ai_walker_roster['"]\)/, `${file} から名簿を直読みしない`);
    });
    // 人数だけは RPC（get_human_user_team_counts）経由で受け取る
    assert.match(read('supabase.js'), /rpc\('get_human_user_team_counts'\)/);
});

module.exports = { functionBody, readCities, meshId, buildRoster, BANDS };
