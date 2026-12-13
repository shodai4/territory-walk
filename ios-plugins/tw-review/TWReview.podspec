require 'json'

Pod::Spec.new do |s|
  s.name             = 'TWReview'
  s.version          = '1.0.0'
  s.summary          = 'Territory Walk の星のお願い（SKStoreReviewController）を出す最小プラグイン'
  s.description      = <<-DESC
    週次のシーズン結果を閉じたときに、iOS 標準の評価依頼（SKStoreReviewController）を
    出すための Capacitor 6 用のブリッジ。出すかどうか（年3回まで等）の最終判断は OS が持つ。
    外部ライブラリには依存しない（StoreKit を直接使う）。
  DESC
  s.homepage         = 'https://shodai4.com/territory-walk/'
  s.license          = { :type => 'MIT' }
  s.author           = { 'Shodai' => 'shodai121ueda@gmail.com' }
  s.source           = { :path => '.' }

  s.source_files     = 'Plugin/**/*.swift'
  s.ios.deployment_target = '15.0'
  s.swift_version    = '5.0'

  s.frameworks       = 'StoreKit', 'UIKit'

  s.dependency 'Capacitor'
end
