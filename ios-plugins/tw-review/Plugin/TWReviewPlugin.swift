//
//  TWReviewPlugin.swift
//  Territory Walk — 星のお願い（評価依頼）
//
//  週次のシーズン結果を閉じたときに、iOS 標準の評価依頼を出す。
//  ・出すかどうかの最終判断は OS（SKStoreReviewController）が持つ。
//    年3回まで・同じ版では出さない、などの制限は OS 側の仕様に従う。
//  ・アプリ側で「星を付けてください」の画面は作らない（文言も見た目も増やさない）。
//  ・前面のウィンドウが無いときは出さずに requested:false を返す（次の機会に回す）。
//
//  JS 側からは window.Capacitor.Plugins.TWReview で
//    request() -> { requested: boolean, reason?: string }
//  として呼ぶ。プラグイン名の登録は ios/App/App/capacitor.config.json の
//  packageClassList（scripts/configure-ios.js が追記）で行う。
//

import Foundation
import Capacitor
import StoreKit
import UIKit

@objc(TWReviewPlugin)
public class TWReviewPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TWReviewPlugin"
    public let jsName = "TWReview"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ping", returnType: CAPPluginReturnPromise)
    ]

    /// ネイティブ側の準備確認用（JS からプラグインの有無を確かめる）
    @objc public func ping(_ call: CAPPluginCall) {
        call.resolve(["available": true, "platform": "ios"])
    }

    /// 星のお願いを出す。ダイアログを出すかどうかは OS が決める。
    @objc public func request(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let scene = self.activeWindowScene() else {
                call.resolve(["requested": false, "reason": "no-scene"])
                return
            }
            SKStoreReviewController.requestReview(in: scene)
            call.resolve(["requested": true])
        }
    }

    /// 前面にあるウィンドウ。無ければ起動中のもの。
    private func activeWindowScene() -> UIWindowScene? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        if let active = scenes.first(where: { $0.activationState == .foregroundActive }) {
            return active
        }
        return scenes.first { $0.activationState == .foregroundInactive }
    }
}
