/**
 * TERRITORY WALK - notifications.js
 * 月曜リセット後の「結果発表」ローカル通知（まずこの1種類のみ・無音）。
 *
 * 方針
 *   1. 音を鳴らさない（`sound` を指定しない）。iOS は sound 未指定なら無音で通知センターに入る。
 *      → 歩行中でも突然音が鳴らず、Watch にミラーされても静かに残るだけ（v1.1 の意図）。
 *   2. 通知権限を要求するのは次の2回だけ（勝手に何度も出さない）。
 *      ① はじめてゲームを開始した直後に1回（tw_notification_prompted で記録。位置情報・ATT の
 *         ダイアログと重ならないよう数秒待ってから出す）— 許可されたら自動でONにする。
 *      ② ユーザーが MENU のトグルでONにした瞬間。
 *   3. スケジュールは「次の月曜 09:00（端末のローカル時刻）」の1回だけ。起動のたびに貼り直す。
 *   4. ネイティブ（Capacitor LocalNotifications）が無い環境（Web・未登録）では何もしない。
 *
 * 実行: npm test （node --test tests/）
 */

const WEEKLY_RESULT_NOTIFICATION_ID = 4601;
const WEEKLY_RESULT_NOTIFY_KEY = 'tw_weekly_result_notify';
// 初回起動で通知許可を尋ねたか（'1' が入っていたら二度と自動では尋ねない）
const WEEKLY_NOTIFY_PROMPT_KEY = 'tw_notification_prompted';
// 位置情報・ATT（AdMob）の許可ダイアログと重ならないように待つ時間（ms）
const FIRST_LAUNCH_NOTIFY_PROMPT_DELAY_MS = 8000;
const WEEKLY_RESULT_HOUR = 9;
const WEEKLY_RESULT_MINUTE = 0;
const WEEKLY_RESULT_THREAD = 'territory-weekly-result';

// 日本時間の固定オフセット（DSTなし）。端末のタイムゾーンに依存させないための基準。
const WEEKLY_JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const WEEKLY_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 次の「月曜 09:00 JST」を返す（グローバル共通の絶対時刻）。
 *
 * 週次リセットは月曜 00:00 JST。結果通知はその9時間後＝月曜 09:00 JST。
 * 端末のローカル時刻で組み立てると、UTC+10以上の地域（豪州・NZ等）では
 * リセット前に通知が来てしまうため、UTCエポック基準の計算に統一する。
 * 月曜の 09:00 JST 前なら当日、それ以降なら翌週の月曜。
 */
function nextWeeklyResultTime(now = new Date()) {
    const nowMs = now instanceof Date ? now.getTime() : Number(now);
    const jst = new Date(nowMs + WEEKLY_JST_OFFSET_MS);
    const daysSinceMonday = (jst.getUTCDay() + 6) % 7; // 月曜=0 … 日曜=6
    // 今週の月曜 00:00 JST をUTCで表した時刻
    const weekStartJstMidnight = Date.UTC(
        jst.getUTCFullYear(),
        jst.getUTCMonth(),
        jst.getUTCDate() - daysSinceMonday
    ) - WEEKLY_JST_OFFSET_MS;

    let at = weekStartJstMidnight
        + WEEKLY_RESULT_HOUR * 60 * 60 * 1000
        + WEEKLY_RESULT_MINUTE * 60 * 1000;
    while (at <= nowMs) at += WEEKLY_WEEK_MS;
    return new Date(at);
}

/**
 * 通知ペイロード（Capacitor LocalNotifications のスキーマ）。
 * sound は「あえて入れない」＝無音。テストで sound が無いことを確認している。
 */
function buildWeeklyResultNotification(prevWeekId, now = new Date()) {
    const at = nextWeeklyResultTime(now);
    const translate = (typeof twTranslate === 'function') ? twTranslate : (value) => value;
    return {
        id: WEEKLY_RESULT_NOTIFICATION_ID,
        title: translate('先週のシーズン結果'),
        body: prevWeekId
            ? translate(`${prevWeekId} の対戦が決着しました。タップして結果を見る`)
            : translate('先週の対戦が決着しました。タップして結果を見る'),
        schedule: { at, repeats: false },
        threadIdentifier: WEEKLY_RESULT_THREAD,
        // アプリを開いている間に重ねて出さない（画面には既存の結果モーダルが出る）
        silent: true,
        extra: { kind: 'weekly-result', weekId: prevWeekId || '' }
    };
}

/** 設定の読み書き（既定は OFF＝勝手に権限を求めない） */
function isWeeklyResultNotifyEnabled(storage) {
    try {
        const target = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!target) return false;
        return target.getItem(WEEKLY_RESULT_NOTIFY_KEY) === 'on';
    } catch (e) {
        return false;
    }
}

function setWeeklyResultNotifyEnabled(enabled, storage) {
    try {
        const target = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!target) return false;
        target.setItem(WEEKLY_RESULT_NOTIFY_KEY, enabled ? 'on' : 'off');
        return true;
    } catch (e) {
        return false;
    }
}

/** 初回起動の通知許可をすでに尋ねたか */
function wasNotificationPrompted(storage) {
    try {
        const target = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!target) return true; // 保存できない環境では自動では尋ねない
        return target.getItem(WEEKLY_NOTIFY_PROMPT_KEY) === '1';
    } catch (e) {
        return true;
    }
}

/** 初回起動の通知許可を尋ねたことを記録する（2回目以降は尋ねない） */
function markNotificationPrompted(storage) {
    try {
        const target = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!target) return false;
        target.setItem(WEEKLY_NOTIFY_PROMPT_KEY, '1');
        return true;
    } catch (e) {
        return false;
    }
}

class WeeklyResultNotifier {
    constructor(app) {
        this.app = app || null;
        this.enabled = isWeeklyResultNotifyEnabled();
        this.scheduledFor = null;
        this.uiBound = false;
    }

    plugin() {
        if (typeof window === 'undefined') return null;
        const cap = window.Capacitor;
        if (!cap || !cap.Plugins) return null;
        return cap.Plugins.LocalNotifications || null;
    }

    available() {
        return !!this.plugin();
    }

    /** 起動時：設定がONなら貼り直す。権限が未許可なら何もしない（勝手にダイアログを出さない） */
    async init() {
        this.enabled = isWeeklyResultNotifyEnabled();
        this.bindUI();
        this.renderUI();
        if (!this.enabled) return;
        try {
            const plugin = this.plugin();
            if (!plugin) return;
            const status = await plugin.checkPermissions();
            if (!status || status.display !== 'granted') return;
            await this.schedule();
        } catch (e) {
            console.warn('[Notify] init failed:', e);
        }
    }

    /**
     * はじめてゲームを開始した直後に、通知許可を1回だけ尋ねる。
     *   - tw_notification_prompted が未設定の初回だけ動く（2回目以降は何もしない）
     *   - 許可（granted）されたら「月曜の結果通知（無音）」を自動でONにして次の月曜09:00を予約する
     *   - 拒否されたら OFF のまま（MENU のトグルで後からONにできる）
     * @returns {Promise<boolean>} 通知をONにできたとき true
     */
    async promptOnFirstLaunch() {
        if (typeof localStorage === 'undefined') return false;
        if (wasNotificationPrompted()) return false;

        const plugin = this.plugin();
        if (!plugin) return false; // Web・未登録では尋ねない（記録も残さない）

        markNotificationPrompted();

        let granted = false;
        try {
            const current = await plugin.checkPermissions();
            if (current && current.display === 'granted') {
                granted = true;
            } else {
                const asked = await plugin.requestPermissions();
                granted = !!(asked && asked.display === 'granted');
            }
        } catch (e) {
            granted = false;
        }

        if (!granted) {
            this.renderUI();
            return false;
        }

        this.enabled = true;
        setWeeklyResultNotifyEnabled(true);
        this.renderUI();
        const ok = await this.schedule();
        this.toast(ok ? '毎週月曜9時に、無音で結果をお知らせします' : '通知の予約に失敗しました');
        return ok;
    }

    /** 通知を1件だけ貼り直す（同じIDを置換するので通知センターに溜まらない） */
    async schedule() {
        const plugin = this.plugin();
        if (!plugin) return false;
        const weekId = this.app && this.app.supabaseManager
            ? this.app.supabaseManager.getCurrentWeekId()
            : null;
        const payload = buildWeeklyResultNotification(weekId);
        try {
            await plugin.cancel({ notifications: [{ id: WEEKLY_RESULT_NOTIFICATION_ID }] });
            await plugin.schedule({ notifications: [payload] });
            this.scheduledFor = payload.schedule.at;
            return true;
        } catch (e) {
            console.warn('[Notify] schedule failed:', e);
            return false;
        }
    }

    async cancel() {
        const plugin = this.plugin();
        if (!plugin) return false;
        try {
            await plugin.cancel({ notifications: [{ id: WEEKLY_RESULT_NOTIFICATION_ID }] });
            this.scheduledFor = null;
            return true;
        } catch (e) {
            return false;
        }
    }

    /** 設定トグル（ONのときだけ権限を要求する） */
    async setEnabled(next) {
        const plugin = this.plugin();
        if (next) {
            if (!plugin) {
                this.enabled = false;
                setWeeklyResultNotifyEnabled(false);
                this.renderUI();
                this.toast('この端末では通知を使えません');
                return false;
            }
            let granted = true;
            try {
                const current = await plugin.checkPermissions();
                if (!current || current.display !== 'granted') {
                    const asked = await plugin.requestPermissions();
                    granted = !!(asked && asked.display === 'granted');
                }
            } catch (e) {
                granted = false;
            }
            if (!granted) {
                this.enabled = false;
                setWeeklyResultNotifyEnabled(false);
                this.renderUI();
                this.toast('通知が許可されていません（端末の設定から許可できます）');
                return false;
            }
            this.enabled = true;
            setWeeklyResultNotifyEnabled(true);
            this.renderUI();
            const ok = await this.schedule();
            this.toast(ok ? '毎週月曜9時に、無音で結果をお知らせします' : '通知の予約に失敗しました');
            return ok;
        }

        this.enabled = false;
        setWeeklyResultNotifyEnabled(false);
        this.renderUI();
        await this.cancel();
        this.toast('月曜の結果通知をオフにしました');
        return true;
    }

    bindUI() {
        if (this.uiBound || typeof document === 'undefined') return;
        const btn = document.getElementById('btn-toggle-weekly-notify');
        if (!btn) return;
        this.uiBound = true;
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
                await this.setEnabled(!this.enabled);
            } finally {
                btn.disabled = false;
            }
        });
    }

    renderUI() {
        if (typeof document === 'undefined') return;
        const btn = document.getElementById('btn-toggle-weekly-notify');
        if (!btn) return;
        const dot = document.getElementById('weekly-notify-dot');
        const label = document.getElementById('weekly-notify-text');
        btn.dataset.state = this.enabled ? 'on' : 'off';
        btn.setAttribute('aria-pressed', this.enabled ? 'true' : 'false');
        if (dot) {
            dot.className = this.enabled
                ? 'w-2 h-2 rounded-full bg-emerald-400'
                : 'w-2 h-2 rounded-full bg-zinc-600';
        }
        if (label) {
            label.textContent = this.enabled ? 'ON（毎週月曜9時・無音）' : 'OFF';
        }
    }

    toast(message) {
        if (this.app && typeof this.app.showToast === 'function') {
            this.app.showToast(message);
        }
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        WEEKLY_RESULT_NOTIFICATION_ID,
        WEEKLY_RESULT_NOTIFY_KEY,
        WEEKLY_NOTIFY_PROMPT_KEY,
        FIRST_LAUNCH_NOTIFY_PROMPT_DELAY_MS,
        wasNotificationPrompted,
        markNotificationPrompted,
        WEEKLY_RESULT_HOUR,
        WEEKLY_RESULT_MINUTE,
        nextWeeklyResultTime,
        buildWeeklyResultNotification,
        isWeeklyResultNotifyEnabled,
        setWeeklyResultNotifyEnabled,
        WeeklyResultNotifier
    };
}
