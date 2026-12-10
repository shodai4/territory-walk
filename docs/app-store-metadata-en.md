# TERRITORY WALK - English App Store page (draft, not submitted)

英語圏向けの App Store ページ原稿と、英語スクリーンショットの撮影手順。
**このファイルは下準備のみ。App Store Connect への提出・配信国の公開変更は行っていない。**

- 対象アプリ: `TERRITORY WALK`（Bundle ID `com.oekaki.territorywalk`）
- プライマリ言語は `日本語` のまま。英語は「追加のローカライズ（English (U.S.)）」として登録する想定。
- アプリ内の英語表示は端末の言語が `ja` / `ja-*` 以外なら自動で有効（`i18n.js`）。Web版は `?lang=en` でも確認できる。

---

## 1. 名前（Title / 30文字以内）

```
TERRITORY WALK: Walk & Claim
```
（29文字。日本語名「テリトリーウォーク - 白黒歩行陣取り」はそのまま）

## 2. サブタイトル（Subtitle / 30文字以内）

```
Real-world territory walking
```
（29文字。候補: `Walk the city. Claim it.` = 24文字）

## 3. プロモーションテキスト（Promotional Text / 170文字以内）

```
Turn every walk into a turf war. Your steps paint 100 m tiles black or white, and enemy tiles flip the moment you step on them. Free to play, never pay-to-win. Reset every Monday 00:00 JST.
```
（167文字）

## 4. キーワード（Keywords / 100文字以内・カンマ区切り）

```
walking,territory,map,gps,fitness,outdoor,steps,trail,conquer,turf,black,white,strategy
```
（96文字）

## 5. 説明文（Description / 4,000文字以内）

```
Walk your city and claim it — one 100 m square at a time.

TERRITORY WALK is a real-world territory game. Every street you walk turns the matching 100 m tiles on the map into your team's color, Black or White. Step onto an enemy tile and it flips to your side on the spot.

No pay-to-win. Purchases are looks and titles only — the result is decided by the ground you actually walk.

━━━━━━━━━━━━━━━━━━━━
SIX THINGS THAT MAKE IT WORK
━━━━━━━━━━━━━━━━━━━━

◆ 1. Walk to claim
Every ~100 m square you pass through becomes your color. Enemy tiles flip the moment you step on them, so your commute and your evening walk both become front lines.

◆ 2. Pocket walk with the screen off
Leave the app in your pocket or bag with the screen off. Background GPS keeps claiming tiles while you walk, so you can keep your eyes on the street.

◆ 3. A season every week
The map resets every Monday 00:00 JST (Sunday 15:00 UTC). Everyone starts from a clean board, and Black/White are drawn again each week. Anybody can join the comeback at any time.

◆ 4. Tile themes and limited titles
Spend the coins you earn by walking on tile themes (Crimson, Neon, Gold, Cyber and more) and on limited titles. Weekly ranking leaders receive a memorial title stamped with the week number.

◆ 5. Privacy first
The initial colors on the map are decoys: they protect where people actually walk. You can also hide up to five places (home, work, school) with a radius — tiles inside are never painted for you or anyone else, and never scored. Zone coordinates are shifted slightly and stay on your device.

◆ 6. Built to be read at a glance
Monochrome map, black-and-white teams, one percentage bar. Works on Apple Watch too (marking ON/OFF and Digital Crown zoom).

━━━━━━━━━━━━━━━━━━━━
GOOD TO KNOW
━━━━━━━━━━━━━━━━━━━━

・Free to play. Optional coin packs and an Ad-Free pass (cosmetics and convenience only).
・The result is decided only by tiles you actually painted. Buying coins never changes a win or a loss.
・Location permission "Always" is used for pocket walking. You can pause marking at any time.
・Weekly tally follows Japan Standard Time (UTC+9) so every player worldwide shares one board.
・Terms: https://shodai4.com/territory-walk/terms.html
・Privacy: https://shodai4.com/territory-walk/privacy.html
・Support: https://shodai4.com/territory-walk/support.html

Walk the city. Claim it in black and white.
```

## 6. 英語スクリーンショット（6.7インチ必須 / 1290 × 2796 px）

言語を英語にした状態で撮る。iOS シミュレータ／実機の言語を `English (US)` にするか、Web版で `?lang=en` を付けて撮影し、端末フレームに収める。

| # | 画面 | 写すもの | キャプション案（画像内に載せる場合） |
|---|------|----------|--------------------------------------|
| 1 | メイン地図（陣地が塗られている状態） | 上部の対戦％バー、黒白のマス、現在地ピン | `Walk. Claim. Flip the map.` |
| 2 | シーズン結果モーダル | VICTORY / DEFEAT、黒白の勢力ゲージ | `A new season every Monday` |
| 3 | ショップ（Themes / Titles） | タイルテーマと限定称号の一覧 | `Make it yours` |
| 4 | ポケット歩行（画面消灯中の案内） | バックグラウンド測位の説明、バッジ | `Pocket walk, screen off` |
| 5 | プライバシー（Hidden zones） | 半径で隠す設定と「not painted / not scored」の説明 | `Your trail stays yours` |
| 6 | ランキング／マイ戦績 | Top 10 と自分の順位 | `Climb the weekly board` |

補足:
- スクリーンショット内の文言は `i18n-en.js` の訳がそのまま出る。撮る前に `?lang=en`（Web）または端末言語 English（iOS）で、見切れ・折り返しがないことを確認する。
- 6.5インチ（1242 × 2688 / 1284 × 2778）と iPad 用は、上記6枚をリサイズして用意する（App Store Connect の要求サイズに合わせる）。
- 撮影後は `docs/screenshots-en/`（未作成）に置き、ファイル名は `en-01-map.png` のように連番にする。

## 7. その他の英語メタデータ

- **サポートURL**: `https://shodai4.com/territory-walk/support.html`（現状は日本語ページ。英語ページは未作成）
- **マーケティングURL**: `https://shodai4.com/territory-walk/`
- **プライバシーポリシーURL**: `https://shodai4.com/territory-walk/privacy.html`（同上）
- **年齢制限**: 4+（日本語版と同じ回答）
- **カテゴリ**: Games > Strategy（サブ: Health & Fitness）

## 8. 英語公開前に残っている判断（翔大さん向け）

1. **法務3ページ（privacy / terms / support）は日本語のみ**。英語版ページの翻訳は文章の法的確認が必要なので、今回は作っていない。英語圏に公開するなら英訳版の用意を推奨。
2. **アプリ名の英語表記**は `TERRITORY WALK` のまま（ホーム画面の表示名は `テリウォーク` 固定）。英語圏では読みづらいので、`CFBundleDisplayName` を英語時に切り替えるかは要判断（iOS の表示名は1つなので、変えるなら全地域共通になる）。
3. **配信国の追加**は App Store Connect の「価格および配信状況」で行う。今回は変更していない。
4. 英語版の**審査提出**も未実施（ビルドは TestFlight まで）。
