-- ==========================================================
-- TERRITORY WALK - ai_walkers.sql
-- サーバー側（Supabase pg_cron）で動く「AIウォーカー」
--
--   ・週ごとに別人の顔ぶれ：週ID（例 '2026-W50'）ごとに
--     black 3〜5人・white 3〜5人を発行し、その週の間は同じIDが歩き続ける
--   ・各ウォーカーは UUID（既存の実ユーザーと同じ形式・衝突しない）と
--     '[称号] UUID' 形式のニックネームを持つ（称号はアプリの実績称号から）
--   ・1時間ごとに全員が同じ確率で動くのではなく、ウォーカーごとに
--     目標マス数（早い人 250〜350 / 普通 100〜180 / 少なめ 20〜60）と
--     活動時間帯（8〜16時間の窓）を持たせ、1週間で自然なバラつきを出す
--   ・出発点は日本の主要14都市エリアのランダムな1点だけ
--   ・塗るのは「今週まだ誰も塗っていない空白のマス」だけ。
--     すでに塗られているマス（実プレイヤー・AI のどちらでも）は
--     上書きせずにスキップし、次の空きマスを探して塗る
--     → 本物のプレイヤーが塗ったマスは絶対に消えない
--   ・塗れた分を territory_weekly_rankings（週間ランキング・SEASON RESULT）と
--     territory_users（累計ランキング）へ加算する。
--     週ごとにIDが変わるので1体あたりの累計は最大でも数百マスに収まり、
--     本物のプレイヤーの順位を長期的に荒らさない
--   ・名簿（ai_walker_roster）は過去の週も消さずに残す。AIウォーカーの user_id を
--     いつまでも識別できるようにするため（週10人前後×年52週＝年間数百行）。
--   ・「今週の戦況詳細」のチーム登録人数と新規ユーザーの均等配属は、
--     public.get_human_user_team_counts()（下記）で AI を除いた実プレイヤーだけを数える。
--     週間ランキング・累計ランキングへの AI の表示は従来どおり続ける。
--
-- 実行方法:
--   Supabase ダッシュボード（プロジェクト xxzmrdfroqeflfgszgls）
--     → SQL Editor → New query → このファイル全文を貼り付けて Run。
--   pg_cron が未導入なら Database → Extensions で pg_cron を有効にしてから実行する。
--   何度実行してもジョブは増えない（冪等）。
-- ==========================================================


-- ----------------------------------------------------------
-- 0. pg_cron（1時間ごとのタイマー）
-- ----------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_cron;


-- ----------------------------------------------------------
-- 1. 週ID（アプリと同じ JST・月曜はじまり 'YYYY-Www'）
--    weekly_maintenance.sql と同じ定義。未実行の環境でもこのファイルだけで動くよう
--    ここでも定義する（同名・同内容なので、先に weekly_maintenance.sql を
--    実行済みでも上書きされるだけで害はない）。
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.iso_week_id(ts TIMESTAMP WITH TIME ZONE DEFAULT now())
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT to_char(ts AT TIME ZONE 'Asia/Tokyo', 'IYYY-"W"IW');
$$;


-- ----------------------------------------------------------
-- 2. マスID（app の grid.js getMeshId() と同じ 'tile_{latIdx}_{lngIdx}'）
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_walker_tile_id(lat_idx INTEGER, lng_idx INTEGER)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT 'tile_' || lat_idx::TEXT || '_' || lng_idx::TEXT;
$$;


-- ----------------------------------------------------------
-- 3. 週ごとのAIウォーカー名簿
--    週の初回実行時に1回だけ作り、その週の間は同じ user_id が歩き続ける。
--    過去の週の行も消さない（AIの user_id を永続的に識別するため）。
--    クライアント（anon / authenticated）からは読めない（RLS＋権限剥奪）。
-- ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_walker_roster (
    week_id      TEXT NOT NULL,
    user_id      TEXT NOT NULL,                       -- UUID（実ユーザーと同じ形式）
    nickname     TEXT NOT NULL,                       -- '[称号] UUID'
    team         TEXT NOT NULL CHECK (team IN ('white', 'black')),
    pace         TEXT NOT NULL CHECK (pace IN ('fast', 'normal', 'light')),
    weekly_goal  INTEGER NOT NULL,                    -- この週に狙うマス数
    active_start INTEGER NOT NULL CHECK (active_start BETWEEN 0 AND 23),  -- 活動開始（JST 時）
    active_hours INTEGER NOT NULL CHECK (active_hours BETWEEN 6 AND 20),  -- 1日の活動時間
    created_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    PRIMARY KEY (week_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_walker_roster_week_team
    ON public.ai_walker_roster (week_id, team);

ALTER TABLE public.ai_walker_roster ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ai walkers are private" ON public.ai_walker_roster;
REVOKE ALL ON TABLE public.ai_walker_roster FROM public, anon, authenticated;


-- ----------------------------------------------------------
-- 3.5 実プレイヤーのチーム人数（AIウォーカーを除く）
--     「今週の戦況詳細」の登録人数と、新規ユーザーの均等配属が使う。
--     名簿（ai_walker_roster）は RLS＋権限剥奪で client から直接読めないため、
--     人数だけを SECURITY DEFINER の関数で返す（territory_users の行そのものは渡さない）。
--     戻り値は1行: black / white（該当0人でも 0 を返す）。
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_human_user_team_counts()
RETURNS TABLE (black BIGINT, white BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        count(*) FILTER (WHERE u.team = 'black')::BIGINT AS black,
        count(*) FILTER (WHERE u.team = 'white')::BIGINT AS white
      FROM public.territory_users u
     WHERE NOT EXISTS (
           SELECT 1
             FROM public.ai_walker_roster r
            WHERE r.user_id = u.user_id
     );
$$;

REVOKE ALL ON FUNCTION public.get_human_user_team_counts() FROM public;
GRANT EXECUTE ON FUNCTION public.get_human_user_team_counts() TO anon, authenticated;

-- PostgREST のスキーマキャッシュを更新して、作成直後から rpc で呼べるようにする
NOTIFY pgrst, 'reload schema';


-- ----------------------------------------------------------
-- 4. 名簿づくり（週に1回だけ）
--    ・人数: black 3〜5人 / white 3〜5人（毎週ランダム）
--    ・1チームの週合計は人数に応じて 500〜740 マス前後、
--      黒白の差は ±6% 以内に収める（毎週どちらが上かはランダム）
--    ・1人の中身: 早い人 250〜350 / 普通 100〜180 / 少なめ 20〜60
--    ・活動時間帯: 開始時刻 0〜23時・長さ 8〜16時間（毎時どのくらい歩くかの重み）
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ensure_ai_walker_roster(p_week_id TEXT DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    -- 1人あたりの目標マス数の帯
    GOAL_FAST_MIN   CONSTANT INTEGER := 250;
    GOAL_FAST_MAX   CONSTANT INTEGER := 350;
    GOAL_NORMAL_MIN CONSTANT INTEGER := 100;
    GOAL_NORMAL_MAX CONSTANT INTEGER := 180;
    GOAL_LIGHT_MIN  CONSTANT INTEGER := 20;
    GOAL_LIGHT_MAX  CONSTANT INTEGER := 60;
    -- 名簿に付ける称号（アプリの実績称号と同じ並び）
    TITLES CONSTANT TEXT[] := ARRAY[
        '初陣', '散歩ビギナー', '初級散歩人', 'お散歩ルーキー', '街の探索者',
        'エリアウォーカー', '街の開拓者', '常連開拓者', 'リピーター', '週間ウォーカー'
    ];

    v_week      TEXT;
    v_existing  INTEGER;
    v_nb        INTEGER;
    v_nw        INTEGER;
    v_total     DOUBLE PRECISION;   -- 1チームあたりの週合計の目安
    v_delta     DOUBLE PRECISION;   -- 黒白の差（±0.06）
    v_team      TEXT;
    v_n         INTEGER;            -- そのチームの人数
    v_share     DOUBLE PRECISION;   -- そのチームに割り当てる比率
    v_target    INTEGER;            -- そのチームの週合計
    v_k         INTEGER;            -- 早い人以外の人数
    v_kl        INTEGER;            -- そのうち「少なめ」の人数
    v_kn        INTEGER;            -- そのうち「普通」の人数
    v_rest_lo   INTEGER;            -- 早い人以外の合計の下限・上限
    v_rest_hi   INTEGER;
    v_fast_lo   INTEGER;
    v_fast_hi   INTEGER;
    v_fast      INTEGER;
    v_remaining INTEGER;
    v_los       INTEGER[];
    v_his       INTEGER[];
    v_lo_sum    INTEGER;
    v_hi_sum    INTEGER;
    v_lo        INTEGER;
    v_hi        INTEGER;
    v_goal      INTEGER;
    v_pace      TEXT;
    v_i         INTEGER;
    v_j         INTEGER;
    v_uid       TEXT;
    v_title     TEXT;
    v_start     INTEGER;
    v_hours     INTEGER;
    v_inserted  INTEGER := 0;
    v_count     INTEGER;
BEGIN
    v_week := COALESCE(NULLIF(btrim(p_week_id), ''), public.iso_week_id(now()));

    -- その週の名簿がもうあるなら何もしない（週の途中でIDが増えない）
    SELECT count(*) INTO v_existing FROM public.ai_walker_roster WHERE week_id = v_week;
    IF v_existing > 0 THEN
        RETURN v_existing;
    END IF;

    -- 過去の週の名簿は消さない。AIウォーカーの user_id を後からも識別できるようにするため
    -- （get_human_user_team_counts() がこの名簿で AI を除外している。
    --   消すと、累計ランキングに残った過去のAIが実プレイヤーとして数えられてしまう）。

    v_nb := 3 + floor(random() * 3)::INTEGER;      -- black 3〜5人
    v_nw := 3 + floor(random() * 3)::INTEGER;      -- white 3〜5人

    -- 1チームの週合計: 人数が多いチームほど多い。
    --   3人どうし ≒520マス / 4人どうし ≒560マス / 5人どうし ≒600マス
    v_total := (520.0 + 40.0 * (v_nb + v_nw - 6)) * (0.95 + random() * 0.10);

    -- 黒白の差は ±6% 以内。どちらが上かは毎週ランダムに決まる
    v_delta := random() * 0.12 - 0.06;

    FOREACH v_team IN ARRAY ARRAY['black', 'white']::TEXT[] LOOP
        v_n := CASE WHEN v_team = 'black' THEN v_nb ELSE v_nw END;
        v_share := CASE WHEN v_team = 'black' THEN 1.0 + v_delta / 2.0 ELSE 1.0 - v_delta / 2.0 END;

        -- 早い人1人＋残り（普通／少なめ）
        v_k  := v_n - 1;
        v_kl := 1 + floor(random() * GREATEST(1, LEAST(2, v_k - 1)))::INTEGER;
        v_kl := LEAST(v_kl, v_k - 1);            -- 普通の人は最低1人
        v_kn := v_k - v_kl;

        v_rest_lo := GOAL_NORMAL_MIN * v_kn + GOAL_LIGHT_MIN * v_kl;
        v_rest_hi := GOAL_NORMAL_MAX * v_kn + GOAL_LIGHT_MAX * v_kl;

        -- このチームの週合計（実現できる範囲に収める）
        v_target := round(v_total * v_share)::INTEGER;
        v_target := GREATEST(GOAL_FAST_MIN + v_rest_lo, LEAST(GOAL_FAST_MAX + v_rest_hi, v_target));

        -- 早い人の目標（残りが帯に収まる範囲で）
        v_fast_lo := GREATEST(GOAL_FAST_MIN, v_target - v_rest_hi);
        v_fast_hi := LEAST(GOAL_FAST_MAX, v_target - v_rest_lo);
        v_fast := v_fast_lo + floor(random() * (v_fast_hi - v_fast_lo + 1))::INTEGER;

        -- 残りを「少なめ」「普通」の帯で配分する（順番は交互に混ぜる）
        v_los := ARRAY[]::INTEGER[];
        v_his := ARRAY[]::INTEGER[];
        FOR v_i IN 1..v_k LOOP
            IF (v_i % 2) = 1 AND v_kl > 0 THEN
                v_los := v_los || GOAL_LIGHT_MIN;
                v_his := v_his || GOAL_LIGHT_MAX;
                v_kl := v_kl - 1;
            ELSE
                v_los := v_los || GOAL_NORMAL_MIN;
                v_his := v_his || GOAL_NORMAL_MAX;
            END IF;
        END LOOP;

        v_remaining := v_target - v_fast;

        -- 早い人を1行
        v_uid   := gen_random_uuid()::TEXT;
        v_title := TITLES[1 + floor(random() * array_length(TITLES, 1))::INTEGER];
        v_start := floor(random() * 24)::INTEGER;
        v_hours := 8 + floor(random() * 9)::INTEGER;   -- 8〜16時間

        INSERT INTO public.ai_walker_roster
            (week_id, user_id, nickname, team, pace, weekly_goal, active_start, active_hours)
        VALUES
            (v_week, v_uid, '[' || v_title || '] ' || v_uid, v_team, 'fast',
             v_fast, v_start, v_hours);
        v_inserted := v_inserted + 1;

        -- 残りの人たち
        FOR v_i IN 1..v_k LOOP
            v_lo_sum := 0;
            v_hi_sum := 0;
            FOR v_j IN v_i..v_k LOOP
                v_lo_sum := v_lo_sum + v_los[v_j];
                v_hi_sum := v_hi_sum + v_his[v_j];
            END LOOP;

            -- 残り全員が帯に収まるように、この人の値を絞る
            v_lo := GREATEST(v_los[v_i], v_remaining - (v_hi_sum - v_his[v_i]));
            v_hi := LEAST(v_his[v_i], v_remaining - (v_lo_sum - v_los[v_i]));

            IF v_hi < v_lo THEN
                v_hi := v_lo;
            END IF;

            v_goal := v_lo + floor(random() * (v_hi - v_lo + 1))::INTEGER;
            v_remaining := v_remaining - v_goal;

            v_pace := CASE
                WHEN v_los[v_i] = GOAL_LIGHT_MIN THEN 'light'
                ELSE 'normal'
            END;

            v_uid   := gen_random_uuid()::TEXT;
            v_title := TITLES[1 + floor(random() * array_length(TITLES, 1))::INTEGER];
            v_start := floor(random() * 24)::INTEGER;
            v_hours := 8 + floor(random() * 9)::INTEGER;

            INSERT INTO public.ai_walker_roster
                (week_id, user_id, nickname, team, pace, weekly_goal, active_start, active_hours)
            VALUES
                (v_week, v_uid, '[' || v_title || '] ' || v_uid, v_team, v_pace,
                 v_goal, v_start, v_hours);
            v_inserted := v_inserted + 1;
        END LOOP;
    END LOOP;

    SELECT count(*) INTO v_count FROM public.ai_walker_roster WHERE week_id = v_week;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_ai_walker_roster(TEXT) FROM public, anon, authenticated;


-- ----------------------------------------------------------
-- 5. AIウォーカー本体
--    戻り値: この回に塗ったマスの枚数
--
--    グリッドは grid.js と完全に同じ式:
--      lat_idx = floor(lat / 0.0009)
--      lng_idx = floor(lng / (0.0009 / cos(35°)))
--      tile_id = 'tile_' || lat_idx || '_' || lng_idx
--      week_id = JST の ISO 週（月曜はじまり）
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_ai_walkers()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    -- grid.js と同じ 100m メッシュ定数（緯度 35 度基準）
    LAT_GRID     CONSTANT DOUBLE PRECISION := 0.0009;
    LNG_GRID     CONSTANT DOUBLE PRECISION := 0.0009 / cos(radians(35.0));
    -- 1マス塗るあたりの試行回数の安全上限。
    -- 空きマスが尽きた週でも無限ループしないための歯止め。
    MAX_TRIES_PER_TILE CONSTANT INTEGER := 20;
    -- 1時間に歩けるマス数の上限（目標の取りこぼしや暴走を防ぐ）
    TILES_PER_HOUR_MAX CONSTANT INTEGER := 8;

    v_week_id  TEXT;
    v_hour     INTEGER;
    v_walker   RECORD;
    v_target   INTEGER;
    v_placed   INTEGER;
    v_attempts INTEGER;
    v_lat_idx  INTEGER;
    v_lng_idx  INTEGER;
    v_lat      DOUBLE PRECISION;
    v_lng      DOUBLE PRECISION;
    v_radius   DOUBLE PRECISION;
    v_r        DOUBLE PRECISION;
    v_theta    DOUBLE PRECISION;
    v_rate     DOUBLE PRECISION;
    v_inserted INTEGER;          -- 直前に INSERT できた行数（0=既に塗られていた / 1=空きマスだった）
    v_total    INTEGER := 0;
BEGIN
    v_week_id := public.iso_week_id(now());   -- 例: '2026-W47'

    -- その週の名簿がまだ無ければ作る（週明け最初の実行で自動発行）
    PERFORM public.ensure_ai_walker_roster(v_week_id);

    -- いま（JST）の時刻。ウォーカーごとの活動時間帯の判定に使う
    v_hour := EXTRACT(HOUR FROM (now() AT TIME ZONE 'Asia/Tokyo'))::INTEGER;

    FOR v_walker IN
        SELECT user_id, nickname, team, pace, weekly_goal, active_start, active_hours
          FROM public.ai_walker_roster
         WHERE week_id = v_week_id
         ORDER BY user_id
    LOOP
        -- 活動時間帯の外にいるウォーカーはこの時間は歩かない（生活時間のバラつき）
        IF ((v_hour - v_walker.active_start + 24) % 24) >= v_walker.active_hours THEN
            CONTINUE;
        END IF;

        -- この1時間に歩くマス数 = 週の目標 ÷ (7日 × 活動時間)。
        -- 端数は確率で切り上げるので、週の合計は目標に近づく。
        v_rate   := v_walker.weekly_goal::DOUBLE PRECISION / (7.0 * v_walker.active_hours);
        v_target := floor(v_rate)::INTEGER;
        IF random() < (v_rate - floor(v_rate)) THEN
            v_target := v_target + 1;
        END IF;
        v_target := LEAST(v_target, TILES_PER_HOUR_MAX);

        IF v_target <= 0 THEN
            CONTINUE;
        END IF;

        v_placed   := 0;
        v_attempts := 0;
        v_lat_idx  := NULL;   -- NULL = 新しい散歩の出発点を決める

        -- 安全上限: 目標枚数 × 20 回まで試して、塗れた分だけで終わる
        WHILE v_placed < v_target AND v_attempts < v_target * MAX_TRIES_PER_TILE LOOP
            v_attempts := v_attempts + 1;

            IF v_lat_idx IS NULL THEN
                -- 出発点は「主要14都市エリアのランダムな1点」だけ。
                SELECT c.lat::DOUBLE PRECISION,
                       c.lng::DOUBLE PRECISION,
                       c.radius::DOUBLE PRECISION
                  INTO v_lat, v_lng, v_radius
                  FROM (VALUES
                      --   都市名          緯度      経度       散歩半径(m)
                      ('東京・東京駅',   35.6812,  139.7671,  1500.0),
                      ('東京・新宿',     35.6896,  139.7006,  1200.0),
                      ('東京・渋谷',     35.6580,  139.7016,  1000.0),
                      ('東京・池袋',     35.7295,  139.7109,  1000.0),
                      ('大阪・梅田',     34.7025,  135.4959,  1200.0),
                      ('大阪・難波',     34.6653,  135.5022,  1000.0),
                      ('大阪・天王寺',   34.6464,  135.5136,   800.0),
                      ('京都・四条',     35.0037,  135.7681,  1000.0),
                      ('名古屋・栄',     35.1681,  136.9066,  1200.0),
                      ('福岡・博多',     33.5898,  130.4207,  1000.0),
                      ('札幌・大通',     43.0606,  141.3540,  1000.0),
                      ('横浜',           35.4657,  139.6221,  1200.0),
                      ('神戸・三宮',     34.6946,  135.1955,   900.0),
                      ('仙台',           38.2601,  140.8819,   900.0)
                  ) AS c(name, lat, lng, radius)
                 ORDER BY random()
                 LIMIT 1;

                -- 円盤内のランダムな1点（中心に偏らないよう半径を sqrt）
                v_r     := v_radius * sqrt(random());
                v_theta := 2 * pi() * random();
                v_lat   := v_lat + (v_r * cos(v_theta)) / 111320.0;
                v_lng   := v_lng + (v_r * sin(v_theta)) / (111320.0 * cos(radians(v_lat)));

                v_lat_idx := floor(v_lat / LAT_GRID)::INTEGER;
                v_lng_idx := floor(v_lng / LNG_GRID)::INTEGER;
            ELSE
                -- ランダムウォーク: 東西南北のどれかへ1マス
                IF random() < 0.5 THEN
                    v_lat_idx := v_lat_idx + (CASE WHEN random() < 0.5 THEN 1 ELSE -1 END);
                ELSE
                    v_lng_idx := v_lng_idx + (CASE WHEN random() < 0.5 THEN 1 ELSE -1 END);
                END IF;
            END IF;

            -- 今週まだ誰も塗っていない空白マスにだけ塗る。
            -- すでに塗られているマス（実プレイヤー・AI のどちらでも）は
            -- 上書きせずに DO NOTHING で見送り、次の空きマスを探して歩き続ける。
            INSERT INTO public.territory_tiles (tile_id, week_id, team, lat_idx, lng_idx, updated_at)
            VALUES (
                public.ai_walker_tile_id(v_lat_idx, v_lng_idx),
                v_week_id,
                v_walker.team,
                v_lat_idx,
                v_lng_idx,
                now()
            )
            ON CONFLICT (tile_id, week_id) DO NOTHING;

            -- DO NOTHING で見送ったときは 0 行。上書きは一切していない
            GET DIAGNOSTICS v_inserted = ROW_COUNT;

            IF v_inserted > 0 THEN
                -- 空きマスだった → 塗れた
                v_placed := v_placed + 1;
                v_total  := v_total + 1;
            ELSE
                -- すでに塗られていた → 上書きせずスキップ。
                -- 同じ場所で足踏みしないよう、半分の確率で別の街へ移る
                IF random() < 0.5 THEN
                    v_lat_idx := NULL;
                END IF;
            END IF;

            -- ときどき散歩を切り上げて、別の街へ移る
            IF random() < 0.12 THEN
                v_lat_idx := NULL;
            END IF;
        END LOOP;

        -- 今回塗れた分をランキング・累計へ加算する（塗れた人がいない時間は何もしない）
        IF v_placed > 0 THEN
            -- 週間ランキング（SEASON RESULT もこの表から集計される）
            INSERT INTO public.territory_weekly_rankings
                (week_id, user_id, nickname, team, tiles_count, reclaimed_count, updated_at)
            VALUES
                (v_week_id, v_walker.user_id, v_walker.nickname, v_walker.team, v_placed, 0, now())
            ON CONFLICT (week_id, user_id) DO UPDATE
                SET tiles_count    = public.territory_weekly_rankings.tiles_count + EXCLUDED.tiles_count,
                    nickname       = EXCLUDED.nickname,
                    team           = EXCLUDED.team,
                    updated_at     = now();
            -- 累計ランキング
            INSERT INTO public.territory_users
                (user_id, nickname, team, lifetime_tiles, lifetime_reclaimed, updated_at)
            VALUES
                (v_walker.user_id, v_walker.nickname, v_walker.team, v_placed, 0, now())
            ON CONFLICT (user_id) DO UPDATE
                SET lifetime_tiles = public.territory_users.lifetime_tiles + EXCLUDED.lifetime_tiles,
                    nickname       = EXCLUDED.nickname,
                    team           = EXCLUDED.team,
                    updated_at     = now();
        END IF;
    END LOOP;

    RETURN v_total;
END;
$$;

-- クライアント（anon / authenticated）からは実行できない。
-- pg_cron はジョブ作成者（postgres）として動くので、この剥奪で問題ない。
REVOKE ALL ON FUNCTION public.run_ai_walkers() FROM public, anon, authenticated;


-- ----------------------------------------------------------
-- 6. 1時間ごとのジョブ登録（冪等: 同じ名前があれば外してから貼り直す）
--    '0 * * * *' は「毎時0分」。1時間周期なのでタイムゾーンは影響しない。
-- ----------------------------------------------------------
SELECT cron.unschedule(jobid)
FROM cron.job
WHERE jobname IN ('ai-walkers-hourly', 'ai-walkers');

SELECT cron.schedule(
    'ai-walkers-hourly',
    '0 * * * *',
    $$SELECT public.run_ai_walkers();$$
);


-- ----------------------------------------------------------
-- 7. 手元で試す / 確認する（コピペ用）
--
--   -- (a) 1回だけ実行する（戻り値＝今回塗った枚数）
--   SELECT public.run_ai_walkers();
--
--   -- (b) 今週のAIウォーカー名簿（人数・目標・活動時間帯）
--   SELECT team, count(*) AS walkers, sum(weekly_goal) AS week_target
--     FROM public.ai_walker_roster
--    WHERE week_id = public.iso_week_id()
--    GROUP BY team ORDER BY team;
--
--   SELECT user_id, nickname, team, pace, weekly_goal, active_start, active_hours
--     FROM public.ai_walker_roster
--    WHERE week_id = public.iso_week_id()
--    ORDER BY team, weekly_goal DESC;
--
--   -- (c) 今週の週間ランキングに載っているか（tiles_count がその週の歩いた数）
--   SELECT user_id, nickname, team, tiles_count, updated_at
--     FROM public.territory_weekly_rankings
--    WHERE week_id = public.iso_week_id()
--    ORDER BY tiles_count DESC
--    LIMIT 20;
--
--   -- (d) 累計ランキングに載っているか
--   SELECT user_id, nickname, team, lifetime_tiles
--     FROM public.territory_users
--    WHERE user_id IN (SELECT user_id FROM public.ai_walker_roster WHERE week_id = public.iso_week_id())
--    ORDER BY lifetime_tiles DESC;
--
--   -- (e) 実際に塗られたマスの確認（新しい順。tile_id が 'tile_39000_135000' 形式か）
--   SELECT tile_id, week_id, team, lat_idx, lng_idx, updated_at
--     FROM public.territory_tiles
--    WHERE week_id = public.iso_week_id()
--    ORDER BY updated_at DESC
--    LIMIT 20;
--
--   -- (e2) 実プレイヤーだけのチーム人数（AIウォーカーを除く。今週のAIが black 4 / white 5 なら
--   --       territory_users の 30 / 32 に対して 26 / 27 が返る）
--   SELECT * FROM public.get_human_user_team_counts();
--
--   -- (f) ジョブが登録されたか
--   SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'ai-walkers-hourly';
--
--   -- (g) 実行履歴（status = 'succeeded' ならOK。failed なら message を見る）
--   SELECT jobid, runid, status, return_message, start_time, end_time
--     FROM cron.job_run_details
--    ORDER BY start_time DESC
--    LIMIT 10;
--
--   -- (h) ジョブを止めたいとき
--   -- SELECT cron.unschedule('ai-walkers-hourly');
--
-- 代替手順（pg_cron が使えない環境）:
--   外部の定時実行（GitHub Actions の schedule 等）から service_role キーで
--     POST {SUPABASE_URL}/rest/v1/rpc/run_ai_walkers
--   を叩く。anon キーでは実行できない（実行権限を剥奪済み）。
-- ----------------------------------------------------------
