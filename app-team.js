/**
 * TERRITORY WALK - app-team.js
 * 週替わりチーム配属（毎週月曜0時 JST に black / white を引き直す）と、その通知。
 *
 * これまでは初回起動時に決めたチームが、そのまま永久に固定されていた。
 * シーズン（ISO週・月曜はじまり）が変わるたびに陣営を引き直し、
 * 「先週の結果表」と「新シーズンの配属通知」が重ならない順番で出す。
 *
 * 読み込み順は index.html の <script> 順（… app-battle → app-team → app-actions …）。
 */

/** 「いまのチームは何週の配属か」を控えるキー（ISO週 'YYYY-Www'・月曜はじまり JST） */
const TEAM_WEEK_STORAGE_KEY = 'player_team_week';

/**
 * 週明けの配属通知を「まだ見せていない」あいだ控えるキー。
 * 結果表が開いたままアプリを閉じても、次の起動で一度は知らせられるようにする。
 */
const TEAM_RESET_NOTICE_KEY = 'tw_team_reset_notice';

/** 'black' / 'white' だけをチームとして認める */
function isTeamId(value) {
    return value === 'black' || value === 'white';
}

/**
 * 週替わりチーム配属の判定（純粋関数・DOM/通信/保存に触らない）。
 *
 *   ・player_team が無い / 不正 → 初回配属（呼び出し側が decideInitialTeam で決める）
 *   ・player_team_week が無い（旧版からの更新・引き継ぎ直後）→ いまのチームを今週の配属として引き継ぐ
 *   ・同じ週 → 何もしない
 *   ・週が変わった → 50/50 のコイン投げで引き直す
 *
 * 「人数の少ない方へ寄せる」バランス配分は初回配属だけに使う（理由は applyWeeklyTeamReset のコメント）。
 * 前週と同じチームになることもあり、それは仕様。
 *
 * @param {{storedTeam?:string|null, storedWeek?:string|null, currentWeek?:string|null, random?:function():number}} input
 * @returns {{team:string|null, week:string|null, changed:boolean, adopted:boolean, previousWeek:string|null}}
 */
function resolveWeeklyTeamAssignment(input = {}) {
    const storedTeam = input.storedTeam;
    const storedWeek = input.storedWeek || null;
    const currentWeek = input.currentWeek || null;
    const random = typeof input.random === 'function' ? input.random : Math.random;

    if (!isTeamId(storedTeam)) {
        return { team: null, week: currentWeek, changed: false, adopted: false, previousWeek: null };
    }
    // 週が決められない（計算できない）環境では、チームを動かさない
    if (!currentWeek) {
        return { team: storedTeam, week: storedWeek, changed: false, adopted: false, previousWeek: null };
    }
    if (!storedWeek) {
        return { team: storedTeam, week: currentWeek, changed: false, adopted: true, previousWeek: null };
    }
    if (storedWeek === currentWeek) {
        return { team: storedTeam, week: currentWeek, changed: false, adopted: false, previousWeek: null };
    }

    const drawn = random() < 0.5 ? 'white' : 'black';
    return { team: drawn, week: currentWeek, changed: true, adopted: false, previousWeek: storedWeek };
}

class TerritoryWalkAppTeam extends TerritoryWalkAppBattle {
    /**
     * いまの ISO 週（JST・月曜はじまり）。タイル・ランキングの週と同じ計算に揃える。
     * supabase.js が読まれていない環境では同じ計算の純粋関数へフォールバックする。
     * @returns {string|null}
     */
    currentTeamWeekId() {
        try {
            if (this.supabaseManager && typeof this.supabaseManager.getCurrentWeekId === 'function') {
                return this.supabaseManager.getCurrentWeekId();
            }
            if (typeof computeIsoWeekId === 'function') return computeIsoWeekId(new Date());
        } catch (e) {
            console.warn('[Team] Week id unavailable:', e);
        }
        return null;
    }

    /**
     * 「このチームは何週の配属か」だけを控える（チームは変えない）。
     * @param {string|null} weekId
     * @returns {boolean} 控えられたか
     */
    stampTeamWeek(weekId) {
        try {
            if (weekId) localStorage.setItem(TEAM_WEEK_STORAGE_KEY, String(weekId));
            else localStorage.removeItem(TEAM_WEEK_STORAGE_KEY);
            return true;
        } catch (e) {
            return false;
        }
    }

    /**
     * 陣営を切り替えて画面・端末保存・サーバーへ反映する（週明けの抽選・手動SWAP・デバッグで共用）。
     * @param {'black'|'white'} team
     * @param {{week?:string|null}} [options] 配属週（渡されたときだけ控えを更新）
     * @returns {boolean} 切り替えたか
     */
    setTeam(team, options = {}) {
        if (!isTeamId(team)) return false;
        this.currentTeam = team;
        try {
            localStorage.setItem('player_team', team);
        } catch (e) { /* 保存できない環境でも表示は続ける */ }
        if (options.week) this.stampTeamWeek(options.week);

        this.applyTheme();
        this.updateTeamStatusUI();
        this.persistIdentity();
        // territory_users.team も新しい陣営へ（次のタイル送信を待たずに反映）
        if (this.statsManager && typeof this.statsManager.syncUserProfileImmediate === 'function') {
            try {
                Promise.resolve(this.statsManager.syncUserProfileImmediate()).catch(() => {});
            } catch (e) { /* 同期できなくても進行は止めない */ }
        }
        if (this.gridManager && typeof this.gridManager.redrawTiles === 'function') {
            this.gridManager.redrawTiles();
        }
        if (typeof this.updateScoreUI === 'function') this.updateScoreUI();
        return true;
    }

    /**
     * 週明けの処理を、モーダルが重ならない順番でまとめて行う。
     * 起動直後・フォアグラウンド復帰・月曜0時のカウントダウンから呼ぶ。
     *   1) チームの抽選し直し（先に済ませ、新しい週を自分の色で始める）
     *   2) 先週の結果表（出したなら、閉じたあとに新シーズン通知を出す）
     * @returns {Promise<void>}
     */
    async handleWeekChange() {
        try {
            this.applyWeeklyTeamReset();
        } catch (e) {
            console.warn('[Team] Weekly reset skipped:', e);
        }

        let willShowResult = false;
        try {
            willShowResult = await this.checkWeeklyResetResult();
        } catch (e) {
            console.warn('[Team] Weekly result check failed:', e);
        }

        // 結果表を出さない（または既に見た）ときは、待たせていた新シーズン通知をすぐ出す
        if (!willShowResult) this.flushTeamResetNotice();
    }

    /**
     * 週が変わっていればチームを引き直す（月曜0時 JST）。
     *
     * ■ 抽選ルール
     *   ・週が変わった端末は、その場で 50/50 のコイン投げで黒・白を引き直す。
     *   ・前週と同じチームになることもある（コイン投げなので半分はそうなる）。
     *   ・?team= の URL 指定は初回配属だけに効く（毎週の抽選では無視する）。
     *   ・配属週は localStorage の player_team_week に控える。同じ週では何度呼んでも抽選しない。
     *
     * ■ なぜ「人数の少ない方へ」のバランス配分を週明けに使わないか
     *   territory_users は累計の登録者なので、辞めた端末・休眠端末も同じチームのまま残る。
     *   少数のアクティブ勢を、休眠勢の少ない側へ全員寄せてしまう（片側に固定される）ことが起きる。
     *   また月曜0時はみんなが一斉に開くため、更新前の古い人数を見た端末が同じ側へ殺到しやすい。
     *   さらに通信できないと配属が決まらず、オフライン起動でチームが空になる。
     *   コイン投げなら、偏りも通信も待ち時間もなく、どの端末でも同じルールで決まる。
     *   （初回配属のバランス配分は、その瞬間だけの調整として残している）
     *
     * @returns {{changed:boolean, team:string|null, previousTeam:string|null, week:string|null}}
     */
    applyWeeklyTeamReset() {
        const week = typeof this.currentTeamWeekId === 'function' ? this.currentTeamWeekId() : null;
        const storage = (typeof localStorage !== 'undefined') ? localStorage : null;
        const unchanged = { changed: false, team: this.currentTeam || null, previousTeam: null, week };
        if (!storage) return unchanged;

        const storedTeam = storage.getItem('player_team');
        const storedWeek = storage.getItem(TEAM_WEEK_STORAGE_KEY);
        const resolved = resolveWeeklyTeamAssignment({ storedTeam, storedWeek, currentWeek: week });

        // 旧版（配属週の控えが無い）: いまのチームを今週の配属として引き継ぐ。チームは変えない
        if (resolved.adopted) {
            this.stampTeamWeek(week);
            if (resolved.team && resolved.team !== this.currentTeam) {
                this.currentTeam = resolved.team;
                this.applyTheme();
                this.updateTeamStatusUI();
            }
            return { changed: false, team: resolved.team, previousTeam: null, week };
        }
        if (!resolved.changed || !resolved.team) return unchanged;

        const previousTeam = isTeamId(storedTeam) ? storedTeam : null;
        this.setTeam(resolved.team, { week });
        // 新しい週の配属を、結果表などが閉じてから知らせる（重ねない）
        this.queueTeamResetNotice({ team: resolved.team, previousTeam, week });
        return { changed: true, team: resolved.team, previousTeam, week };
    }

    /**
     * 新シーズンの配属通知を溜めておく（端末にも控え、次回起動でも一度は出せるようにする）。
     * @param {{team:string, previousTeam?:string|null, week?:string|null}} notice
     */
    queueTeamResetNotice(notice) {
        if (!notice || !isTeamId(notice.team)) return;
        const pending = {
            team: notice.team,
            previousTeam: notice.previousTeam || null,
            week: notice.week || null
        };
        this.pendingTeamResetNotice = pending;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(TEAM_RESET_NOTICE_KEY, JSON.stringify(pending));
            }
        } catch (e) { /* 保存できなくても、この起動中には出せる */ }
    }

    /** 端末に控えた配属通知を読み戻す（前回、結果表が開いたまま閉じられた場合の取りこぼし対策） */
    loadPendingTeamResetNotice() {
        if (this.pendingTeamResetNotice) return this.pendingTeamResetNotice;
        try {
            if (typeof localStorage === 'undefined') return null;
            const raw = localStorage.getItem(TEAM_RESET_NOTICE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || !isTeamId(parsed.team)) return null;
            this.pendingTeamResetNotice = {
                team: parsed.team,
                previousTeam: isTeamId(parsed.previousTeam) ? parsed.previousTeam : null,
                week: parsed.week || null
            };
            return this.pendingTeamResetNotice;
        } catch (e) {
            return null;
        }
    }

    /** 配属通知の控えを消す */
    clearPendingTeamResetNotice() {
        this.pendingTeamResetNotice = null;
        try {
            if (typeof localStorage !== 'undefined') localStorage.removeItem(TEAM_RESET_NOTICE_KEY);
        } catch (e) { /* ignore */ }
    }

    /**
     * 溜めた配属通知を、ほかのモーダルが開いていないときだけ出す。
     * 週明けの結果表（weekly-result-modal）が開いている間は出さず、閉じたときに出す。
     * @returns {boolean} 出したか
     */
    flushTeamResetNotice() {
        const notice = this.pendingTeamResetNotice || this.loadPendingTeamResetNotice();
        if (!notice) return false;

        // 別の週の通知が残っていたら捨てる（いまの配属ではないため）
        const week = typeof this.currentTeamWeekId === 'function' ? this.currentTeamWeekId() : null;
        if (notice.week && week && notice.week !== week) {
            this.clearPendingTeamResetNotice();
            return false;
        }
        // 結果表・メニューなどが開いている間は待つ（閉じたとき setupModalObservers が呼び直す）
        if (typeof this.isAnyModalOpen === 'function' && this.isAnyModalOpen()) return false;

        const modal = document.getElementById('team-reset-modal');
        if (!modal) return false;

        this.clearPendingTeamResetNotice();
        this.renderTeamResetNotice(notice, modal);
        modal.classList.remove('hidden');
        if (typeof this.resetViewportScroll === 'function') this.resetViewportScroll();
        return true;
    }

    /**
     * 新シーズン通知（team-reset-modal）の中身を描く。デバッグのプレビューと共用。
     * @param {{team:string, previousTeam?:string|null, week?:string|null, isPreview?:boolean}} notice
     * @param {HTMLElement} [modal]
     */
    renderTeamResetNotice(notice, modal) {
        if (!notice || !isTeamId(notice.team)) return;
        const target = modal || document.getElementById('team-reset-modal');
        const isWhite = notice.team === 'white';
        const isPreview = notice.isPreview === true;

        const tag = document.getElementById('reset-preview-tag');
        if (tag) {
            tag.textContent = 'PREVIEW';
            if (isPreview) tag.classList.remove('hidden');
            else tag.classList.add('hidden');
        }

        const heading = document.getElementById('reset-preview-heading');
        if (heading) {
            heading.textContent = isPreview
                ? '新シーズンの配属プレビュー（実際のチームは変わりません）'
                : '新シーズン開幕！あなたの配属チーム';
        }

        const weekEl = document.getElementById('reset-preview-week');
        if (weekEl) weekEl.textContent = notice.week || '';

        const nameEl = document.getElementById('reset-preview-team-name');
        if (nameEl) {
            nameEl.textContent = isWhite ? 'White (白) 陣営' : 'Black (黒) 陣営';
            nameEl.className = isWhite
                ? 'font-bold text-white font-mono text-sm'
                : 'font-bold text-zinc-300 font-mono text-sm';
        }

        const dot = document.getElementById('reset-preview-team-dot');
        if (dot) {
            dot.className = isWhite
                ? 'w-3.5 h-3.5 rounded-full bg-white border border-zinc-300 shadow'
                : 'w-3.5 h-3.5 rounded-full bg-black border border-zinc-500 shadow-sm';
        }

        if (target) target.dataset.team = notice.team;
    }
}
