/**
 * TERRITORY WALK - Node tests
 * 「今週の戦況詳細」のチーム登録人数から AIウォーカーを除外する:
 *
 *   1) Supabase SQL に get_human_user_team_counts() があり、
 *      ai_walker_roster にいる user_id を除いて black / white を数える
 *      （SECURITY DEFINER・anon/authenticated に EXECUTE・行データは返さない）
 *   2) 名簿（ai_walker_roster）は過去の週も消さない（AIを永続的に識別できる）
 *   3) アプリは RPC を先に呼び、使えない環境だけ従来の territory_users 集計へフォールバック
 *   4) 週間ランキング・累計ランキングへのAI表示はそのまま（除外するのは人数カウントだけ）
 *
 * 実行: npm test （node --test tests/*.test.js）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const SQL = read(path.join('supabase', 'ai_walkers.sql'));
const SUPABASE_SOURCE = read('supabase.js');

const { SupabaseManager, SUPABASE_URL } = require(path.join(ROOT, 'supabase.js'));

/** SQL から関数定義本体（$$ ... $$;）を取り出す */
function functionBody(name, sql = SQL) {
    const pattern = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\$\\$;`);
    const match = sql.match(pattern);
    return match ? match[0] : null;
}

const HUMAN_BODY = functionBody('get_human_user_team_counts');
const ROSTER_BODY = functionBody('ensure_ai_walker_roster');
const RUN_BODY = functionBody('run_ai_walkers');

function headerBag(contentRange) {
    return { get: (name) => (String(name).toLowerCase() === 'content-range' ? contentRange : null) };
}

/** RPC を持つ / 持たないクライアントを作る */
function createManager(client) {
    const manager = Object.create(SupabaseManager.prototype);
    manager.client = client;
    return manager;
}

/* ------------------------------------------------------------------ *
 * 1. SQL: AIを除いた実プレイヤーの人数
 * ------------------------------------------------------------------ */

test('人数RPC: get_human_user_team_counts が SECURITY DEFINER で定義されている', () => {
    assert.ok(HUMAN_BODY, 'get_human_user_team_counts がある');
    assert.match(HUMAN_BODY, /RETURNS TABLE \(black BIGINT, white BIGINT\)/, '1行で黒・白の人数を返す');
    assert.match(HUMAN_BODY, /SECURITY DEFINER/, '名簿は client から読めないため DEFINER で数える');
    assert.match(HUMAN_BODY, /SET search_path = public/);
    assert.match(HUMAN_BODY, /STABLE/, '同じ週の間は同じ結果（読み取りのみ）');
});

test('人数RPC: ai_walker_roster の user_id を除外し、territory_users だけを数える', () => {
    assert.match(HUMAN_BODY, /FROM public\.territory_users u/);
    assert.match(HUMAN_BODY, /WHERE NOT EXISTS \([\s\S]*?FROM public\.ai_walker_roster r[\s\S]*?r\.user_id = u\.user_id/,
        'AIウォーカーの user_id と一致する行を除く');
    assert.match(HUMAN_BODY, /count\(\*\) FILTER \(WHERE u\.team = 'black'\)::BIGINT/);
    assert.match(HUMAN_BODY, /count\(\*\) FILTER \(WHERE u\.team = 'white'\)::BIGINT/);
    assert.doesNotMatch(HUMAN_BODY, /SELECT\s+\*\s+FROM public\.territory_users/i,
        'territory_users の行そのもの（ニックネーム等）は返さない');
});

test('人数RPC: anon / authenticated が実行でき、public へは開けない', () => {
    assert.match(SQL, /REVOKE ALL ON FUNCTION public\.get_human_user_team_counts\(\) FROM public/);
    assert.match(SQL, /GRANT EXECUTE ON FUNCTION public\.get_human_user_team_counts\(\) TO anon, authenticated/);
});

test('人数RPC: 名簿は過去の週も残す（AIを永続的に識別できる）', () => {
    assert.ok(ROSTER_BODY);
    assert.doesNotMatch(ROSTER_BODY, /DELETE FROM/i, '過去の名簿を消す処理はない');
    assert.match(SQL, /過去の週の行も消さない|過去の週の名簿は消さない/, '理由がコメントで残っている');
});

test('人数RPC: 週間ランキング・累計へのAIの書き込みはそのまま残っている', () => {
    assert.match(RUN_BODY, /INSERT INTO public\.territory_weekly_rankings/);
    assert.match(RUN_BODY, /INSERT INTO public\.territory_users/);
});

/* ------------------------------------------------------------------ *
 * 2. アプリ: RPC 優先・従来集計へのフォールバック
 * ------------------------------------------------------------------ */

test('人数集計: RPC があれば get_human_user_team_counts を先に呼ぶ', async () => {
    const calls = [];
    const manager = createManager({
        rpc: async (name) => {
            calls.push(name);
            return { data: [{ black: 26, white: 27 }], error: null };
        }
    });
    const counts = await manager.fetchUserTeamCounts();

    assert.deepEqual(calls, ['get_human_user_team_counts']);
    assert.equal(counts.black, 26);
    assert.equal(counts.white, 27);
    assert.ok(Number.isFinite(counts.fetchedAt), 'fetchedAt を付ける');
});

test('人数集計: RPC が理由を問わず使えなければ従来の territory_users 集計へ戻る', async () => {
    const fallbackCalls = [];
    const originalFetch = global.fetch;
    global.fetch = async (url, request) => {
        fallbackCalls.push({ url: String(url), method: request && request.method });
        const team = /team=eq\.(black|white)/.exec(String(url));
        return { ok: true, status: 200, headers: headerBag(`0-0/${team && team[1] === 'white' ? 32 : 30}`) };
    };

    try {
        for (const rpc of [
            async () => ({ data: null, error: { message: 'function not found' } }),
            async () => { throw new Error('network down'); },
            undefined
        ]) {
            const manager = createManager(rpc ? { rpc } : {});
            const counts = await manager.fetchUserTeamCounts();
            assert.deepEqual({ black: counts.black, white: counts.white }, { black: 30, white: 32 },
                'RPC が使えない環境は territory_users の総人数');
        }
    } finally {
        global.fetch = originalFetch;
    }

    assert.equal(fallbackCalls.length, 6, 'その環境だけ HEAD で2回ずつ数える');
    fallbackCalls.forEach((call) => {
        assert.ok(call.url.startsWith(`${SUPABASE_URL}/rest/v1/territory_users`));
        assert.equal(call.method, 'HEAD');
    });
});

test('人数集計: RPC の戻り値が壊れていれば従来の集計へ戻る（それも取れなければ null）', async () => {
    for (const data of [null, [], {}, [{ black: 'x', white: 3 }], [{ black: -1, white: 3 }]]) {
        const manager = createManager({ rpc: async () => ({ data, error: null }) });
        const originalFetch = global.fetch;
        global.fetch = async () => { throw new Error('should not fetch'); };
        try {
            const counts = await manager.fetchUserTeamCounts();
            assert.equal(counts, null, `壊れた戻り値: ${JSON.stringify(data)}`);
        } finally {
            global.fetch = originalFetch;
        }
    }
});

test('人数集計: オフラインなら RPC も通信もしない', async () => {
    let rpcCalls = 0;
    let fetches = 0;
    const originalFetch = global.fetch;
    global.fetch = async () => { fetches += 1; throw new Error('should not fetch'); };
    // Node 21+ は global.navigator が getter のみで代入が無視されるため defineProperty で差し替える
    const originalDescriptor = Object.getOwnPropertyDescriptor(global, 'navigator');
    Object.defineProperty(global, 'navigator', { value: { onLine: false }, configurable: true, writable: true });

    try {
        const manager = createManager({ rpc: async () => { rpcCalls += 1; return { data: [{ black: 1, white: 1 }], error: null }; } });
        assert.equal(await manager.fetchUserTeamCounts(), null);
    } finally {
        global.fetch = originalFetch;
        if (originalDescriptor) Object.defineProperty(global, 'navigator', originalDescriptor);
        else delete global.navigator;
    }

    assert.equal(rpcCalls, 0);
    assert.equal(fetches, 0);
});

test('人数集計: クライアント未初期化は null', async () => {
    const manager = Object.create(SupabaseManager.prototype);
    manager.client = null;
    assert.equal(await manager.fetchUserTeamCounts(), null);
});

test('人数集計: ソースは RPC を先に試す順序になっている', () => {
    const body = SUPABASE_SOURCE.match(/async fetchUserTeamCounts\(\) \{[\s\S]*?\n    \}/)[0];
    const rpcIndex = body.indexOf('fetchHumanUserTeamCounts(');
    const fallbackIndex = body.indexOf('fetchUserTeamCount(');
    assert.ok(rpcIndex >= 0, 'RPC を呼ぶ');
    assert.ok(fallbackIndex > rpcIndex, 'RPC のあとに従来の集計へフォールバックする');
});

/* ------------------------------------------------------------------ *
 * 3. 画面側は「人数」だけが変わり、ランキング表示は変わらない
 * ------------------------------------------------------------------ */

test('戦況詳細: fetchUserTeamCounts の結果をそのまま登録人数として描画する', () => {
    const battle = read('app-battle.js');
    assert.match(battle, /fetchUserTeamCounts/, '変更なしで AI 除外後の人数を受け取る');
    assert.match(battle, /registeredBlack|battle-detail-players-black/);
});

test('ランキング: AIウォーカーは週間・累計ランキングの取得から除外しない', () => {
    const stats = read('stats.js');
    assert.doesNotMatch(stats, /ai_walker_roster/, 'ランキング側は名簿を参照しない（AIも表示）');
    assert.doesNotMatch(SUPABASE_SOURCE, /from\('territory_weekly_rankings'\)[\s\S]{0,200}ai_walker_roster/);
});
