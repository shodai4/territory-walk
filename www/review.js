/**
 * TERRITORY WALK - review.js
 * 星のお願い（評価依頼）。
 *
 * 方針
 *   1. 出すのは「週次のシーズン結果を閉じたとき」だけ。ほかの場面では出さない。
 *      勝敗が出た直後が、いちばん語りたくなる瞬間だから。
 *   2. 出すかどうかの最終判断は iOS が行う（SKStoreReviewController は年3回まで・
 *      同じ版では出さない、などの制限を OS 側が持っている）。ここでは
 *      「一度聞いたら120日は聞かない」だけを持ち、聞きすぎないようにする。
 *   3. 画面は持たない。文言も出さない（OS のダイアログに任せる）。
 *      → 日本語・英語の出し分けが要らず、見た目も増えない。
 *   4. ネイティブ（ios-plugins/tw-review の TWReview）が無い環境（Web・未登録）では
 *      何もしない。ブラウザで星のページを勝手に開かない。
 *
 * 実行: npm test （node --test tests/）
 */

const REVIEW_LAST_ASKED_KEY = 'tw_review_last_asked';
// 同じ人に続けて聞かない間隔（日）。OS 側の制限（年3回）より厳しくしておく。
const REVIEW_MIN_INTERVAL_DAYS = 120;
const REVIEW_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * そろそろ聞いてよいか。一度も聞いていなければ true、聞いていれば間隔で決める。
 * @param {number} nowMs いまの時刻（エポックms）
 * @param {number|null} lastAskedMs 最後に聞いた時刻（エポックms）
 * @param {number} [minIntervalDays]
 */
function shouldAskForReview(nowMs, lastAskedMs, minIntervalDays = REVIEW_MIN_INTERVAL_DAYS) {
    if (!Number.isFinite(nowMs)) return false;
    if (!Number.isFinite(lastAskedMs)) return true;
    return nowMs - lastAskedMs >= minIntervalDays * REVIEW_DAY_MS;
}

/** 最後に聞いた時刻を読む。無ければ null。 */
function readReviewLastAsked() {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
        const raw = window.localStorage.getItem(REVIEW_LAST_ASKED_KEY);
        if (raw == null || raw === '') return null;
        const value = Number(raw);
        return Number.isFinite(value) ? value : null;
    } catch (e) {
        return null;
    }
}

/** 最後に聞いた時刻を残す（保存できなくても止めない）。 */
function writeReviewLastAsked(nowMs) {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
        window.localStorage.setItem(REVIEW_LAST_ASKED_KEY, String(nowMs));
    } catch (e) {
        // 保存できない環境（プライベートモード等）では、その回だけ聞く
    }
}

/** iOS のネイティブプラグイン。無ければ null。 */
function reviewPromptPlugin() {
    if (typeof window === 'undefined') return null;
    const cap = window.Capacitor;
    if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null;
    const plugin = cap.Plugins && cap.Plugins.TWReview;
    return plugin && typeof plugin.request === 'function' ? plugin : null;
}

/**
 * 条件がそろっていれば、星のお願いを出す。
 * @param {number} [nowMs]
 * @returns {Promise<{requested: boolean, reason?: string}>}
 */
async function askForReviewIfDue(nowMs = Date.now()) {
    const plugin = reviewPromptPlugin();
    if (!plugin) return { requested: false, reason: 'not-native' };
    if (!shouldAskForReview(nowMs, readReviewLastAsked())) {
        return { requested: false, reason: 'too-soon' };
    }
    // 先に記録する。OS がダイアログを出さなかった場合も、毎週聞き続けないため。
    writeReviewLastAsked(nowMs);
    try {
        await plugin.request();
        return { requested: true };
    } catch (e) {
        return { requested: false, reason: 'error' };
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        REVIEW_LAST_ASKED_KEY,
        REVIEW_MIN_INTERVAL_DAYS,
        shouldAskForReview,
        readReviewLastAsked,
        writeReviewLastAsked,
        reviewPromptPlugin,
        askForReviewIfDue
    };
}
